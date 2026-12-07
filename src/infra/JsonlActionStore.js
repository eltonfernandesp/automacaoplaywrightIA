'use strict';

const path = require('path');
const { ActionStore } = require('../core/ports');
const { RecordedAction } = require('../core/RecordedAction');
const { ActionType } = require('../core/ActionTypes');
const { FileArtifactWriter } = require('./FileArtifactWriter');

/**
 * Store em memoria com persistencia append-only em JSONL.
 * A leitura e sempre da memoria (rapida para a UI); o arquivo e a trilha de auditoria.
 */
class JsonlActionStore extends ActionStore {
  /**
   * @param {object} deps
   * @param {string} deps.sessionsDir diretorio absoluto das sessoes
   * @param {FileArtifactWriter} [deps.writer]
   * @param {import('../core/ports').Logger} [deps.logger]
   */
  constructor({ sessionsDir, writer = new FileArtifactWriter(), logger }) {
    super();
    if (!sessionsDir) throw new TypeError('JsonlActionStore requer sessionsDir.');
    this.sessionsDir = sessionsDir;
    this.writer = writer;
    this.logger = logger;
    this.actions = [];
    this.sessionFile = this.#buildSessionFile();
  }

  #buildSessionFile() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return path.join(this.sessionsDir, `session-${stamp}.jsonl`);
  }

  /** Inicia uma nova sessao (novo arquivo) descartando as acoes anteriores. */
  async startNewSession() {
    this.actions = [];
    this.sessionFile = this.#buildSessionFile();
    return this.sessionFile;
  }

  async append(action) {
    const recorded = RecordedAction.from(action);
    this.actions.push(recorded);
    try {
      await this.writer.appendLine(this.sessionFile, JSON.stringify(recorded.toJSON()));
    } catch (error) {
      this.logger?.warn('Falha ao persistir acao no arquivo de sessao:', error.message);
    }
    return recorded;
  }

  async list() {
    return [...this.actions];
  }

  async clear() {
    this.actions = [];
  }

  async remove(actionId) {
    const before = this.actions.length;
    this.actions = this.actions.filter((action) => action.id !== actionId);
    return before !== this.actions.length;
  }

  async updateValue(actionId, value) {
    if (typeof value !== 'string') throw new TypeError('O valor da acao deve ser texto.');
    const index = this.actions.findIndex((action) => action.id === actionId);
    if (index < 0) throw new Error('Acao nao encontrada.');
    const action = this.actions[index];
    if (![ActionType.FILL, ActionType.NAVIGATE].includes(action.type) || action.inputType === 'password') {
      throw new Error('O valor desta acao nao pode ser editado.');
    }

    this.actions[index] = RecordedAction.from({
      ...action.toJSON(),
      value,
      ...(action.type === ActionType.NAVIGATE ? {
        url: value,
        label: action.label === action.url || action.label === action.value ? value : action.label,
      } : {}),
    });
    return this.actions[index];
  }

  /** Reordena mantendo apenas ids validos (usado pelo drag-and-drop da UI). */
  async reorder(orderedIds) {
    const byId = new Map(this.actions.map((action) => [action.id, action]));
    const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
    const missing = this.actions.filter((action) => !orderedIds.includes(action.id));
    this.actions = [...reordered, ...missing];
  }
}

module.exports = { JsonlActionStore };
