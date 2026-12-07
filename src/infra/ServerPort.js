'use strict';

function normalizeServerPort(value) {
  const port = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError('Porta da interface invalida: informe um inteiro entre 1 e 65535.');
  }
  return port;
}

module.exports = { normalizeServerPort };
