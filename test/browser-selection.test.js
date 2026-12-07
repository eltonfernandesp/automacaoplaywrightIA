'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

test('selecting Chromium launches the bundled Playwright browser despite an Edge config default', async () => {
  const filename = path.join(__dirname, '..', 'src', 'recorder', 'PlaywrightRecorder.js');
  const nativeRequire = createRequire(filename);
  const launchOptions = [];
  const permissions = [];
  const sequence = [];
  const browser = {
    newContext: async () => ({
      grantPermissions: async (...args) => { permissions.push(args); sequence.push('grant'); },
      exposeBinding: async () => {},
      addInitScript: async () => {},
      newPage: async () => ({
        on: () => {},
        goto: async () => { sequence.push('goto'); },
      }),
      on: () => {},
    }),
    close: async () => {},
  };
  const module = { exports: {} };

  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    URL,
    require: (name) => name === 'playwright-core'
      ? { chromium: { launch: async (options) => { launchOptions.push(options); return browser; } } }
      : nativeRequire(name),
  }, { filename });

  const recorder = new module.exports.PlaywrightRecorder({
    config: { browserChannel: 'msedge', headless: true },
    store: {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });

  const result = await recorder.start({ url: 'https://example.test', browserChannel: '' });

  assert.equal(launchOptions.length, 1);
  assert.equal(Object.hasOwn(launchOptions[0], 'channel'), false);
  assert.equal(result.channel, 'chromium');
  assert.equal(
    JSON.stringify(permissions),
    JSON.stringify([[['local-network-access'], { origin: 'https://example.test' }]])
  );
  assert.deepEqual(sequence, ['grant', 'goto']);
});
