'use strict';

const test = require('node:test');
const { browserAvailable } = require('./helpers/sandbox');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { installRecorder } = require('../src/recorder/injectedScript');
const { PASSWORD_REFERENCE } = require('../src/core/SecretReference');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { PlaywrightSpecGenerator } = require('../src/generator/PlaywrightSpecGenerator');
const { RecordedAction } = require('../src/core/RecordedAction');
const { GherkinRuleEngine } = require('../src/mapper/GherkinRuleEngine');

function injectedHarness() {
  const listeners = {};
  const timers = [];
  const emitted = [];
  const document = {
    readyState: 'loading',
    getElementById: () => null,
    querySelectorAll: () => [1],
    addEventListener: (name, listener) => { listeners[name] = listener; },
  };
  const window = { __qaSkillEmit: (action) => emitted.push(action) };
  const context = vm.createContext({
    document, window, location: { href: 'https://example.test' },
    setInterval: () => {},
    setTimeout: (callback) => { timers.push(callback); return timers.length; },
    clearTimeout: () => {},
  });
  vm.runInContext(`(${installRecorder.toString()})({})`, context);
  return { listeners, timers, emitted };
}

function passwordField(type = 'password') {
  return {
    nodeType: 1, tagName: 'INPUT', style: {},
    matches: () => true,
    closest: () => null,
    getAttribute: (name) => {
      if (name === 'type') return type;
      if (name === 'id') return 'password-field';
      if (['value', 'aria-label', 'placeholder'].includes(name)) throw new Error('Sensitive metadata must not be read');
      return null;
    },
    get value() { throw new Error('Password must not be read'); },
    cloneNode: () => { throw new Error('Password HTML must not be read'); },
  };
}

for (const type of ['password', 'text']) test(`sensitive ${type} field records reference without reading its value or metadata`, () => {
  const { listeners, emitted } = injectedHarness();
  const field = passwordField(type);
  for (const name of ['input', 'blur', 'change', 'click', 'keydown']) {
    listeners[name]({ target: field, key: 'Enter' });
  }
  assert.deepEqual(emitted.map((item) => item.type), ['fill', 'click', 'press']);
  assert.equal(emitted[0].value, PASSWORD_REFERENCE);
  assert.equal(emitted[0].inputType, 'password');
  assert.equal(emitted[0].label, 'Senha');
  assert.equal(emitted[0].html, '');
  assert.equal(emitted[0].selector, '#password-field');
});

test('pending fills are redacted if the field becomes sensitive before debounce completes', () => {
  const { listeners, timers, emitted } = injectedHarness();
  let sensitive = false;
  const field = {
    nodeType: 1, tagName: 'INPUT',
    matches: () => sensitive,
    closest: () => null,
    getAttribute: (name) => name === 'type' ? 'text' : name === 'id' ? 'password-field' : null,
    get value() { throw new Error('Sensitive value must not be read'); },
  };
  listeners.input({ target: field });
  assert.equal(timers.length, 1);
  sensitive = true;
  timers[0]();
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].value, PASSWORD_REFERENCE);
});

test('the Node binding redacts password payloads before storage and notifications', async () => {
  const filename = path.join(__dirname, '..', 'src', 'recorder', 'PlaywrightRecorder.js');
  const nativeRequire = createRequire(filename);
  let binding;
  const contextStub = {
    grantPermissions: async () => {},
    exposeBinding: async (_name, callback) => { binding = callback; },
    addInitScript: async () => {},
    newPage: async () => ({ on: () => {}, goto: async () => {}, mainFrame: () => null }),
    on: () => {},
  };
  const browser = { newContext: async () => contextStub, close: async () => {} };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    URL,
    require: (name) => name === 'playwright-core'
      ? { chromium: { launch: async () => browser } }
      : nativeRequire(name),
  }, { filename });
  const actions = [];
  const warnings = [];
  const recorder = new module.exports.PlaywrightRecorder({
    config: {},
    store: { append: async (action) => actions.push(action), list: async () => actions },
    logger: { info: () => {}, warn: (message) => warnings.push(message), error: (message) => { throw new Error(message); } },
  });
  await recorder.start({ url: 'https://example.test' });
  const notified = [];
  recorder.onAction = (action) => notified.push(action);
  await binding({ frame: null }, {
    type: 'fill', inputType: 'PASSWORD', value: 'secret', selector: '#pass',
    label: 'secret', labelCandidates: ['secret'], html: '<input value="secret">', url: 'secret',
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].value, PASSWORD_REFERENCE);
  assert.equal(actions[0].label, 'Senha');
  assert.equal(actions[0].html, '');
  assert.doesNotMatch(JSON.stringify([actions, notified]), /secret/);
  assert.equal(warnings.length, 0);
  await binding({ frame: null }, { type: 'fill', inputType: 'text', label: 'Name', value: 'QA' });
  assert.equal(actions.length, 2);
  assert.equal(actions[1].value, 'QA');
  await recorder.stop();
});

