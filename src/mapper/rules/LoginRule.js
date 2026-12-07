'use strict';

const { ActionType } = require('../../core/ActionTypes');
const { GherkinValue } = require('../../core/GherkinValue');

const LOGIN_KEYWORDS = /(login|log in|entrar|sign in|acessar|autenticar|submit)/i;

/**
 * Agrupa "usuario + senha (+ botao entrar)" em um unico step de negocio.
 * Exemplo de extensao por Open/Closed: o motor nao muda, so recebe mais uma regra.
 */
class LoginRule {
  constructor({ priority = 10 } = {}) {
    this.name = 'login';
    this.stepType = 'login';
    this.priority = priority;
  }

  match(actions, index, context) {
    const user = actions[index];
    const password = actions[index + 1];
    if (/^\$\{ENV:[A-Za-z_][A-Za-z0-9_]*\}$/.test(password?.value || '')) return null;
    if (!this.#isTextFill(user) || !this.#isPasswordFill(password)) return null;

    const submit = actions[index + 2];
    const consumed = this.#isSubmitClick(submit) ? 3 : 2;
    const text =
      context.language === 'pt'
        ? `que estou autenticado com "${GherkinValue.quoted(user.value)}" e "${GherkinValue.quoted(password.value)}"`
        : `I am authenticated "${GherkinValue.quoted(user.value)}" "${GherkinValue.quoted(password.value)}"`;

    return {
      consumed,
      steps: [
        {
          keyword: 'given',
          text,
          actions: actions.slice(index, index + consumed),
          rule: this.name,
          stepType: this.stepType,
        },
      ],
    };
  }

  #isTextFill(action) {
    return Boolean(action) && action.type === ActionType.FILL && !this.#isPasswordField(action);
  }

  #isPasswordFill(action) {
    return Boolean(action) && action.type === ActionType.FILL && this.#isPasswordField(action);
  }

  #isPasswordField(action) {
    return /type="password"/i.test(action.html || '') || /password|senha/i.test(action.selector || '');
  }

  #isSubmitClick(action) {
    if (!action || action.type !== ActionType.CLICK) return false;
    return LOGIN_KEYWORDS.test(`${action.label} ${action.selector} ${action.html}`);
  }
}

module.exports = { LoginRule };
