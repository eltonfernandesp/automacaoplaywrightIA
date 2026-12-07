'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { UiServer } = require('../src/ui/UiServer');

async function start(t, overrides = {}) {
  const calls = [];
  const app = {
    config: {},
    outputRootInfo: { path: 'project' },
    listActions: async () => [],
    updateConfig: (body) => { calls.push(body); return body; },
    validateReview: async () => ({ status: 'done', message: 'Contratos preservados' }),
    clearActions: async () => { calls.push('clear'); return { status: 'idle' }; },
    ...overrides,
  };
  const server = new UiServer({ app });
  await new Promise((resolve, reject) => {
    server.server.once('error', reject);
    server.server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.server.address().port;
  server.origin = `http://127.0.0.1:${port}`;
  t.after(() => server.close());
  function request(url, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: url, method, headers }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const page = await request('/');
  assert.equal(page.status, 200);
  const token = /name="qa-skill-token" content="([a-f0-9]{64})"/.exec(page.body)?.[1];
  assert.ok(token);
  return { server, request, token, calls, page };
}

test('limpar acoes retorna a revisao limpa pela API autenticada e sem cache', async (t) => {
  const { request, token, calls } = await start(t);
  const result = await request('/api/actions/clear', {
    method: 'POST',
    headers: { 'X-QA-Skill-Token': token, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(result.body), { cleared: true, review: { status: 'idle' } });
  assert.deepEqual(calls, ['clear']);
});

test('all API routes require a per-run token including read-only routes', async (t) => {
  const { request, token, page } = await start(t);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  for (const [url, method] of [
    ['/api/state', 'GET'], ['/api/review', 'GET'], ['/api/config', 'POST'],
    ['/api/instance', 'GET'], ['/api/session/new', 'POST'],
    ['/api/recording/start', 'POST'], ['/api/not-a-route', 'GET'],
  ]) {
    assert.equal((await request(url, { method })).status, 403);
    assert.equal((await request(url, { method, headers: { 'X-QA-Skill-Token': 'a'.repeat(64) } })).status, 403);
  }
  assert.equal((await request('/api/state', { headers: { 'X-QA-Skill-Token': token } })).status, 200);
  assert.equal((await request('/api/state', { headers: { 'X-QA-Skill-Token': 'z'.repeat(64) } })).status, 403);
});

test('nova sessao nao concorre com alteracoes em andamento ou novas alteracoes', async (t) => {
  let releaseConfig;
  let configStarted;
  const configRunning = new Promise((resolve) => { configStarted = resolve; });
  let releaseReset;
  let resetStarted;
  const resetRunning = new Promise((resolve) => { resetStarted = resolve; });
  const { request, token } = await start(t, {
    startRecording: async () => {
      configStarted();
      await new Promise((resolve) => { releaseConfig = resolve; });
      return {};
    },
    startNewSession: async () => {
      resetStarted();
      await new Promise((resolve) => { releaseReset = resolve; });
    },
  });
  const post = (url) => request(url, {
    method: 'POST', headers: { 'X-QA-Skill-Token': token, 'Content-Type': 'application/json' }, body: '{}',
  });
  const config = post('/api/recording/start');
  await configRunning;
  assert.equal((await post('/api/session/new')).status, 400);
  releaseConfig();
  assert.equal((await config).status, 200);
  const reset = post('/api/session/new');
  await resetRunning;
  assert.equal((await post('/api/config')).status, 400);
  assert.equal((await post('/api/session/new')).status, 400);
  releaseReset();
  assert.equal((await reset).status, 200);
});

test('rebinding hosts and cross-origin requests cannot read UI tokens or mutate config', async (t) => {
  const { server, request, token, calls } = await start(t);
  for (const headers of [
    { Host: 'attacker.example' },
    { Host: '127.0.0.1:1' },
    { Host: 'localhost' },
    { Origin: 'https://attacker.example' },
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'same-site' },
  ]) {
    for (const url of ['/', '/index.html', '/app.js', '/api/state']) {
      assert.equal((await request(url, { headers: { ...headers, 'X-QA-Skill-Token': token } })).status, 403);
    }
    assert.equal((await request('/api/config', {
      method: 'POST',
      headers: { ...headers, 'X-QA-Skill-Token': token, 'Content-Type': 'application/json' },
      body: '{}',
    })).status, 403);
  }
  assert.deepEqual(calls, []);
  assert.equal((await request('/api/config', {
    method: 'POST',
    headers: { Origin: server.origin, 'Sec-Fetch-Site': 'same-origin', 'X-QA-Skill-Token': token, 'Content-Type': 'application/json; charset=utf-8' },
    body: '{"language":"pt"}',
  })).status, 200);
  assert.deepEqual(calls, [{ language: 'pt' }]);
});

test('POST requests reject simple content types and malformed JSON without mutation', async (t) => {
  const { request, token, calls } = await start(t);
  for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
    const headers = { 'X-QA-Skill-Token': token };
    if (type) headers['Content-Type'] = type;
    assert.equal((await request('/api/config', { method: 'POST', headers, body: '{}' })).status, 415);
  }
  assert.equal((await request('/api/config', {
    method: 'POST', headers: { 'X-QA-Skill-Token': token, 'Content-Type': 'application/json' }, body: '{',
  })).status, 400);
  assert.deepEqual(calls, []);
});

test('tokens from a previous execution are rejected', async (t) => {
  const first = await start(t);
  const second = await start(t);
  assert.notEqual(first.token, second.token);
  assert.equal((await second.request('/api/state', { headers: { 'X-QA-Skill-Token': first.token } })).status, 403);
});

test('validacao explicita da revisao esta exposta pela API autenticada', async (t) => {
  const { request, token, page } = await start(t);
  assert.match(page.body, /id="btnValidateReview"/);
  const result = await request('/api/review/validate', {
    method: 'POST', headers: { 'X-QA-Skill-Token': token, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(result.body).status, 'done');
});