test('password reference stays in generic fill steps and generated artifacts', () => {
  const actions = [
    new RecordedAction({ type: 'fill', selector: '#user', label: 'Usuario', value: 'qa@example.test' }),
    new RecordedAction({ type: 'fill', selector: '#pass', label: 'Senha', inputType: 'password', value: PASSWORD_REFERENCE }),
    new RecordedAction({ type: 'click', selector: '#login', label: 'Entrar' }),
  ];
  const steps = new GherkinRuleEngine().toSteps(actions);
  assert.equal(steps.length, 3);
  assert.equal(steps[1].text, 'I fill "Senha" with "${ENV:QA_SKILL_PASSWORD}"');
  assert.ok(steps.every((step) => step.rule !== 'login'));
  const page = new PageObjectGenerator().generatePageClass({ name: 'Login', actions }).content;
  assert.match(page, /'Senha': \{ selector: '#pass'/);
  const spec = new PlaywrightSpecGenerator().generate({ scenarioName: 'Login', actions }).content;
  assert.ok(spec.includes("fill(resolveFillValue('${ENV:QA_SKILL_PASSWORD}'))"));
});

function loadPage(content, env) {
  const module = { exports: {} };
  vm.runInNewContext(content, {
    module, process: { env },
    require: (name) => name.includes('BasePage')
      ? class { constructor(page) { this.page = page; } }
      : { getTimeout: () => 100 },
  });
  return module.exports;
}

for (const [name, content] of [
  ['template', new PageObjectGenerator().generateBasePage().content],
  ['template with external base', new PageObjectGenerator({ basePageImport: './BasePage' }).generateBasePage().content],
]) test(`GeneratedPage ${name} resolves configured secrets and fails when missing`, async () => {
  const env = {};
  const Page = loadPage(content, env);
  Page.selectors = { Senha: { selector: '#pass', frames: [] } };
  const filled = [];
  const locator = { first: () => locator, waitFor: async () => {}, fill: async (value) => filled.push(value) };
  const page = new Page({ locator: () => locator });
  await assert.rejects(page.fillIn('Senha', PASSWORD_REFERENCE), /QA_SKILL_PASSWORD/);
  env.QA_SKILL_PASSWORD = '';
  await page.fillIn('Senha', PASSWORD_REFERENCE);
  env.QA_SKILL_PASSWORD = 'test-only-fake-value';
  await page.fillIn('Senha', PASSWORD_REFERENCE);
  await page.fillIn('Senha', 'ordinary literal');
  await page.fillIn('Senha', 42);
  assert.deepEqual(filled, ['', 'test-only-fake-value', 'ordinary literal', '42']);
});

test('standalone spec resolves password from environment at runtime', async () => {
  const actions = [new RecordedAction({ type: 'fill', selector: '#pass', label: 'Senha', value: PASSWORD_REFERENCE })];
  const content = new PlaywrightSpecGenerator().generate({ scenarioName: 'Password', actions }).content;
  let callback;
  const env = {};
  vm.runInNewContext(content, {
    process: { env },
    require: () => ({ test: (_name, fn) => { callback = fn; } }),
  });
  const filled = [];
  const locator = { first: () => locator, fill: async (value) => filled.push(value) };
  const page = { locator: () => locator };
  await assert.rejects(callback({ page }), /QA_SKILL_PASSWORD/);
  env.QA_SKILL_PASSWORD = 'test-only-fake-value';
  await callback({ page });
  assert.deepEqual(filled, ['test-only-fake-value']);
});

test('real browser records password and autocomplete fields without persisting their contents', async (t) => {
  if (!(await browserAvailable())) return t.skip('nenhum navegador Chromium/Chrome/Edge disponivel');
  const { PlaywrightRecorder } = require('../src/recorder/PlaywrightRecorder');
  const actions = [];
  const errors = [];
  const recorder = new PlaywrightRecorder({
    config: {},
    store: { append: async (action) => actions.push(action), list: async () => actions },
    logger: { info: () => {}, warn: () => {}, error: (...args) => errors.push(args) },
  });
  try {
    const html = '<input id="password" type="password"><input id="current" autocomplete="current-password"><input id="new" autocomplete="new-password"><button id="submit">Continue</button>';
    await recorder.start({ url: `data:text/html,${encodeURIComponent(html)}`, browserChannel: 'msedge', headless: true });
    for (const id of ['password', 'current', 'new']) {
      await recorder.page.locator(`#${id}`).evaluate((el) => el.setAttribute('value', 'test-only-private-value'));
      await recorder.page.locator(`#${id}`).fill('test-only-private-value');
      await recorder.page.locator('#submit').click();
    }
    await recorder.queue;
    const fills = actions.filter((action) => action.type === 'fill');
    assert.equal(fills.length, 3, JSON.stringify({ actions, errors }));
    assert.ok(fills.every((action) => action.value === PASSWORD_REFERENCE && action.html === ''));
    assert.doesNotMatch(JSON.stringify(actions), /test-only-private-value/);
    assert.deepEqual(errors, []);
  } finally {
    await recorder.stop();
  }
});
