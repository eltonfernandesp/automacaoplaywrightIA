'use strict';

const { ActionType } = require('../../core/ActionTypes');
const { GherkinValue } = require('../../core/GherkinValue');
const { getPhrases } = require('../phrases');

/**
 * Traduz a navegacao para um nome de pagina em vez da URL literal.
 * As URLs ficam centralizadas no env.js do projeto (fonte unica da verdade).
 */
class NavigationRule {
  /**
   * @param {{priority?: number, urlResolver?: {resolve: Function}}} [options]
   */
  constructor({ priority = 5, urlResolver = null } = {}) {
    this.name = 'navigation';
    this.stepType = 'navigateNamed';
    this.priority = priority;
    this.urlResolver = urlResolver;
  }

  match(actions, index, context) {
    const action = actions[index];
    if (!action || action.type !== ActionType.NAVIGATE) return null;

    const resolver = context.urlResolver || this.urlResolver;
    if (!resolver) return null;

    const url = action.value || action.url;
    const resolved = resolver.resolve(url, { register: Boolean(context.registerUrls) });
    if (!resolved || !resolved.name) return null;

    const phrases = getPhrases(context.language);
    const text = phrases.navigateNamed({ label: GherkinValue.label(resolved.name) });

    return {
      consumed: 1,
      steps: [
        {
          keyword: context.onlyPreconditionsSoFar || index === 0 ? 'given' : 'when',
          text,
          actions: [action],
          rule: this.name,
          stepType: this.stepType,
          meta: { pageName: resolved.name, accessor: resolved.accessor, url: resolved.url },
        },
      ],
    };
  }
}

module.exports = { NavigationRule };
