'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const childProcess = require('node:child_process');
const { normalizeServerPort } = require('../src/infra/ServerPort');
const { browserCommand, openBrowser } = require('../src/infra/BrowserLauncher');
const { loadConfig, getToolDir } = require('../src/infra/ConfigLoader');
const { resetExistingInstance } = require('../src/infra/ExistingInstance');
const { UiServer } = require('../src/ui/UiServer');
const { SkillApplication } = require('../src/app/SkillApplication');

const INVALID_PORTS = [
  undefined, null, true, {}, [], '', ' ', '7788x', '1.5', 'NaN',
  0, -1, 65536, 1.5, NaN, Infinity,
  '$(echo probe)', '" & echo probe & "', '\\\\.\\pipe\\qa-skill-probe',
];

test('ports are numeric TCP ports, never socket paths or shell strings', () => {
  for (const value of INVALID_PORTS) {
    assert.throws(() => normalizeServerPort(value), /Porta da interface invalida/);
    assert.throws(() => loadConfig({ server: { port: value === undefined ? null : value } }), /Porta da interface invalida/);
  }
  for (const value of [1, 7788, 65535, '7788', '65535']) {
    assert.equal(normalizeServerPort(value), Number(value));
    assert.equal(loadConfig({ server: { port: value } }).server.port, Number(value));
  }
});

test('ports loaded from the config file are validated and normalized', (t) => {
  let port = '\\\\.\\pipe\\qa-skill-probe';
  const original = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => path.basename(String(file)) === 'qa-skill.config.json'
    ? JSON.stringify({ server: { port } })
    : original(file, ...args));
  assert.throws(() => loadConfig(), /Porta da interface invalida/);
  port = '7788';
  assert.equal(loadConfig().server.port, 7788);
});

test('invalid config updates fail before mutation or persistence', () => {
  const config = { server: { port: 7788 } };
  const app = { config };
  for (const port of INVALID_PORTS.filter((value) => value !== undefined)) {
    assert.throws(() => SkillApplication.prototype.updateConfig.call(app, { server: { port } }), /Porta da interface invalida/);
    assert.equal(app.config, config);
    assert.equal(app.config.server.port, 7788);
  }
});

test('valid config updates persist a numeric port', (t) => {
  const writes = [];
  t.mock.method(fs, 'mkdirSync', () => {});
  t.mock.method(fs, 'writeFileSync', (file, content) => writes.push(JSON.parse(content)));
  const app = {
    config: loadConfig({ server: { port: 7788 } }),
    recorder: {},
    store: {},
    sessionsDir: 'reports',
  };
  const updated = SkillApplication.prototype.updateConfig.call(app, { server: { port: '7789' } });
  assert.equal(updated.server.port, 7789);
  assert.equal(app.recorder.config, updated);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].server.port, 7789);
});

test('UiServer rejects invalid ports before calling listen', async () => {
  const server = new UiServer({ app: {} });
  server.server.listen = () => { throw new Error('Unexpected socket creation'); };
  for (const port of INVALID_PORTS) {
    await assert.rejects(server.listen(port), /Porta da interface invalida/);
  }
});

test('UiServer passes a numeric port and loopback host to the HTTP server', async () => {
  const server = new UiServer({ app: {} });
  const calls = [];
  server.server.listen = (port, host, callback) => {
    calls.push({ port, host });
    callback();
  };
  assert.equal(await server.listen('7788'), 'http://127.0.0.1:7788');
  assert.deepEqual(calls, [{ port: 7788, host: '127.0.0.1' }]);
});

test('browser commands use fixed executables and separate arguments for each platform', () => {
  const url = 'http://127.0.0.1:7788';
  assert.deepEqual(browserCommand(url, 'win32'), { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] });
  assert.deepEqual(browserCommand(url, 'darwin'), { file: 'open', args: [url] });
  assert.deepEqual(browserCommand(url, 'linux'), { file: 'xdg-open', args: [url] });
  for (const value of [
    'http://127.0.0.1:7788" & echo probe',
    'http://127.0.0.1:$(echo probe)', 'https://example.com', 'http://127.0.0.1:0',
    'http://127.0.0.1:65536', 'http://127.0.0.1:7788\n', null,
  ]) assert.throws(() => browserCommand(value));
});

