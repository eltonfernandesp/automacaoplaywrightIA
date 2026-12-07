'use strict';

const { ActionType } = require('../../core/ActionTypes');
const { GherkinValue } = require('../../core/GherkinValue');
const { getPhrases } = require('../phrases');

const FORM_CONTROL_ROLES = new Set([
  'checkbox',
  'combobox',
  'listbox',
  'option',
  'radio',
  'slider',
  'spinbutton',
  'switch',
  'textbox',
]);

const FORM_CONTROL_TAG = /(?:^|[-_])(?:input|select|textarea|checkbox|radio|combobox|dropdown|multiselect)(?:[-_]|$)/;

function isFormControl(action) {
  const tagName = String(action.tagName || '').toLowerCase();
  const role = String(action.role || '').toLowerCase();
  return (
    (['input', 'select', 'textarea'].includes(tagName) && role !== 'button') ||
    FORM_CONTROL_ROLES.has(role) ||
    FORM_CONTROL_TAG.test(tagName) ||
    /\bcontenteditable(?:\s|=|>)/i.test(action.html || '')
  );
}

/**
 * Agrupa cliques consecutivos em um unico step com tabela de dados.
 *
 * Motivacao: uma sequencia de navegacao por menus gera varios "And eu clico em ..."
 * e polui o cenario. Um step + tabela le melhor e reaproveita a mesma implementacao.
 */
class ConsecutiveClickRule {
  /**
   * @param {{priority?: number, threshold?: number}} [options]
   */
  constructor({ priority = 20, threshold = 3 } = {}) {
    this.name = 'consecutive-clicks';
    this.stepType = 'clickSequence';
    this.priority = priority;
    this.threshold = Math.max(2, threshold);
  }

  match(actions, index, context) {
    const group = this.#collectClicks(actions, index);
    if (group.length < this.threshold) return null;

    const phrases = getPhrases(context.language);
    const labels = group.map((action) => GherkinValue.cell(action.friendlyName));

    return {
      consumed: group.length,
      steps: [
        {
          keyword: 'when',
          text: phrases.clickSequence({ count: group.length }),
          dataTable: {
            header: [phrases.clickSequenceColumn],
            rows: labels.map((label) => [label]),
          },
          actions: group,
          rule: this.name,
          stepType: this.stepType,
        },
      ],
    };
  }

  #collectClicks(actions, index) {
    const group = [];
    for (let cursor = index; cursor < actions.length; cursor += 1) {
      const action = actions[cursor];
      if (!action || action.type !== ActionType.CLICK || isFormControl(action)) break;
      group.push(action);
    }
    return group;
  }
}

module.exports = { ConsecutiveClickRule };
