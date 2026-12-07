'use strict';

const fs = require('fs');
const path = require('path');
const { ArtifactWriter } = require('../core/ports');

/** Escrita/leitura de artefatos em disco, criando diretorios sob demanda. */
class FileArtifactWriter extends ArtifactWriter {
  /** @param {string} absolutePath @param {string} content */
  async write(absolutePath, content) {
    await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.promises.writeFile(absolutePath, content, 'utf8');
    return absolutePath;
  }

  /** @param {string} absolutePath @returns {Promise<string|null>} */
  async read(absolutePath) {
    try {
      return await fs.promises.readFile(absolutePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  /** @param {string} absolutePath */
  async exists(absolutePath) {
    try {
      await fs.promises.access(absolutePath);
      return true;
    } catch {
      return false;
    }
  }

  /** Acrescenta uma linha a um arquivo (usado pelo log .jsonl da sessao). */
  async appendLine(absolutePath, line) {
    await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.promises.appendFile(absolutePath, `${line}\n`, 'utf8');
  }
}

module.exports = { FileArtifactWriter };
