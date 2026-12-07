'use strict';

const fs = require('fs');
const path = require('path');
const { expressionToRegExp } = require('./StepExpression');

const STEP_CALL = /\b(Given|When|Then|And|But)\s*\(\s*(?:(['"`])((?:\\.|(?!\2)[\s\S])*?)\2|\/((?:\\.|[^/\\])+)\/([gimsuy]*))/g;

/**
 * Indexa os step definitions ja existentes no projeto do QA.
 * E a peca que garante o DRY: nada e gerado se ja existir cobertura.
 */
class StepRepository {
  /**
   * @param {object} deps
   * @param {string} deps.projectRoot
   * @param {string[]} deps.scanDirs caminhos relativos ao projectRoot
   * @param {string[]} [deps.excludeFiles] arquivos ignorados (ex.: o proprio arquivo de steps genericos ao regenera-lo)
   * @param {import('../core/ports').Logger} [deps.logger]
   */
  constructor({ projectRoot, scanDirs = [], excludeFiles = [], logger }) {
    this.projectRoot = projectRoot;
    this.scanDirs = scanDirs;
    this.excludeFiles = new Set(excludeFiles.filter(Boolean).map((file) => path.resolve(file).toLowerCase()));
    this.logger = logger;
    this.entries = [];
    this.loaded = false;
  }

  /** Varre os diretorios configurados e monta o indice de expressoes. */
  load() {
    this.entries = [];
    for (const relativeDir of this.scanDirs) {
      const absoluteDir = path.resolve(this.projectRoot, relativeDir);
      for (const file of this.#listJsFiles(absoluteDir)) {
        this.#indexFile(file);
      }
    }
    this.loaded = true;
    this.logger?.info(`StepRepository: ${this.entries.length} step(s) existente(s) indexado(s).`);
    return this.entries;
  }

  #listJsFiles(dir) {
    let dirents = [];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const files = [];
    for (const dirent of dirents) {
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (dirent.name === 'node_modules') continue;
        files.push(...this.#listJsFiles(full));
      } else if (dirent.name.endsWith('.js') && !this.excludeFiles.has(path.resolve(full).toLowerCase())) {
        files.push(full);
      }
    }
    return files;
  }

  #indexFile(file) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    for (const definition of StepRepository.definitions(content)) {
      this.entries.push({
        ...definition,
        file,
        matcher: this.#buildMatcher(definition.expression, definition.isRegex, definition.flags),
      });
    }
  }

  static definitions(content) {
    const definitions = [];
    for (const match of String(content || '').matchAll(new RegExp(STEP_CALL))) {
      const [, keyword, , literal, regexSource, flags] = match;
      const expression = literal !== undefined ? literal : regexSource;
      if (!expression) continue;
      definitions.push({
        keyword,
        expression,
        isRegex: literal === undefined,
        flags: flags || '',
      });
    }
    return definitions;
  }

  static preservationErrors(before, after, file) {
    const key = ({ expression, isRegex, flags = '' }) => JSON.stringify([expression, isRegex, flags]);
    const current = new Set(this.definitions(after).map(key));
    return this.definitions(before).filter((definition) => !current.has(key(definition)))
      .map(({ expression }) => `Step existente removido ou alterado em ${file}: ${expression}.`);
  }

  #buildMatcher(expression, isRegex, flags) {
    try {
      return isRegex ? new RegExp(expression, flags.replace(/[gy]/g, '')) : expressionToRegExp(expression);
    } catch {
      return { test: () => false };
    }
  }

  /**
   * @param {string} stepText texto completo do step (sem a palavra-chave)
   * @returns {{file: string, expression: string}|null}
   */
  findMatch(stepText) {
    if (!this.loaded) this.load();
    const found = this.entries.find((entry) => entry.matcher.test(stepText));
    return found ? { file: found.file, expression: found.expression } : null;
  }

  /** @param {string} expression expressao Cucumber ja parametrizada */
  hasExpression(expression) {
    if (!this.loaded) this.load();
    return this.entries.some((entry) => entry.expression === expression);
  }
}

module.exports = { StepRepository };
