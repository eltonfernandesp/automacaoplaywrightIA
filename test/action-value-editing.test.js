'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JsonlActionStore } = require('../src/infra/JsonlActionStore');

function createStore() {
  return new JsonlActionStore({
    sessionsDir: 'sessions',
    writer: { appendLine: async () => {} },
  });
}

test('updates text and navigation action values used by later generation', async () => {
  const store = createStore();
  await store.append({ id: 'fill-1', type: 'fill', value: 'old text', selector: '#name' });
  await store.append({
    id: 'navigate-1', type: 'navigate', value: 'https://old.example', url: 'https://old.example',
    label: 'https://old.example',
  });

  await store.updateValue('fill-1', 'corrected text');
  await store.updateValue('navigate-1', 'https://new.example/path');

  const [fill, navigate] = await store.list();
  assert.equal(fill.value, 'corrected text');
  assert.equal(fill.selector, '#name');
  assert.equal(navigate.value, 'https://new.example/path');
  assert.equal(navigate.url, 'https://new.example/path');
  assert.equal(navigate.label, 'https://new.example/path');
});

test('rejects edits to unsupported actions, password fields, and missing actions', async () => {
  const store = createStore();
  await store.append({ id: 'click-1', type: 'click' });
  await store.append({ id: 'password-1', type: 'fill', inputType: 'password', value: '${ENV:QA_SKILL_PASSWORD}' });

  await assert.rejects(store.updateValue('click-1', 'text'), /nao pode ser editado/);
  await assert.rejects(store.updateValue('password-1', 'secret'), /nao pode ser editado/);
  await assert.rejects(store.updateValue('missing', 'text'), /Acao nao encontrada/);
  await assert.rejects(store.updateValue('click-1', 42), /deve ser texto/);
});
