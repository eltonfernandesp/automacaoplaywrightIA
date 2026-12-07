'use strict';

/**
 * Tipos de acao suportados pelo recorder.
 * Unico ponto de verdade (DRY) para recorder, regras de mapeamento e geradores.
 */
const ActionType = Object.freeze({
  NAVIGATE: 'navigate',
  CLICK: 'click',
  FILL: 'fill',
  SELECT: 'select',
  CHECK: 'check',
  UNCHECK: 'uncheck',
  PRESS: 'press',
  ASSERT_VISIBLE: 'assertVisible',
  ASSERT_TEXT: 'assertText',
  ASSERT_URL: 'assertUrl',
});

const ASSERTION_TYPES = Object.freeze([
  ActionType.ASSERT_VISIBLE,
  ActionType.ASSERT_TEXT,
  ActionType.ASSERT_URL,
]);

const PRECONDITION_TYPES = Object.freeze([ActionType.NAVIGATE]);

/** @param {string} type */
function isAssertion(type) {
  return ASSERTION_TYPES.includes(type);
}

/** @param {string} type */
function isPrecondition(type) {
  return PRECONDITION_TYPES.includes(type);
}

/** @param {string} type */
function isKnownType(type) {
  return Object.values(ActionType).includes(type);
}

module.exports = { ActionType, ASSERTION_TYPES, isAssertion, isPrecondition, isKnownType };
