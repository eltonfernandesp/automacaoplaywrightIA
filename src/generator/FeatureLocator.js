'use strict';

const fs = require('fs');
const path = require('path');
const { deburr, toKebabCase } = require('../core/naming');

const FEATURE_HEADER = /^\s*(?:Feature|Business Need|Ability|Funcionalidade|Caracter[ií]stica|Habilidade)\s*:\s*(.*?)\s*$/m;
const LANGUAGE_HEADER = /^\s*#\s*language\s*:\s*([\w-]+)/m;
const SCENARIO_HEADER =
  /^\s*(?:Scenario Outline|Scenario Template|Scenario|Example|Esquema do Cen[aá]rio|Delinea[cç][aã]o do Cen[aá]rio|Cen[aá]rio|Exemplo)\s*:\s*(.*?)\s*$/gm;
const NUMBER_PREFIX = /^(\d+)[_-]/;
const STEP_FILE_SUFFIX = /[._-]?steps$/i;

/** "DEMO - Prices" -> "demo prices" (comparacao tolerante a acentos, caixa e pontuacao). */
const normalizeName = (value) =>
  deburr(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "05_Prices" -> "Prices" */
const stripNumberPrefix = (stem) => String(stem).replace(NUMBER_PREFIX, '');

function listFiles(dir, predicate, { recursive = true } = {}) {
  const result = [];
  const visit = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (recursive && entry.name !== 'node_modules' && !entry.name.startsWith('.')) visit(full);
      } else if (entry.isFile() && predicate(entry.name)) {
        result.push(full);
      }
    }
  };
  visit(dir);
  return result.sort((a, b) => a.localeCompare(b));
}

const readSafe = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Localiza no projeto de destino a feature informada na UI e os arquivos que a acompanham
 * (Page Object e step definitions com o mesmo nome), para que um novo cenario seja
 * adicionado ao codigo existente em vez de gerar arquivos paralelos.
 */
class FeatureLocator {
  /**
   * @param {object} deps
   * @param {string} deps.projectRoot
   * @param {string[]} deps.featureDirs pastas (relativas ao projeto) com arquivos .feature
   * @param {string[]} [deps.stepDirs] pastas (relativas ao projeto) com step definitions
   * @param {import('../core/ports').Logger} [deps.logger]
   */
  constructor({ projectRoot, featureDirs = [], stepDirs = [], logger }) {
    this.projectRoot = projectRoot;
    this.featureDirs = featureDirs.map((dir) => path.resolve(projectRoot, dir));
    this.stepDirs = stepDirs.map((dir) => path.resolve(projectRoot, dir));
    this.logger = logger;
  }

  /** @returns {Array<{file: string, name: string, language: string, stem: string, content: string}>} */
  list() {
    const seen = new Set();
    const features = [];
    for (const dir of this.featureDirs) {
      for (const file of listFiles(dir, (name) => name.endsWith('.feature'))) {
        const key = path.resolve(file).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const content = readSafe(file);
        if (content === null) continue;
        features.push({
          file,
          name: content.match(FEATURE_HEADER)?.[1] || '',
          language: content.match(LANGUAGE_HEADER)?.[1]?.toLowerCase() || 'en',
          stem: path.basename(file, '.feature'),
          content,
        });
      }
    }
    return features;
  }

  /**
   * Procura a feature pelo nome do cabecalho ("Feature: ...") e, em seguida, pelo nome do arquivo
   * (com ou sem o prefixo numerico, ex.: "Prices" -> 05_Prices.feature).
   * @param {string} featureName
   */
  find(featureName) {
    const wanted = normalizeName(featureName);
    if (!wanted) return null;
    const features = this.list();
    const byHeader = features.filter((feature) => normalizeName(feature.name) === wanted);
    const byFile = features.filter(
      (feature) => normalizeName(feature.stem) === wanted || normalizeName(stripNumberPrefix(feature.stem)) === wanted
    );
    const matches = byHeader.length ? byHeader : byFile;
    if (matches.length > 1) {
      this.logger?.warn?.(`Mais de uma feature corresponde a "${featureName}": ${matches.map((item) => item.file).join(', ')}. Usando a primeira.`);
    }
    return matches[0] ? { ...matches[0], baseName: FeatureLocator.baseName(matches[0].file) } : null;
  }

