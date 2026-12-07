'use strict';

/**
 * Contratos (ports) da aplicacao — Dependency Inversion Principle.
 * Implementacoes concretas vivem em src/infra e src/recorder.
 * Em JS usamos classes abstratas simples para documentar e falhar cedo.
 */

class ActionStore {
  /** @param {import('./RecordedAction').RecordedAction} _action */
  async append(_action) {
    throw new Error('ActionStore.append nao implementado.');
  }

  /** @returns {Promise<import('./RecordedAction').RecordedAction[]>} */
  async list() {
    throw new Error('ActionStore.list nao implementado.');
  }

  async clear() {
    throw new Error('ActionStore.clear nao implementado.');
  }

  /** @param {string} _actionId */
  async remove(_actionId) {
    throw new Error('ActionStore.remove nao implementado.');
  }

  /** @param {string} _actionId @param {string} _value */
  async updateValue(_actionId, _value) {
    throw new Error('ActionStore.updateValue nao implementado.');
  }
}

class Logger {
  info(..._args) {}
  warn(..._args) {}
  error(..._args) {}
}

class ArtifactWriter {
  /**
   * @param {string} _absolutePath
   * @param {string} _content
   * @returns {Promise<string>} caminho escrito
   */
  async write(_absolutePath, _content) {
    throw new Error('ArtifactWriter.write nao implementado.');
  }

  /** @param {string} _absolutePath */
  async read(_absolutePath) {
    throw new Error('ArtifactWriter.read nao implementado.');
  }
}

class Recorder {
  /** @param {{url: string}} _options */
  async start(_options) {
    throw new Error('Recorder.start nao implementado.');
  }

  async stop() {
    throw new Error('Recorder.stop nao implementado.');
  }

  get isRunning() {
    return false;
  }
}

module.exports = { ActionStore, Logger, ArtifactWriter, Recorder };
