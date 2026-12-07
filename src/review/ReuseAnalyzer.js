'use strict';

const fs = require('fs');
const path = require('path');
const { PageObjectGenerator } = require('../generator/PageObjectGenerator');
const { RecordedAction } = require('../core/RecordedAction');
const { escapeRegExp } = require('../core/naming');
const { validatePathContainment } = require('../utils/path-validator');

/** Arquivos de infraestrutura gerados que nao sao Page Objects de fluxo. */
const INFRA_FILES = new Set(['GeneratedPage.js', 'SelectorCatalog.js', 'UrlCatalog.js']);

const STRING_LITERAL = /(['"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
const FRAGILE_SELECTOR = /:nth-of-type\(|:nth-child\(|^(?:div|span)(?:\s*>\s*(?:div|span))*$|(?:\s*>\s*[^>]+){4,}/;
const GENERIC_LABELS = new Set(['div', 'span', 'button', 'a', 'input', 'li', 'svg', 'i', 'img', 'p']);

function unescapeJs(value) {
  return String(value).replace(/\\(.)/g, '$1');
}

/**
 * Normaliza seletores equivalentes para permitir comparacao entre estilos diferentes:
 *   //*[@id="x"]  |  xpath=//*[@id="x"]  |  #x  |  [id="x"]  ->  #x
 */
function normalizeSelector(selector) {
  let value = String(selector || '').trim();
  if (!value) return '';
  value = value.replace(/^xpath=/i, '').replace(/^css=/i, '');
  const xpathId = value.match(/^\/\/\*\[@id=["']([^"']+)["']\]$/);
  if (xpathId) return `#${xpathId[1]}`;
  const attrId = value.match(/^\[id=["']([^"']+)["']\]$/);
  if (attrId) return `#${attrId[1]}`;
  return value.replace(/\s*>\s*/g, ' > ').replace(/\s+/g, ' ');
}

/** Le o mapa `static selectors = {...}` de um Page Object gerado. */
const parseGeneratedSelectors = (content) => PageObjectGenerator.parseSelectors(content);

function listJsFiles(dir, { recursive = true, exclude = [] } = {}) {
  const result = [];
  if (!dir || !fs.existsSync(dir)) return result;
  const excluded = exclude.map((item) => path.resolve(item).toLowerCase());
  const walk = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (excluded.includes(path.resolve(full).toLowerCase())) continue;
      if (entry.isDirectory()) {
        if (recursive && entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        result.push(full);
      }
    }
  };
  walk(dir);
  return result;
}

const framesKey = (frames) => (frames || []).join('|');

/**
 * Analise deterministica de reaproveitamento do Page Object recem-gerado.
 * Compara seus seletores com:
 *  - os demais Page Objects gerados (mesma pasta), que compartilham o SelectorCatalog;
 *  - os Page Objects escritos a mao no projeto (strings de seletor encontradas no codigo).
 *
 * O resultado alimenta o prompt do Copilot e tambem e util sozinho (relatorio).
 */
class ReuseAnalyzer {
  /**
   * @param {object} deps
   * @param {string} deps.projectRoot
   * @param {string} deps.pagesDir pasta dos Page Objects gerados
   * @param {string[]} [deps.scanPageDirs] pastas (relativas ao projeto) com Page Objects manuais
   * @param {import('../core/ports').Logger} [deps.logger]
   */
  constructor({ projectRoot, pagesDir, scanPageDirs = [], logger } = {}) {
    this.projectRoot = projectRoot || '';
    this.pagesDir = pagesDir;
    this.scanPageDirs = scanPageDirs;
    this.logger = logger;
  }

  /** Page Objects gerados (exceto infraestrutura e, opcionalmente, o arquivo informado). */
  loadGeneratedPages(excludeFile = '') {
    const excluded = excludeFile ? path.resolve(excludeFile).toLowerCase() : '';
    return listJsFiles(this.pagesDir, { recursive: false })
      .sort()
      .filter((file) => !INFRA_FILES.has(path.basename(file)))
      .filter((file) => path.resolve(file).toLowerCase() !== excluded)
      .map((file) => ({ file, selectors: this.#safeParse(path.basename(file)) }))
      .filter((page) => page.selectors.length);
  }

  resolveActions(actions, featureName) {
    const labels = new Map();
    const reserved = new Set();
    for (const file of listJsFiles(this.pagesDir, { recursive: false }).sort()) {
      if (INFRA_FILES.has(path.basename(file))) continue;
      const content = fs.readFileSync(file, 'utf8');
      const classes = [...content.matchAll(/^class\s+([A-Za-z_$][\w$]*)\b/gm)];
      if (classes.length !== 1) continue;
      const className = classes[0][1];
      if (!new RegExp(`module\\.exports\\s*=\\s*(?:${escapeRegExp(className)}\\b|\\{[^}]*\\b${escapeRegExp(className)}\\b)`).test(content)) continue;
      const entries = new Map(parseGeneratedSelectors(content).map((entry) => [entry.label, entry]));
      for (const match of content.matchAll(/^\s*(?:'((?:\\.|[^'\\])*)'|([A-Za-z_$][\w$]*))\s*:/gm)) {
        const label = unescapeJs(match[1] || match[2]);
        if (!reserved.has(label)) {
          labels.set(label, { label, selector: null, ...entries.get(label), existing: true });
          reserved.add(label);
        }
      }
    }
    const signature = (entry) => {
      const selector = String(entry.selector || '').trim();
      const normalized = normalizeSelector(selector);
      return JSON.stringify([/^#[A-Za-z_][\w-]*$/.test(normalized) ? normalized : selector, entry.frames || []]);
    };
    const generator = new PageObjectGenerator();
    const added = [];
    const reused = new Set();
    const resolved = actions.map((raw) => {
      const action = RecordedAction.from(raw);
      if (!generator.buildSelectorMap([action]).size) return action;
      const entry = { selector: action.selector, frames: [...action.frameChain] };
      const originalLabel = action.friendlyName;
      const sameLabel = labels.get(originalLabel);
      const equivalent = sameLabel && signature(sameLabel) === signature(entry)
        ? sameLabel
        : [...labels.values()].find((candidate) => signature(candidate) === signature(entry));
      let label = equivalent?.label || originalLabel;
      if (!equivalent) {
        const base = `${originalLabel} (${featureName})`;
        for (let suffix = 1; reserved.has(label); suffix += 1) {
          label = suffix === 1 ? base : `${base} (${suffix})`;
        }
        labels.set(label, { ...entry, label, existing: false });
        reserved.add(label);
      } else if (equivalent.existing) {
        reused.add(label);
      }
      const renamed = new RecordedAction({ ...action.toJSON(), resolvedName: label });
      if (!equivalent) added.push(renamed);
      return renamed;
    });
    return { actions: resolved, added, reused: [...reused] };
  }

  /** Page Objects manuais: indice seletor normalizado -> arquivos onde aparece. */
  loadHandwrittenIndex(excludeFiles = []) {
    const index = new Map();
    const files = [];
    const excluded = new Set(excludeFiles.filter(Boolean).map((file) => path.resolve(file).toLowerCase()));
    const seen = new Set();
    for (const relative of this.scanPageDirs) {
      let dir = path.resolve(this.projectRoot, relative);
      try {
        dir = validatePathContainment(this.projectRoot, dir);
      } catch (error) {
        this.logger?.warn?.(`Path validation failed for scanPageDirs entry: ${error.message}`);
        continue;
      }
      for (const file of listJsFiles(dir)) {
        const key = path.resolve(file).toLowerCase();
        if (excluded.has(key) || seen.has(key) || INFRA_FILES.has(path.basename(file))) continue;
        seen.add(key);
        let content = '';
        try {
          const safeFile = validatePathContainment(this.projectRoot, file);
          content = fs.readFileSync(safeFile, 'utf8');
        } catch (error) {
          this.logger?.warn?.(`Nao foi possivel ler ${file}: ${error.message}`);
          continue;
        }
        if (parseGeneratedSelectors(content).length) continue;
        files.push(file);
        for (const match of content.matchAll(STRING_LITERAL)) {
          const normalized = normalizeSelector(unescapeJs(match[2]));
          if (normalized.length < 2 || !/[#.[/=]/.test(normalized)) continue;
          if (!index.has(normalized)) index.set(normalized, new Set());
          index.get(normalized).add(file);
        }
      }
    }
    return { index, files };
  }

  /**
   * @param {object} params
   * @param {string} params.pageFile caminho do Page Object recem-gerado
   * @param {string[]} [params.labels] labels do fluxo; ausente preserva a analise completa
   */
  analyze({ pageFile, labels }) {
    const listedPage = listJsFiles(this.pagesDir, { recursive: false })
      .find((file) => file === pageFile);
    const selectors = listedPage ? this.#safeParse(path.basename(listedPage)) : [];
    const selected = labels === undefined ? null : new Set(labels);
    const generatedPages = this.loadGeneratedPages(pageFile);
    const { index: handwritten, files: handwrittenPages } = this.loadHandwrittenIndex([pageFile]);

    const byLabel = new Map();
    const bySelector = new Map();
    for (const page of generatedPages) {
      for (const entry of page.selectors) {
        const key = normalizeSelector(entry.selector);
        if (!byLabel.has(entry.label)) byLabel.set(entry.label, { ...entry, file: page.file });
        if (!bySelector.has(key)) bySelector.set(key, []);
        bySelector.get(key).push({ ...entry, file: page.file });
      }
    }

    const sameSelectorInPage = new Map();
    for (const entry of selectors) {
      const key = `${normalizeSelector(entry.selector)}@${framesKey(entry.frames)}`;
      if (!sameSelectorInPage.has(key)) sameSelectorInPage.set(key, []);
      sameSelectorInPage.get(key).push(entry.label);
    }

    const items = selectors.filter((entry) => !selected || selected.has(entry.label)).map((entry) => {
      const key = normalizeSelector(entry.selector);
      const frames = framesKey(entry.frames);
      const labelOwner = byLabel.get(entry.label);
      const selectorOwners = (bySelector.get(key) || []).filter((item) => framesKey(item.frames) === frames);
      const findings = [];

      if (labelOwner) {
        const sameTarget = normalizeSelector(labelOwner.selector) === key && framesKey(labelOwner.frames) === frames;
        findings.push(
          sameTarget
            ? { kind: 'duplicate', detail: `Mesmo label e seletor ja existem em ${path.basename(labelOwner.file)}.`, file: labelOwner.file }
            : {
                kind: 'conflict',
                detail: `Label ja usado em ${path.basename(labelOwner.file)} com outro seletor ('${labelOwner.selector}'). O SelectorCatalog resolve pelo primeiro encontrado: risco de agir no elemento errado.`,
                file: labelOwner.file,
              }
        );
      }
      const seenAliases = new Set();
      for (const owner of selectorOwners) {
        if (owner.label === entry.label || seenAliases.has(owner.label)) continue;
        seenAliases.add(owner.label);
        findings.push({
          kind: 'alias',
          detail: `Mesmo seletor ja mapeado como '${owner.label}' em ${path.basename(owner.file)}.`,
          file: owner.file,
          existingLabel: owner.label,
        });
      }
      for (const file of handwritten.get(key) || []) {
        findings.push({
          kind: 'handwritten',
          detail: `Seletor ja usado no Page Object manual ${path.relative(this.projectRoot, file).replace(/\\/g, '/')}.`,
          file,
        });
      }
      const siblings = (sameSelectorInPage.get(`${key}@${frames}`) || []).filter((label) => label !== entry.label);
      if (siblings.length) {
        findings.push({
          kind: 'same-page-alias',
          detail: `Mesmo seletor tambem mapeado neste Page como: ${siblings.map((label) => `'${label}'`).join(', ')}.`,
        });
      }
      if (FRAGILE_SELECTOR.test(entry.selector)) {
        findings.push({ kind: 'fragile', detail: 'Seletor posicional/fragil (nth-of-type, cadeia longa de div/span). Prefira id, name, data-*, role ou texto.' });
      }
      if (GENERIC_LABELS.has(entry.label.toLowerCase())) {
        findings.push({ kind: 'generic-label', detail: `Label generico '${entry.label}': a feature fica ilegivel e colide com outros fluxos.` });
      }

      return { ...entry, findings, status: findings.length ? 'review' : 'new' };
    });

    const count = (...kinds) => items.filter((item) => item.findings.some((f) => kinds.includes(f.kind))).length;
    const summary = {
      total: items.length,
      new: items.filter((item) => item.status === 'new').length,
      duplicate: count('duplicate'),
      alias: count('alias'),
      conflict: count('conflict'),
      handwritten: count('handwritten'),
      fragile: count('fragile'),
      genericLabel: count('generic-label'),
      reusable: count('duplicate', 'alias', 'handwritten'),
    };

    return {
      pageFile,
      className: path.basename(pageFile, '.js'),
      items,
      summary,
      generatedPages: generatedPages.map((page) => page.file),
      handwrittenPages,
    };
  }

  #safeParse(fileName) {
    try {
      if (
        typeof fileName !== 'string'
        || !fileName.endsWith('.js')
        || fileName.includes('/')
        || fileName.includes('\\')
        || fileName.includes('\0')
      ) {
        throw new Error('Nome de Page invalido.');
      }
      const listedPage = listJsFiles(this.pagesDir, { recursive: false })
        .find((file) => path.basename(file) === fileName);
      if (!listedPage) throw new Error('Page nao encontrado na pasta permitida.');
      return parseGeneratedSelectors(fs.readFileSync(listedPage, 'utf8'));
    } catch (error) {
      this.logger?.warn?.(`Nao foi possivel ler ${fileName}: ${error.message}`);
      return [];
    }
  }
}

module.exports = { ReuseAnalyzer, normalizeSelector, parseGeneratedSelectors, INFRA_FILES };
