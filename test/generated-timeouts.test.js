'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { PlaywrightSpecGenerator } = require('../src/generator/PlaywrightSpecGenerator');
const { SkillApplication } = require('../src/app/SkillApplication');
const { loadConfig } = require('../src/infra/ConfigLoader');
const { RecordedAction } = require('../src/core/RecordedAction');
const { ActionType } = require('../src/core/ActionTypes');

const values = {
  'page.navigation': 12345,
  'element.selector': 45678,
  'action.click': 1111,
  'action.fill': 2222,
  'action.select': 3333,
  'action.wait': 4444,
  'step.default': 240000,
};
const config = { getTimeout: (category, name) => values[`${category}.${name}`] };
const plain = (value) => JSON.parse(JSON.stringify(value));
const action = (type, extra = {}) => new RecordedAction({ type, ...extra });

function loadPage(content) {
  const module = { exports: {} };
  vm.runInNewContext(content, {
    module,
    require: (name) => {
      if (name === './config-manager') return config;
      if (name === './BasePage') return class { constructor(page) { this.page = page; } };
      if (name === 'playwright') return { errors: { TimeoutError: class extends Error {} } };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return module.exports;
}

async function assertPageTimeouts(content) {
  const Page = loadPage(content);
  Page.selectors = { Campo: { selector: '#campo', frames: ['#frame'] } };
  const calls = [];
  const locator = Object.fromEntries(['waitFor', 'click', 'fill', 'selectOption', 'setChecked', 'press']
    .map((method) => [method, async (...args) => calls.push([method, ...plain(args)])]));
  locator.first = () => locator;
  const page = {
    goto: async (...args) => calls.push(['goto', ...plain(args)]),
    frameLocator: (selector) => {
      assert.equal(selector, '#frame');
      return { locator: (selector) => { assert.equal(selector, '#campo'); return locator; } };
    },
    getByText: () => locator,
    waitForURL: async (predicate, options) => {
      assert.equal(predicate(new URL('https://app.test/pedidos')), true);
      assert.equal(predicate(new URL('https://app.test/login')), false);
      calls.push(['waitForURL', plain(options)]);
    },
  };
  const generated = new Page(page);
  await generated.goto('https://app.test');
  await generated.clickOn('Campo');
  await generated.fillIn('Campo', 42);
  await generated.selectOption('Campo', 'Opcao');
  await generated.setChecked('Campo', true);
  await generated.pressKey('Campo', 'Tab');
  await generated.expectVisible('Campo');
  await generated.expectText('Pronto', 9876);
  await generated.expectUrl('/pedidos');
  await generated.expectUrl('/pedidos', 7654);
  assert.deepEqual(calls, [
    ['goto', 'https://app.test', { waitUntil: 'domcontentloaded', timeout: 12345 }],
    ['waitFor', { state: 'visible', timeout: 45678 }],
    ['click', { timeout: 1111 }],
    ['waitFor', { state: 'visible', timeout: 45678 }],
    ['fill', '42', { timeout: 2222 }],
    ['waitFor', { state: 'visible', timeout: 45678 }],
    ['selectOption', { label: 'Opcao' }, { timeout: 3333 }],
    ['waitFor', { state: 'visible', timeout: 45678 }],
    ['setChecked', true, { timeout: 1111 }],
    ['press', 'Tab', { timeout: 4444 }],
    ['waitFor', { state: 'visible', timeout: 45678 }],
    ['waitFor', { state: 'visible', timeout: 9876 }],
    ['waitForURL', { waitUntil: 'domcontentloaded', timeout: 12345 }],
    ['waitForURL', { waitUntil: 'domcontentloaded', timeout: 7654 }],
  ]);
  const failure = new Error('navigation timeout');
  page.waitForURL = async () => { throw failure; };
  await assert.rejects(generated.expectUrl('/pedidos'), (error) => error === failure);
  locator.waitFor = async () => { throw failure; };
  await assert.rejects(generated.clickOn('Campo'), (error) => error === failure);
  assert.doesNotMatch(content, /waitForTimeout/);
}

for (const basePageImport of ['', './BasePage']) {
  test(`GeneratedPage gerado preserva timeouts e erros (base externa=${Boolean(basePageImport)})`, () =>
    assertPageTimeouts(new PageObjectGenerator({ basePageImport, configImport: './config-manager' }).generateBasePage().content));
}

test('selectOption preserva fallback por valor com o mesmo timeout configurado', async () => {
  const Page = loadPage(new PageObjectGenerator({ configImport: './config-manager' }).generateBasePage().content);
  Page.selectors = { Campo: { selector: '#campo', frames: [] } };
  const calls = [];
  const locator = {
    first: () => locator,
    waitFor: async () => {},
    selectOption: async (value, options) => {
      calls.push([plain(value), plain(options)]);
      if (typeof value === 'object') throw new Error('label not found');
    },
  };
  await new Page({ locator: () => locator }).selectOption('Campo', 'ABC');
  assert.deepEqual(calls, [[{ label: 'ABC' }, { timeout: 3333 }], ['ABC', { timeout: 3333 }]]);
});

test('spec gerado aplica limites de navegacao, elementos, acoes e assercoes', async () => {
  const actions = [
    action(ActionType.NAVIGATE, { value: 'https://app.test' }),
    ...[ActionType.CLICK, ActionType.FILL, ActionType.SELECT, ActionType.CHECK, ActionType.UNCHECK, ActionType.PRESS]
      .map((type) => action(type, { selector: '#campo', label: 'Campo', value: 'ABC' })),
    action(ActionType.ASSERT_VISIBLE, { selector: '#campo' }),
    action(ActionType.ASSERT_TEXT, { value: 'Pronto' }),
    action(ActionType.ASSERT_URL, { value: 'https://app.test/pronto' }),
  ];
  const content = new PlaywrightSpecGenerator({ configImport: './config-manager', normalizer: null })
    .generate({ scenarioName: 'Fluxo', actions }).content;
  const calls = [];
  let callback;
  const register = (_name, fn) => { callback = fn; };
  register.setTimeout = (timeout) => calls.push(['testTimeout', timeout]);
  const locator = Object.fromEntries(['waitFor', 'click', 'fill', 'selectOption', 'check', 'uncheck', 'press']
    .map((method) => [method, async (...args) => calls.push([method, ...plain(args)])]));
  locator.first = () => locator;
  vm.runInNewContext(content, {
    require: (name) => {
      if (name === './config-manager') return config;
      if (name === '@playwright/test') return {
        test: register,
        expect: () => ({
          toBeVisible: async (options) => calls.push(['visible', plain(options)]),
          toHaveURL: async (_pattern, options) => calls.push(['url', plain(options)]),
        }),
      };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  await callback({ page: {
    setDefaultTimeout: (timeout) => calls.push(['defaultTimeout', timeout]),
    setDefaultNavigationTimeout: (timeout) => calls.push(['navigationTimeout', timeout]),
    goto: async (...args) => calls.push(['goto', ...plain(args)]),
    locator: () => locator,
    getByText: () => locator,
  } });
  assert.deepEqual(calls.slice(0, 4), [
    ['testTimeout', 240000], ['defaultTimeout', 45678], ['navigationTimeout', 12345],
    ['goto', 'https://app.test', { waitUntil: 'domcontentloaded', timeout: 12345 }],
  ]);
  assert.equal(calls.filter(([method]) => method === 'waitFor').length, 5);
  assert.ok(calls.filter(([method]) => method === 'waitFor').every(([, options]) => options.timeout === 45678));
  assert.deepEqual(calls.filter(([method]) => ['click', 'fill', 'selectOption', 'check', 'uncheck', 'press'].includes(method)), [
    ['click', { timeout: 1111 }], ['fill', 'ABC', { timeout: 2222 }],
    ['selectOption', { label: 'ABC' }, { timeout: 3333 }],
    ['check', { timeout: 1111 }], ['uncheck', { timeout: 1111 }],
    ['press', 'ABC', { timeout: 4444 }],
  ]);
  assert.deepEqual(calls.slice(-3), [
    ['visible', { timeout: 45678 }], ['visible', { timeout: 45678 }], ['url', { timeout: 12345 }],
  ]);
  assert.doesNotMatch(content, /waitForTimeout|spinner/);
});

test('projetos sem config-manager continuam independentes', () => {
  const base = new PageObjectGenerator().generateBasePage().content;
  const spec = new PlaywrightSpecGenerator().generate({
    scenarioName: 'Fluxo', actions: [action(ActionType.CLICK, { selector: '#campo' })],
  }).content;
  assert.doesNotMatch(base + spec, /config-manager|config\.getTimeout/);
  assert.match(spec, /\.click\(\)/);
  assert.equal(typeof loadPage(base).prototype.goto, 'function');
});

test('aplicacao detecta configuracao no destino e nao sobrescreve base editada', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-skill-timeouts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, content) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  write(path.join('tests', 'utils', 'config-manager.js'), 'module.exports = { getTimeout: () => 12345 };');
  write(path.join('tests', 'config', 'config.timeouts.properties'), 'timeout.page.navigation=12345');
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [action(ActionType.CLICK, { selector: '#campo', label: 'Campo' })] };
  await app.generate({ scenarioName: 'Fluxo', copilotReview: false, generateSpec: true });
  const baseFile = path.join(root, 'tests', 'pages', 'base', 'GeneratedPage.js');
  const specFile = path.join(root, 'tests', 'specs', 'fluxo.spec.js');
  assert.match(fs.readFileSync(baseFile, 'utf8'), /require\('\.\.\/\.\.\/utils\/config-manager'\)/);
  assert.match(fs.readFileSync(specFile, 'utf8'), /require\('\.\.\/utils\/config-manager'\)/);
  const edited = fs.readFileSync(baseFile, 'utf8') + '\nmodule.exports.qa = true;\n';
  fs.writeFileSync(baseFile, edited);
  await app.generate({ scenarioName: 'Outro fluxo', copilotReview: false });
  assert.equal(fs.readFileSync(baseFile, 'utf8'), edited);
});
