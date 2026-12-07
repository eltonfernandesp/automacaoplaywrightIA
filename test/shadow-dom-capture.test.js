'use strict';

const test = require('node:test');
const { browserAvailable } = require('./helpers/sandbox');
const assert = require('node:assert/strict');
const { PlaywrightRecorder } = require('../src/recorder/PlaywrightRecorder');

test('captures value and a usable selector for text inputs inside open web-component shadow roots', async (t) => {
  if (!(await browserAvailable())) return t.skip('nenhum navegador Chromium/Chrome/Edge disponivel');
  const actions = [];
  const recorder = new PlaywrightRecorder({
    config: {},
    store: { append: async (action) => actions.push(action), list: async () => actions },
    logger: { info: () => {}, warn: () => {}, error: (error) => { throw new Error(error); } },
  });
  const html = `
    <script>
      customElements.define('fsn-input-text', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = '<input class="fsn-input-field" aria-label="Código *">';
        }
      });
    </script>
    <fsn-input-text label="Código"></fsn-input-text>
  `;

  try {
    await recorder.start({
      url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
      browserChannel: 'msedge',
      headless: true,
    });
    await recorder.page.locator('fsn-input-text input').fill('ABC-123');
    await recorder.page.waitForTimeout(700);
    await recorder.queue;

    const fill = actions.find((action) => action.type === 'fill');
    assert.ok(fill, 'expected a fill action from the shadow input');
    assert.equal(fill.value, 'ABC-123');
    assert.equal(fill.label, 'Código *');
    assert.equal(fill.selector, 'fsn-input-text[label="Código"] input[aria-label="Código\\ \\*"]');
    assert.equal(await recorder.page.locator(fill.selector).inputValue(), 'ABC-123');
  } finally {
    await recorder.stop();
  }
});
