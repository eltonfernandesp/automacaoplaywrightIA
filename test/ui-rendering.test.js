'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.childNodes = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.classes = new Set();
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
    };
  }

  set innerHTML(value) {
    throw new Error(`Unexpected HTML parsing: ${value}`);
  }

  get innerHTML() {
    throw new Error('Unexpected HTML serialization');
  }

  set textContent(value) {
    this.replaceChildren({ textContent: String(value) });
  }

  get textContent() {
    return this.childNodes.map((node) => node.textContent).join('');
  }

  get lastElementChild() {
    return this.childNodes[this.childNodes.length - 1];
  }

  appendChild(node) {
    this.childNodes.push(node);
  }

  replaceChildren(...nodes) {
    this.childNodes = nodes;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  addEventListener(name, listener) {
    this.listeners[name] = listener;
  }
}

function loadUi(globals = {}) {
  const elements = new Map();
  const tbody = new Element('tbody');
  const document = {
    createElement: (tag) => new Element(tag),
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, new Element('div'));
      return elements.get(id);
    },
    querySelector: () => tbody,
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'public', 'app.js'), 'utf8');
  const context = vm.createContext({ document, ...globals });
  // Exercise rendering without starting API polling or binding the full UI.
  vm.runInContext(source.slice(0, source.indexOf('(async function bootstrap()')), context);
  return { context, elements, tbody };
}

test('renderActions treats every recorded value as text without parsing HTML', () => {
  const { context, elements, tbody } = loadUi();
  const payload = '"><img src=x onerror="globalThis.__qaSecurityProbe=true">';
  context.actions = [{ id: payload, type: payload, label: payload, value: payload, selector: payload }];
  vm.runInContext('renderActions(actions)', context);
  assert.equal(elements.get('actionCount').textContent, '1');
  const row = tbody.childNodes[0];
  assert.equal(row.tagName, 'tr');
  assert.equal(row.childNodes.length, 6);
  assert.deepEqual(row.childNodes.slice(0, 5).map((cell) => cell.textContent), ['1', payload, payload, payload, payload]);
  assert.equal(row.childNodes[4].className, 'mono');
  const button = row.childNodes[5].childNodes[0];
  assert.equal(button.tagName, 'button');
  assert.equal(button.dataset.id, payload);
  assert.equal(button.textContent, 'x');
  assert.equal(button.title, 'Remover');
  assert.equal(typeof button.listeners.click, 'function');

  vm.runInContext('renderActions([])', context);
  assert.equal(tbody.childNodes.length, 0);
  assert.equal(elements.get('actionCount').textContent, '0');
});

test('loading restores original nodes and listeners across repeated updates without parsing HTML', () => {
  const { context } = loadUi();
  const button = new Element('button');
  const icon = new Element('span');
  const listener = () => {};
  icon.addEventListener('click', listener);
  const text = { textContent: 'Original label' };
  button.replaceChildren(icon, text);
  context.button = button;
  context.label = '<img src=x onerror="globalThis.__qaSecurityProbe=true">';
  vm.runInContext('setButtonLoading(button, true, label)', context);
  assert.equal(button.childNodes[0].className, 'spinner');
  assert.equal(button.childNodes[0].attributes['aria-hidden'], 'true');
  assert.equal(button.childNodes[1].textContent, context.label);
  assert.equal(button.attributes['aria-busy'], 'true');
  assert.ok(button.classes.has('loading'));

  vm.runInContext('setButtonLoading(button, true); setButtonLoading(button, false)', context);
  assert.deepEqual(button.childNodes, [icon, text]);
  assert.equal(icon.listeners.click, listener);
  assert.equal(button.attributes['aria-busy'], undefined);
  assert.ok(!button.classes.has('loading'));

  vm.runInContext('setButtonLoading(button, false); setButtonLoading(button, true); setButtonLoading(button, false)', context);
  assert.deepEqual(button.childNodes, [icon, text]);
});

test('revisao pendente bloqueia gerar/revisar e expoe a acao de validacao', () => {
  const { context, elements } = loadUi();
  vm.runInContext('reviewPending = true; syncButtons()', context);
  assert.equal(elements.get('btnGenerate').disabled, true);
  assert.equal(elements.get('btnReview').disabled, true);
  assert.equal(elements.get('btnValidateReview').hidden, false);
  assert.equal(elements.get('btnValidateReview').disabled, false);
  vm.runInContext('reviewRunning = true; syncButtons()', context);
  assert.equal(elements.get('btnValidateReview').disabled, true);
  vm.runInContext('reviewRunning = false; reviewPending = false; syncButtons()', context);
  assert.equal(elements.get('btnGenerate').disabled, false);
  assert.equal(elements.get('btnReview').disabled, false);
  assert.equal(elements.get('btnValidateReview').hidden, true);
});

test('limpar revisao libera botoes, limpa detalhes e ignora resposta antiga do polling', async () => {
  let poll;
  let resolveReview;
  let cancelled = false;
  const { context, elements } = loadUi({
    setInterval: (callback) => { poll = callback; return 1; },
    clearInterval: (timer) => { if (timer === 1) cancelled = true; },
  });
  Object.defineProperty(elements.get('reviewDetails'), 'innerHTML', {
    writable: true, value: 'Revisao anterior',
  });
  context.pendingReview = new Promise((resolve) => { resolveReview = resolve; });
  vm.runInContext("reviewPending = true; api.reviewStatus = () => pendingReview; watchReview(); syncButtons()", context);
  const inFlight = poll();
  vm.runInContext("clearReviewState({ status: 'idle' })", context);
  assert.equal(cancelled, true);
  assert.equal(elements.get('reviewDetails').innerHTML, '');
  assert.equal(elements.get('reviewReport').textContent, '');
  assert.equal(elements.get('reviewReport').hidden, true);
  assert.equal(elements.get('btnGenerate').disabled, false);
  assert.equal(elements.get('btnReview').disabled, false);
  assert.equal(elements.get('btnValidateReview').hidden, true);
  resolveReview({ status: 'dispatched', message: 'Resposta antiga' });
  await inFlight;
  assert.equal(elements.get('btnGenerate').disabled, false);
  assert.equal(elements.get('reviewDetails').innerHTML, '');
});

test('limpeza bloqueia geracao e validacao enquanto esta em andamento', () => {
  const { context, elements } = loadUi();
  vm.runInContext('busyButtons.add(ui.btnClear); syncButtons()', context);
  assert.equal(elements.get('btnGenerate').disabled, true);
  assert.equal(elements.get('btnReview').disabled, true);
  assert.equal(elements.get('btnValidateReview').disabled, true);
  vm.runInContext('busyButtons.delete(ui.btnClear); syncButtons()', context);
  assert.equal(elements.get('btnGenerate').disabled, false);
  vm.runInContext('busyButtons.add(ui.btnGenerate); syncButtons()', context);
  assert.equal(elements.get('btnClear').disabled, true);
});
