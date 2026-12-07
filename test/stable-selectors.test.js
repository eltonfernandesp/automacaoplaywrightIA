'use strict';

const test = require('node:test');
const { browserAvailable } = require('./helpers/sandbox');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { PlaywrightRecorder } = require('../src/recorder/PlaywrightRecorder');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { PlaywrightSpecGenerator } = require('../src/generator/PlaywrightSpecGenerator');

test('recorded and generated selectors survive translated labels and selected combo values inside an iframe', async (t) => {
  if (!(await browserAvailable())) return t.skip('nenhum navegador Chromium/Chrome/Edge disponivel');
  const actions = [];
  const errors = [];
  const recorder = new PlaywrightRecorder({
    config: {},
    store: { append: async action => actions.push(action), list: async () => actions },
    logger: { info: () => {}, warn: () => {}, error: (...args) => errors.push(args) },
  });
  const content = `
    <p-select id="otherCategory"><span role="combobox" aria-label="Select category">Other</span></p-select>
    <p-select id="categorySelect">
      <span role="combobox" aria-label="Select category"><span id="label-text">Select category</span></span>
      <div role="button" aria-label="dropdown trigger"><svg width="20" height="20"><path d="M0 0 H20 V20 H0 Z"></path></svg></div>
    </p-select>
    <button id="clearButton"><span>Clear</span></button>
    <div data-testid="item-field"><input placeholder="Enter item code"></div>
    <ul role="listbox" id="categoryOptions">
      <p-selectitem><li role="option" id="categoryOption_2" aria-label="Standard"><span>Standard</span></li></p-selectitem>
      <p-selectitem><li role="option" id="categoryOption_0" data-value="premium" aria-label="Premium"><span>Premium</span></li></p-selectitem>
    </ul>
    <ul role="listbox" id="otherCategoryOptions"><li role="option" aria-label="Standard">Other Standard</li></ul>
  `;
  try {
    const srcdoc = content.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    await recorder.start({
      url: `data:text/html,${encodeURIComponent(`<iframe id="demoFrame" srcdoc="${srcdoc}"></iframe>`)}`,
      browserChannel: 'msedge',
      headless: true,
    });
    const frame = recorder.page.frameLocator('#demoFrame');
    await frame.locator('#label-text').click();
    await frame.locator('#categorySelect path').click();
    await frame.locator('#clearButton span').click();
    await frame.locator('input').fill('ITEM-123');
    await frame.locator('#categoryOption_2 span').click();
    await frame.locator('#categoryOption_0 span').click();
    await recorder.queue;
    const recorded = actions.filter(action => ['click', 'fill'].includes(action.type));
    assert.deepEqual(recorded.map(action => action.selector), [
      '#categorySelect [role="combobox"]',
      '#categorySelect [role="button"]',
      '#clearButton',
      '[data-testid="item-field"] input',
      '#categoryOptions [role="option"][aria-label="Standard"]',
      '#categoryOptions [role="option"][data-value="premium"]',
    ]);
    assert.ok(recorded.every(action => JSON.stringify(action.frameChain) === '["#demoFrame"]'));
    assert.deepEqual(errors, []);

    await frame.locator('#categorySelect').evaluate(el => {
      el.querySelector('[role="combobox"]').setAttribute('aria-label', 'Standard');
      el.querySelector('#label-text').textContent = 'Standard';
      el.querySelector('[role="button"]').setAttribute('aria-label', 'Abrir lista');
    });
    await frame.locator('input').evaluate(el => el.setAttribute('placeholder', 'Insira o codigo'));
    await frame.locator('#clearButton span').evaluate(el => { el.textContent = 'Limpar'; });
    await frame.locator('#categoryOptions').evaluate(el => {
      el.prepend(el.lastElementChild);
      for (const option of el.querySelectorAll('[role="option"]')) option.removeAttribute('id');
      el.querySelector('[data-value="premium"]').setAttribute('aria-label', 'Outro idioma');
    });

    const generator = new PageObjectGenerator();
    const baseModule = { exports: {} };
    vm.runInNewContext(generator.generateBasePage().content, { module: baseModule, process: { env: {} } });
    const generated = generator.generatePageClass({ name: 'Demo', actions: recorded });
    const module = { exports: {} };
    vm.runInNewContext(generated.content, {
      module,
      require: name => {
        assert.equal(name, './GeneratedPage');
        return baseModule.exports;
      },
    });
    const ui = new module.exports(recorder.page);
    let replay;
    const spec = new PlaywrightSpecGenerator().generate({ scenarioName: 'Demo', actions: recorded });
    vm.runInNewContext(spec.content, {
      require: () => ({ test: (_name, callback) => { replay = callback; } }),
    });
    for (const label of ['Selecione a categoria', 'Select category', 'Standard']) {
      await frame.locator('#categorySelect [role="combobox"]').evaluate((el, text) => {
        el.setAttribute('aria-label', text);
        el.querySelector('span').textContent = text;
      }, label);
      for (const action of recorded) {
        if (action.type === 'fill') await ui.fillIn(action.friendlyName, action.value);
        else await ui.clickOn(action.friendlyName);
      }
      await replay({ page: recorder.page });
    }
  } finally {
    await recorder.stop();
  }
});
