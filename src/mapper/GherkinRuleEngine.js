'use strict';

const { isPrecondition } = require('../core/ActionTypes');
const { getPhrases } = require('./phrases');
const { ActionNormalizer } = require('./ActionNormalizer');
const { DefaultActionRule } = require('./rules/DefaultActionRule');
const { LoginRule } = require('./rules/LoginRule');
const { NavigationRule } = require('./rules/NavigationRule');
const { ConsecutiveClickRule } = require('./rules/ConsecutiveClickRule');

/**
 * Converte acoes gravadas em uma lista de steps Gherkin.
 *
 * Aberto para extensao: injete novas regras no construtor.
 * Fechado para modificacao: o algoritmo de varredura nunca muda.
 */
class GherkinRuleEngine {
  /**
   * @param {object} [deps]
   * @param {Array<{name: string, priority: number, match: Function}>} [deps.rules]
   * @param {ActionNormalizer} [deps.normalizer]
   * @param {string} [deps.language]
   */
  constructor({
    rules,
    normalizer = new ActionNormalizer(),
    language = 'en',
    urlResolver = null,
    clickGroupThreshold = 3,
  } = {}) {
    this.urlResolver = urlResolver;
    this.rules = (
      rules || [
        new NavigationRule({ urlResolver }),
        new LoginRule(),
        new ConsecutiveClickRule({ threshold: clickGroupThreshold }),
        new DefaultActionRule(),
      ]
    ).sort((a, b) => a.priority - b.priority);
    this.normalizer = normalizer;
    this.language = language;
  }

  /**
   * @param {import('../core/RecordedAction').RecordedAction[]} rawActions
   * @param {{language?: string, registerUrls?: boolean}} [options]
   * @returns {Array<{keyword: string, displayKeyword: string, text: string, actions: any[], rule: string}>}
   */
  toSteps(rawActions, options = {}) {
    const language = options.language || this.language;
    const actions = this.normalizer.normalize(rawActions);
    const steps = [];

    let index = 0;
    let onlyPreconditionsSoFar = true;

    while (index < actions.length) {
      const context = {
        language,
        onlyPreconditionsSoFar,
        index,
        urlResolver: options.urlResolver || this.urlResolver,
        registerUrls: Boolean(options.registerUrls),
      };
      const result = this.#firstMatch(actions, index, context);
      steps.push(...result.steps);
      const consumedActions = actions.slice(index, index + result.consumed);
      if (!consumedActions.every((action) => isPrecondition(action.type))) {
        onlyPreconditionsSoFar = false;
      }
      index += result.consumed;
    }

    return this.#applyAndKeywords(steps, language);
  }

  #firstMatch(actions, index, context) {
    for (const rule of this.rules) {
      const result = rule.match(actions, index, context);
      if (result && result.consumed > 0) return result;
    }
    return { consumed: 1, steps: [] };
  }

  /** Substitui repeticoes de Given/When/Then consecutivos por And (leitura natural). */
  #applyAndKeywords(steps, language) {
    const { keywords } = getPhrases(language);
    let previous = null;
    return steps.map((step) => {
      const displayKeyword = step.keyword === previous ? keywords.and : keywords[step.keyword];
      previous = step.keyword;
      return { ...step, displayKeyword, language };
    });
  }
}

module.exports = { GherkinRuleEngine };
