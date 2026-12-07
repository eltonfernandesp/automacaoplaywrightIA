'use strict';

const fs = require('fs');
const path = require('path');
const { PageObjectGenerator } = require('./PageObjectGenerator');
const { StepRepository } = require('./StepRepository');
const { hasGeneratedMarker } = require('../core/generatedMarker');

const INFRA_FILES = new Set(['GeneratedPage.js', 'SelectorCatalog.js', 'UrlCatalog.js']);
const LEGACY_PAGES_DIR = 'tests/pages/generated';
const LEGACY_STEPS_DIR = 'tests/step_definitions/generated';
const GENERATED_PAGE_REQUIRE = /require\((['"])\.\/GeneratedPage\1\)/;

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function readSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function listJs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

function removeDirIfEmpty(dir) {
  try {
    if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  } catch {
    // pasta em uso: permanece
  }
}

/**
 * Move artefatos do layout antigo (pastas "generated") para junto do codigo existente.
 * So manipula arquivos com a marca do Skill Recorder cucumber; arquivos manuais nunca sao tocados.
 * Infraestrutura e steps genericos sao removidos porque sao regenerados no novo local.
 */
class LegacyLayoutMigrator {
  /**
   * @param {object} deps
   * @param {string} deps.projectRoot
   * @param {string} deps.pagesDir
   * @param {string} deps.supportDir
   * @param {string} deps.stepsDir
   * @param {import('../core/ports').Logger} [deps.logger]
   */
  constructor({ projectRoot, pagesDir, supportDir, stepsDir, logger }) {
    this.projectRoot = projectRoot;
    this.pagesDir = pagesDir;
    this.supportDir = supportDir;
    this.stepsDir = stepsDir;
    this.logger = logger;
  }

  migrate() {
    const result = { moved: [], removed: [], kept: [] };
    this.pagesDir = this.#projectPath(this.pagesDir);
    this.supportDir = this.#projectPath(this.supportDir);
    this.stepsDir = this.#projectPath(this.stepsDir);
    const legacyPages = this.#projectPath(path.resolve(this.projectRoot, LEGACY_PAGES_DIR));
    const legacySteps = this.#projectPath(path.resolve(this.projectRoot, LEGACY_STEPS_DIR));

    if (!samePath(legacySteps, this.stepsDir)) {
      const activeSteps = listJs(legacySteps).filter((file) => StepRepository.definitions(readSafe(file)).length);
      if (activeSteps.length) {
        throw new Error(`Migracao bloqueada: steps legados devem ser integrados sem perder contratos: ${activeSteps.join(', ')}.`);
      }
    }

    if (!samePath(legacyPages, this.pagesDir) && !samePath(legacyPages, this.supportDir)) {
      this.#migratePages(legacyPages, result);
      removeDirIfEmpty(legacyPages);
    }
    if (!samePath(legacySteps, this.stepsDir)) {
      this.#migrateSteps(legacySteps, result);
      removeDirIfEmpty(legacySteps);
    }

    if (result.moved.length || result.removed.length) {
      this.logger?.info?.(
        `Layout antigo migrado: ${result.moved.length} Page(s) movido(s), ${result.removed.length} arquivo(s) regenerado(s) no novo local.`
      );
    }
    for (const file of result.kept) this.logger?.warn?.(`Arquivo mantido no layout antigo (revise manualmente): ${file}`);
    return result;
  }

  #migratePages(legacyDir, result) {
    const files = listJs(legacyDir);
    const infra = [];
    const generatedPageImport = PageObjectGenerator.relativeImport(this.pagesDir, path.join(this.supportDir, 'GeneratedPage.js'));
    let dependsOnLegacyInfra = false;

    for (const file of files) {
      const content = readSafe(file);
      const name = path.basename(file);
      if (content !== null && hasGeneratedMarker(content) && INFRA_FILES.has(name)) {
        infra.push(file);
        continue;
      }
      if (content === null || !hasGeneratedMarker(content)) {
        result.kept.push(file);
        if (content && GENERATED_PAGE_REQUIRE.test(content)) dependsOnLegacyInfra = true;
        continue;
      }
      const target = this.#uniqueTarget(name);
      fs.mkdirSync(this.pagesDir, { recursive: true });
      this.#projectPath(target);
      fs.writeFileSync(target, content.replace(GENERATED_PAGE_REQUIRE, () => `require('${generatedPageImport}')`), { encoding: 'utf8', flag: 'wx' });
      fs.rmSync(file, { force: true });
      result.moved.push({ from: file, to: target });
    }

    for (const file of infra) {
      if (dependsOnLegacyInfra) {
        result.kept.push(file);
        continue;
      }
      fs.rmSync(file, { force: true });
      result.removed.push(file);
    }
  }

  #uniqueTarget(fileName) {
    if (typeof fileName !== 'string' || !fileName.endsWith('.js') || /[\\/\0:]/.test(fileName)) {
      throw new Error(`Nome de arquivo invalido para migracao: ${fileName}`);
    }
    const base = path.basename(fileName, '.js');
    const stem = base.endsWith('Page') ? base.slice(0, -4) : base;
    const tail = base.endsWith('Page') ? 'Page' : '';
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const name = attempt === 0 ? base : `${stem}Recorded${attempt > 1 ? attempt : ''}${tail}`;
      const target = this.#projectPath(path.resolve(this.pagesDir, `${name}.js`));
      if (path.dirname(target) !== path.resolve(this.pagesDir)) {
        throw new Error(`Destino de migracao fora do diretorio de Pages: ${target}`);
      }
      if (!fs.existsSync(target)) return target;
    }
    throw new Error(`Nao foi possivel definir um nome livre para ${fileName} em ${this.pagesDir}.`);
  }

  #projectPath(target) {
    const root = path.resolve(this.projectRoot);
    const absolute = path.resolve(target);
    const isContained = (parent, child) => {
      const relative = path.relative(parent, child);
      return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    };
    if (!isContained(root, absolute)) {
      throw new Error(`Caminho de migracao fora da raiz do projeto: ${absolute}`);
    }

    const realRoot = fs.realpathSync(root);
    let current = root;
    // Verifica tambem ancestrais existentes de destinos ainda nao criados.
    for (const segment of path.relative(root, absolute).split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      try {
        fs.lstatSync(current);
      } catch (error) {
        if (error.code === 'ENOENT') break;
        throw error;
      }
      if (!isContained(realRoot, fs.realpathSync(current))) {
        throw new Error(`Link de migracao fora da raiz do projeto: ${current}`);
      }
    }
    return absolute;
  }

  #migrateSteps(legacyDir, result) {
    for (const file of listJs(legacyDir)) {
      const content = readSafe(file);
      if (content !== null && hasGeneratedMarker(content)) {
        fs.rmSync(file, { force: true });
        result.removed.push(file);
      } else {
        result.kept.push(file);
      }
    }
  }
}

module.exports = { LegacyLayoutMigrator, LEGACY_PAGES_DIR, LEGACY_STEPS_DIR };
