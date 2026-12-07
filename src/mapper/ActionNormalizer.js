'use strict';

const { ActionType } = require('../core/ActionTypes');

/** Acoes que representam uma intencao do usuario (nao um efeito da aplicacao). */
const INTERACTIONS = [
  ActionType.CLICK,
  ActionType.FILL,
  ActionType.SELECT,
  ActionType.CHECK,
  ActionType.UNCHECK,
  ActionType.PRESS,
];

/**
 * Remove ruido tipico de gravacao antes da conversao em Gherkin.
 * Responsabilidade unica: limpar a lista de acoes (nao conhece Gherkin).
 */
class ActionNormalizer {
  /**
   * @param {import('../core/RecordedAction').RecordedAction[]} actions
   * @returns {import('../core/RecordedAction').RecordedAction[]}
   */
  normalize(actions) {
    return this.#dropRepeatedClicks(
      this.#dropConsequentNavigations(
        this.#dropRedundantNavigations(this.#dropFocusClicks(this.#collapseConsecutiveFills([...actions])))
      )
    );
  }

  #sameTarget(first, second) {
    return Boolean(first.selector) && first.selector === second.selector &&
      JSON.stringify(first.frameChain || []) === JSON.stringify(second.frameChain || []);
  }

  /** Mantem apenas o ultimo valor quando pausas na digitacao geram fills consecutivos. */
  #collapseConsecutiveFills(actions) {
    return actions.filter((action, index) => {
      const next = actions[index + 1];
      return !(action.type === ActionType.FILL && next?.type === ActionType.FILL && this.#sameTarget(action, next));
    });
  }

  /**
   * Descarta navegacoes que sao **consequencia** de um clique (redirects de SSO,
   * troca de rota em SPA). Elas nao sao instrucoes do teste manual e, se virassem
   * steps, disputariam a navegacao que a propria aplicacao ja faz.
   */
  #dropConsequentNavigations(actions) {
    let interactedSinceNavigation = false;
    let keptFirstNavigation = false;

    return actions.filter((action) => {
      if (INTERACTIONS.includes(action.type)) {
        interactedSinceNavigation = true;
        return true;
      }
      if (action.type !== ActionType.NAVIGATE) return true;

      // Redirect encadeado: a primeira navegacao da sequencia ja expressa a intencao.
      if (keptFirstNavigation && !interactedSinceNavigation) return false;
      if (interactedSinceNavigation) return false;

      keptFirstNavigation = true;
      return true;
    });
  }

  /** Cliques consecutivos identicos (duplo clique / re-render) viram um so. */
  #dropRepeatedClicks(actions) {
    return actions.filter((action, index) => {
      if (action.type !== ActionType.CLICK || index === 0) return true;
      const previous = actions[index - 1];
      return !(
        previous.type === ActionType.CLICK &&
        this.#sameTarget(previous, action) &&
        previous.friendlyName === action.friendlyName
      );
    });
  }

  /** Clique que apenas da foco em um campo preenchido logo em seguida. */
  #dropFocusClicks(actions) {
    return actions.filter((action, index) => {
      if (action.type !== ActionType.CLICK) return true;
      const next = actions[index + 1];
      if (!next) return true;
      const isSameTarget = this.#sameTarget(next, action);
      const isInputFollowUp = [ActionType.FILL, ActionType.SELECT, ActionType.CHECK, ActionType.UNCHECK].includes(
        next.type
      );
      return !(isSameTarget && isInputFollowUp);
    });
  }

  /** Navegacoes repetidas (redirects/SPA) para a mesma URL. */
  #dropRedundantNavigations(actions) {
    let lastNavigationUrl = null;
    return actions.filter((action) => {
      if (action.type !== ActionType.NAVIGATE) return true;
      const url = this.#normalizeUrl(action.value || action.url);
      if (url === lastNavigationUrl) return false;
      lastNavigationUrl = url;
      return true;
    });
  }

  #normalizeUrl(url) {
    return String(url || '').replace(/[#?].*$/, '').replace(/\/$/, '');
  }
}

module.exports = { ActionNormalizer };
