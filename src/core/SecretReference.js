'use strict';

const PASSWORD_REFERENCE = '${ENV:QA_SKILL_PASSWORD}';

function resolveFillValue(value) {
  const text = String(value);
  const match = /^\$\{ENV:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(text);
  if (!match) return text;
  const variableName = match[1];
  if (!Object.hasOwn(process.env, variableName)) {
    throw new Error(`Variavel de ambiente obrigatoria nao definida: ${variableName}.`);
  }
  return process.env[variableName];
}

const RESOLVE_FILL_VALUE_SOURCE = resolveFillValue.toString();

module.exports = { PASSWORD_REFERENCE, resolveFillValue, RESOLVE_FILL_VALUE_SOURCE };
