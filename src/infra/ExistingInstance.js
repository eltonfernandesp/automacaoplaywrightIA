'use strict';

const http = require('http');
const path = require('path');

function request(port, route, { token, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const headers = token ? { 'X-QA-Skill-Token': token } : {};
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method, headers, timeout: method === 'POST' ? 120000 : 5000 }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 1024 * 1024) req.destroy(new Error('Resposta da instancia existente muito grande.'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('Tempo esgotado ao consultar a instancia existente.')));
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

async function resetExistingInstance(port, toolDir) {
  const page = await request(port, '/');
  const token = /name="qa-skill-token" content="([a-f0-9]{64})"/.exec(page.body)?.[1];
  if (page.status !== 200 || !token) throw new Error('A porta esta ocupada por outro servico.');
  const info = await request(port, '/api/instance', { token });
  if (info.status !== 200) throw new Error('A porta esta ocupada por outra instancia ou versao do aplicativo.');
  const instance = JSON.parse(info.body);
  if (typeof instance.toolDir !== 'string' || path.resolve(instance.toolDir).toLowerCase() !== path.resolve(toolDir).toLowerCase()) {
    throw new Error('A porta esta ocupada por outra instalacao do aplicativo.');
  }
  const response = await request(port, '/api/session/new', { token, method: 'POST' });
  if (response.status !== 200) {
    const payload = JSON.parse(response.body);
    throw new Error(payload.error || 'Nao foi possivel iniciar uma nova sessao.');
  }
}

module.exports = { resetExistingInstance };