test('browser launch disables shell execution and propagates opener errors', async (t) => {
  const url = 'http://127.0.0.1:7788';
  const calls = [];
  let failure;
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    calls.push({ file, args, options });
    callback(failure);
  });
  await openBrowser(url);
  assert.deepEqual(calls[0], { ...browserCommand(url), options: { shell: false, windowsHide: true } });
  failure = new Error('Opener unavailable');
  await assert.rejects(openBrowser(url), /Opener unavailable/);
  await assert.rejects(openBrowser('http://127.0.0.1:$(echo probe)'), /URL da interface invalida/);
  assert.equal(calls.length, 2);
});

test('occupied ports reuse only the configured port and reject incompatible options', async () => {
  const ports = [];
  const resets = [];
  let occupied = false;
  class FakeServer {
    async listen(port) {
      ports.push(port);
      if (occupied) throw Object.assign(new Error('Occupied'), { code: 'EADDRINUSE' });
      return `http://127.0.0.1:${port}`;
    }
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'bin', 'qa-skill.js'), 'utf8');
  const context = vm.createContext({
    require: (name) => {
      if (name.endsWith('/UiServer')) return { UiServer: FakeServer };
      if (name.endsWith('/ServerPort')) return { normalizeServerPort };
      if (name.endsWith('/ExistingInstance')) return { resetExistingInstance: async (...args) => resets.push(args) };
      return {};
    },
  });
  vm.runInContext(source.slice(0, source.indexOf('main().catch(')), context);
  const logger = { warn: () => {} };
  const app = { config: { toolDir: 'tool' } };
  await context.startServer(app, logger, '7788');
  assert.deepEqual(ports, [7788]);
  ports.length = 0;
  occupied = true;
  const reused = await context.startServer(app, logger, 65535);
  assert.equal(reused.server, null);
  assert.equal(reused.url, 'http://127.0.0.1:65535');
  assert.deepEqual(resets, [[65535, 'tool']]);
  assert.deepEqual(ports, [65535]);
  ports.length = 0;
  await assert.rejects(context.startServer(app, logger, 7788, false), /Porta 7788 ocupada/);
  assert.deepEqual(ports, [7788]);
  assert.equal(resets.length, 1);
  ports.length = 0;
  await assert.rejects(context.startServer(app, logger, '\\\\.\\pipe\\qa-skill-probe'), /Porta da interface invalida/);
  assert.deepEqual(ports, []);
});

test('reopening resets the same installation, but never a different installation', async (t) => {
  let resets = 0;
  const server = new UiServer({ app: { startNewSession: async () => { resets += 1; } } });
  await new Promise((resolve, reject) => {
    server.server.once('error', reject);
    server.server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.server.address().port;
  server.origin = `http://127.0.0.1:${port}`;
  t.after(() => server.close());
  await assert.rejects(resetExistingInstance(port, path.join(getToolDir(), 'other')), /outra instalacao/);
  assert.equal(resets, 0);
  await resetExistingInstance(port, getToolDir());
  assert.equal(resets, 1);
});

test('new session stops recording and clears review and actions without deleting history', async () => {
  const steps = [];
  const app = {
    isRecording: true,
    outputRootInfo: { path: 'project', error: '' },
    sessionsDir: 'reports',
    stopRecording: async () => steps.push('stop'),
    reviewer: { reset: async () => steps.push('review') },
    recorder: { clearActions: async () => steps.push('clear') },
    store: { startNewSession: async () => steps.push('session') },
    lastGeneration: {},
    envChanges: ['old'],
  };
  await SkillApplication.prototype.startNewSession.call(app);
  assert.deepEqual(steps, ['stop', 'review', 'clear', 'session']);
  assert.equal(app.lastGeneration, null);
  assert.deepEqual(app.envChanges, []);
  app.isRecording = false;
  app.outputRootInfo = { path: '', error: 'Projeto nao encontrado' };
  steps.length = 0;
  await SkillApplication.prototype.startNewSession.call(app);
  assert.deepEqual(steps, ['clear', 'session']);
});