  /** Nome-base compartilhado por feature, Page e steps: "05_Prices.feature" -> "Prices". */
  static baseName(featureFile) {
    return stripNumberPrefix(path.basename(featureFile, '.feature')) || path.basename(featureFile, '.feature');
  }

  /** Nomes dos cenarios ja declarados na feature (normalizados). */
  static scenarioNames(content) {
    return [...String(content || '').matchAll(SCENARIO_HEADER)].map((match) => normalizeName(match[1]));
  }

  /**
   * Nome do arquivo de uma feature nova seguindo a convencao da pasta:
   * prefixo numerico sequencial ("15_Cadastro_Fornecedor") quando a pasta o utiliza.
   */
  newFeatureFile(featureDir, featureName) {
    const words = deburr(featureName).split(/[^A-Za-z0-9]+/).filter(Boolean);
    const existing = listFiles(featureDir, (name) => name.endsWith('.feature'), { recursive: false });
    const numbers = existing.map((file) => path.basename(file).match(NUMBER_PREFIX)?.[1]).filter(Boolean);
    const numbered = numbers.length && numbers.length >= existing.length / 2;
    let stem = numbered ? words.join('_') : toKebabCase(featureName);
    if (!stem) stem = 'feature';
    if (numbered) {
      const width = Math.max(2, ...numbers.map((value) => value.length));
      const next = Math.max(...numbers.map(Number)) + 1;
      stem = `${String(next).padStart(width, '0')}_${stem}`;
    }
    let candidate = path.join(featureDir, `${stem}.feature`);
    for (let index = 2; fs.existsSync(candidate); index += 1) candidate = path.join(featureDir, `${stem}_${index}.feature`);
    return candidate;
  }

  /**
   * Arquivo de steps da feature: reaproveita um existente com o mesmo nome-base
   * ("nml_management_steps.js", "prices/prices.steps.js"); senao sugere um novo seguindo a convencao.
   * @param {string} baseName
   * @param {string} defaultDir pasta raiz dos step definitions
   * @returns {{file: string, exists: boolean}}
   */
  stepsFileFor(baseName, defaultDir) {
    const wanted = toKebabCase(baseName);
    for (const dir of this.stepDirs) {
      const match = listFiles(dir, (name) => name.endsWith('.js')).find((file) => {
        if (/[\\/](generated|node_modules)[\\/]/i.test(file)) return false;
        return toKebabCase(path.basename(file, '.js').replace(STEP_FILE_SUFFIX, '')) === wanted;
      });
      if (match) return { file: match, exists: true };
    }
    const folder = fs.existsSync(path.join(defaultDir, wanted)) && fs.statSync(path.join(defaultDir, wanted)).isDirectory();
    const file = folder
      ? path.join(defaultDir, wanted, `${wanted}.steps.js`)
      : path.join(defaultDir, `${wanted.replace(/-/g, '_')}_steps.js`);
    return { file, exists: false };
  }

  specFileFor(baseName, specDir, legacyFileName) {
    const wanted = normalizeName(baseName);
    const specs = listFiles(specDir, (name) => /\.spec\.js$/i.test(name));
    const stem = (file) => normalizeName(stripNumberPrefix(path.basename(file).replace(/\.spec\.js$/i, '')));
    const featureMatches = specs.filter((file) => stem(file) === wanted);
    const legacyMatches = specs.filter((file) =>
      normalizeName(path.basename(file)) === normalizeName(legacyFileName));
    const contextMatches = specs.filter((file) => wanted && stem(file).startsWith(`${wanted} `));
    const matches = featureMatches.length ? featureMatches : legacyMatches.length ? legacyMatches : contextMatches;
    if (matches.length > 1) {
      throw new Error(`Mais de um spec corresponde a "${baseName}": ${matches.join(', ')}. Consolide os specs antes de gerar.`);
    }
    return matches[0] || path.join(specDir, wanted ? `${toKebabCase(baseName)}.spec.js` : legacyFileName);
  }
}

module.exports = { FeatureLocator, normalizeName };
