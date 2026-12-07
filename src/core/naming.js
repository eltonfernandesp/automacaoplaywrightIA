'use strict';

const ACCENTS = /[\u0300-\u036f]/g;

/** Remove acentos e normaliza para ASCII simples. */
function deburr(text) {
  return String(text || '').normalize('NFD').replace(ACCENTS, '');
}

/** "Salvar Pedido" -> "salvar-pedido" */
function toKebabCase(text) {
  return deburr(text)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
}

/** "Salvar Pedido" -> "SalvarPedido" */
function toPascalCase(text) {
  return toKebabCase(text)
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/** "Salvar Pedido" -> "salvarPedido" */
function toCamelCase(text) {
  const pascal = toPascalCase(text);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/** Nome de arquivo seguro em Windows/Linux. */
function toFileSlug(text, fallback = 'scenario') {
  const slug = toKebabCase(text);
  return slug || fallback;
}

/** Escapa um valor para interpolar dentro de string JS com aspas simples. */
function escapeSingleQuotes(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, '\\n');
}

/** Escapa um valor para interpolar dentro de uma frase Gherkin com aspas duplas. */
function escapeGherkinQuotes(value) {
  // Delegado ao GherkinValue para existir uma unica regra de escape no projeto (DRY).
  const { GherkinValue } = require('./GherkinValue');
  return GherkinValue.quoted(value);
}

/** Escapa caracteres especiais de regex (usado nas expressoes dos steps). */
function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  deburr,
  toKebabCase,
  toPascalCase,
  toCamelCase,
  toFileSlug,
  escapeSingleQuotes,
  escapeGherkinQuotes,
  escapeRegExp,
};
