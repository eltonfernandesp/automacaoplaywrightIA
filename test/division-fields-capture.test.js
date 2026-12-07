'use strict';

const test = require('node:test');
const { browserAvailable } = require('./helpers/sandbox');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { PlaywrightRecorder } = require('../src/recorder/PlaywrightRecorder');
const { ReuseAnalyzer } = require('../src/review/ReuseAnalyzer');
const { GherkinRuleEngine } = require('../src/mapper/GherkinRuleEngine');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');

test('captures, generates and replays division fields in an iframe', async (t) => {
  if (!(await browserAvailable())) return t.skip('nenhum navegador Chromium/Chrome/Edge disponivel');
  const actions = [];
  const errors = [];
  const recorder = new PlaywrightRecorder({
    config: {},
    store: { append: async (action) => actions.push(action), list: async () => actions },
    logger: { info: () => {}, warn: () => {}, error: (...args) => errors.push(args) },
  });
  const fields = [
    ['Código Divisão', 'Código Divisão *', 'TAU'],
    ['Divisão', 'Divisão *', 'AUT'],
    ['Fuso horário', 'Fuso horário', '-3'],
    ['Estado', 'Estado', 'SP'],
    ['Cidade', 'Cidade', 'São Paulo'],
    ['CEP', 'CEP', '10000001'],
    ['Endereço linha 1', 'Endereço linha 1', 'RUa Automamacao'],
    ['Endereço linha 2', 'Endereço linha 2', 'Rua Automacao 2'],
  ];
  const markup = `
    <fsn-input-text label="Código Divisão"><input aria-label="Código Divisão" placeholder="Código Divisão"></fsn-input-text>
    ${fields.map(([placeholder, label]) => `<fsn-input-text label="outro">
      <input class="fsn-input-field fsn-primary-content" placeholder="${placeholder}" aria-label="${label}">
    </fsn-input-text>`).join('')}
  `;
  const srcdoc = markup.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  try {
    await recorder.start({
      url: `data:text/html;charset=utf-8,${encodeURIComponent(`<iframe id="demoFrame" srcdoc="${srcdoc}"></iframe>`)}`,
      browserChannel: 'msedge',
      headless: true,
    });
    const frame = recorder.page.frameLocator('#demoFrame');
    const code = frame.getByLabel('Código Divisão *', { exact: true });
    await code.fill('TA');
    await recorder.page.waitForTimeout(700);
    await code.fill('TAU');
    await recorder.page.waitForTimeout(700);
    for (const [, label, value] of fields.slice(1)) await frame.getByLabel(label, { exact: true }).fill(value);
    await frame.getByLabel('Código Divisão *', { exact: true }).click();
    await recorder.queue;

    const recorded = actions.filter((item) => ['fill', 'click'].includes(item.type));
    const resolved = new ReuseAnalyzer().resolveActions(recorded, 'Settings').actions;
    const steps = new GherkinRuleEngine().toSteps(resolved);
    const fills = steps.flatMap((step) => step.actions).filter((item) => item.type === 'fill');
    assert.deepEqual(fills.map((item) => item.value), fields.map((item) => item[2]));
    assert.deepEqual(fills.map((item) => item.friendlyName), fields.map((item) => item[1]));
    for (const [, label, value] of fields) {
      assert.ok(steps.some((step) => step.text === `I fill "${label}" with "${value}"`));
    }
    assert.ok(fills.every((item) => !item.selector.includes('fsn-input-text')));
    assert.ok(fills.every((item) => JSON.stringify(item.frameChain) === '["#demoFrame"]'));
    assert.deepEqual(errors, []);

    const generator = new PageObjectGenerator();
    const base = { exports: {} };
    vm.runInNewContext(generator.generateBasePage().content, { module: base, process: { env: {} } });
    const generated = generator.generatePageClass({ name: 'Settings', actions: resolved });
    const pageModule = { exports: {} };
    vm.runInNewContext(generated.content, { module: pageModule, require: () => base.exports });
    const ui = new pageModule.exports(recorder.page);
    for (const item of fills) {
      await ui.fillIn(item.friendlyName, item.value);
      assert.equal(await frame.getByLabel(item.friendlyName, { exact: true }).inputValue(), item.value);
    }
    await ui.clickOn('Código Divisão *');
    assert.equal(await frame.getByLabel('Código Divisão', { exact: true }).inputValue(), '');
  } finally {
    await recorder.stop();
  }
});
