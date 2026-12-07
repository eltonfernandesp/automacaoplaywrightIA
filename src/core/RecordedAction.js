'use strict';

const { isKnownType } = require('./ActionTypes');
const { LabelHumanizer } = require('./LabelHumanizer');

let sequence = 0;

/** @returns {string} identificador estavel e legivel da acao */
function nextActionId() {
  sequence += 1;
  return `act_${String(sequence).padStart(4, '0')}`;
}

/**
 * Value object imutavel que representa uma acao capturada na pagina.
 * Nao conhece Playwright, Gherkin ou disco: apenas dados validados.
 */
class RecordedAction {
  /**
   * @param {object} raw
   * @param {string} raw.type
   * @param {string} [raw.selector]
   * @param {string} [raw.value]
   * @param {string} [raw.label]
   * @param {string} [raw.tagName]
   * @param {string} [raw.role]
   * @param {string} [raw.url]
   * @param {string[]} [raw.frameChain]
   * @param {string} [raw.html]
   * @param {number} [raw.timestamp]
   */
  constructor(raw) {
    if (!raw || typeof raw !== 'object') {
      throw new TypeError('RecordedAction requer um objeto de origem.');
    }
    if (!isKnownType(raw.type)) {
      throw new TypeError(`Tipo de acao desconhecido: ${raw.type}`);
    }

    this.id = raw.id || nextActionId();
    this.type = raw.type;
    this.selector = typeof raw.selector === 'string' ? raw.selector : '';
    this.value = raw.value === undefined || raw.value === null ? '' : String(raw.value);
    this.label = sanitizeLabel(raw.label);
    this.resolvedName = sanitizeLabel(raw.resolvedName);
    this.labelCandidates = Array.isArray(raw.labelCandidates)
      ? raw.labelCandidates.map(sanitizeLabel).filter(Boolean)
      : [];
    this.tagName = (raw.tagName || '').toLowerCase();
    this.inputType = (raw.inputType || '').toLowerCase();
    this.role = raw.role || '';
    this.url = raw.url || '';
    this.frameChain = Array.isArray(raw.frameChain) ? raw.frameChain.filter(Boolean) : [];
    this.html = typeof raw.html === 'string' ? raw.html : '';
    this.timestamp = Number.isFinite(raw.timestamp) ? raw.timestamp : Date.now();

    Object.freeze(this.frameChain);
    Object.freeze(this.labelCandidates);
    Object.freeze(this);
  }

  get isInsideFrame() {
    return this.frameChain.length > 0;
  }

  /**
   * Nome didatico usado nas frases Gherkin e nas chaves do Page Object.
   *
   * Evita identificadores tecnicos ("idSIButton9") e tambem rotulos que carregam
   * o texto digitado ("Insira a senha para user@example.test"), que gerariam um
   * parametro invalido e diferente a cada execucao.
   */
  get friendlyName() {
    if (this.resolvedName) return this.resolvedName;
    const candidates = this.labelCandidates.length ? this.labelCandidates : [this.label];
    return LabelHumanizer.best([...candidates, this.role, this.tagName], this.tagName || this.type, {
      avoid: this.value,
      inputType: this.inputType,
      role: this.role,
    });
  }

  toJSON() {
    return {
      ...this,
      frameChain: [...this.frameChain],
      labelCandidates: [...this.labelCandidates],
    };
  }

  /** @param {object} raw */
  static from(raw) {
    return raw instanceof RecordedAction ? raw : new RecordedAction(raw);
  }
}

/** Normaliza textos capturados da pagina (quebras, espacos duplos e tamanho). */
function sanitizeLabel(label) {
  if (!label) return '';
  return String(label).replace(/\s+/g, ' ').trim().slice(0, 120);
}

module.exports = { RecordedAction, nextActionId, sanitizeLabel };
