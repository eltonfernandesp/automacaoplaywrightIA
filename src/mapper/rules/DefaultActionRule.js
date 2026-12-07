'use strict';

const { ActionType, isAssertion, isPrecondition } = require('../../core/ActionTypes');
const { GherkinValue } = require('../../core/GherkinValue');
const { getPhrases } = require('../phrases');

/**
 * Regra generica orientada a dados: cobre todos os tipos conhecidos usando o
 * dicionario de frases. Evita uma classe por tipo (DRY) sem perder extensibilidade.
 *
 * Contrato de regra: match(actions, index, context) -> { steps, consumed } | null
 */
class DefaultActionRule {
  constructor({ priority = 100 } = {}) {
    this.name = 'default-action';
    this.priority = priority;
  }

  match(actions, index, context) {
    const action = actions[index];
    const template = getPhrases(context.language)[action.type];
    if (typeof template !== 'function') return null;

    const text = template({
      label: GherkinValue.label(action.friendlyName),
      value: GherkinValue.quoted(action.value),
      url: GherkinValue.quoted(action.url),
    });

    return {
      consumed: 1,
      steps: [
        {
          keyword: this.#keywordFor(action, index, context),
          text,
          actions: [action],
          rule: this.name,
          stepType: action.type,
        },
      ],
    };
  }

  #keywordFor(action, index, context) {
    if (isAssertion(action.type)) return 'then';
    if (isPrecondition(action.type) && (index === 0 || context.onlyPreconditionsSoFar)) {
      return 'given';
    }
    if (action.type === ActionType.NAVIGATE) return 'when';
    return 'when';
  }
}

module.exports = { DefaultActionRule };
