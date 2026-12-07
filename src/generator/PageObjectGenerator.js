'use strict';

const path = require('path');
const { toPascalCase, escapeSingleQuotes, escapeRegExp } = require('../core/naming');
const { ActionType } = require('../core/ActionTypes');
const { RESOLVE_FILL_VALUE_SOURCE } = require('../core/SecretReference');

const WITH_ROUTE_HELPER =
  "const withRoute = (base, route) => `${String(base).replace(/\\/+$/, '')}${route.startsWith('/') ? route : `/${route}`}`;";

const SELECTABLE_TYPES = [
  ActionType.CLICK,
  ActionType.FILL,
  ActionType.SELECT,
  ActionType.CHECK,
  ActionType.UNCHECK,
  ActionType.PRESS,
  ActionType.ASSERT_VISIBLE,
  ActionType.ASSERT_TEXT,
];

/**
 * Gera os Page Objects:
 * - GeneratedPage.js  -> comportamento generico (escrito uma unica vez)
 * - <Slug>Page.js     -> apenas o mapa de seletores do fluxo gravado
 * - SelectorCatalog.js-> indice compartilhado consumido pelos steps genericos
 *
 * Separar "comportamento" de "dados de seletor" evita duplicacao de logica (DRY)
 * e mantem cada arquivo com uma unica razao para mudar (SRP).
 */
class PageObjectGenerator {
  /**
   * @param {object} [deps]
   * @param {string} [deps.basePageImport] caminho de import do BasePage do projeto (ou vazio)
   */
  constructor({ basePageImport = '', configImport = '' } = {}) {
    this.basePageImport = basePageImport;
    this.configImport = configImport;
  }

  /** Nome da classe gerada a partir do nome do cenario. */
  className(name) {
    const pascal = toPascalCase(name) || 'Recorded';
    return pascal.endsWith('Page') ? pascal : `${pascal}Page`;
  }

  /**
   * Monta o dicionario label -> { selector, frames } resolvendo colisoes.
   * @param {import('../core/RecordedAction').RecordedAction[]} actions
   */
  buildSelectorMap(actions) {
    const map = new Map();
    const usedLabels = new Map();

    for (const action of actions) {
      if (!SELECTABLE_TYPES.includes(action.type) || !action.selector) continue;
      const baseLabel = action.friendlyName || action.selector;
      const existing = map.get(baseLabel);
      if (existing && existing.selector === action.selector) continue;

      let label = baseLabel;
      if (existing) {
        const count = (usedLabels.get(baseLabel) || 1) + 1;
        usedLabels.set(baseLabel, count);
        label = `${baseLabel} (${count})`;
      } else {
        usedLabels.set(baseLabel, 1);
      }
      map.set(label, { selector: action.selector, frames: [...action.frameChain] });
    }
    return map;
  }

  /**
   * @param {object} params
   * @param {string} params.name nome do cenario/fluxo
   * @param {import('../core/RecordedAction').RecordedAction[]} params.actions
   * @param {string} [params.baseUrl]
   * @param {string} [params.generatedPageImport] import do GeneratedPage a partir da pasta de pages
   */
  generatePageClass({ name, actions, baseUrl = '', generatedPageImport = './GeneratedPage' }) {
    const className = this.className(name);
    return {
      className,
      fileName: `${className}.js`,
      content: this.renderPageClass({ className, selectors: this.buildSelectorMap(actions), baseUrl, generatedPageImport }),
    };
  }

  /**
   * Incorpora os seletores gravados em um Page gerado ja existente (mesmo nome de arquivo).
   * So atua se o arquivo continua exatamente no formato gerado; se foi editado (QA/Copilot),
   * retorna null para que o chamador escolha outro nome e nada seja sobrescrito.
   * @returns {string|null}
   */
  mergeIntoGenerated(existingContent, actions, generatedPageImport = './GeneratedPage') {
    const normalized = String(existingContent || '').replace(/\r\n/g, '\n');
    const className = normalized.match(/\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+GeneratedPage\b/)?.[1];
    const url = normalized.match(/static url = '((?:\\.|[^'\\])*)';/)?.[1];
    if (!className || url === undefined) return null;

    const unescape = (value) => value.replace(/\\(.)/g, '$1');
    const selectors = new Map(
      PageObjectGenerator.parseSelectors(normalized).map(({ label, selector, frames }) => [label, { selector, frames }])
    );
    const baseUrl = unescape(url);
    const canonical = this.renderPageClass({ className, selectors, baseUrl, generatedPageImport });
    if (canonical !== normalized) return null;

    for (const [label, entry] of this.buildSelectorMap(actions)) selectors.set(label, entry);
    return this.renderPageClass({ className, selectors, baseUrl, generatedPageImport });
  }

  /** @param {Map<string, {selector: string, frames: string[]}>} selectors */
  renderPageClass({ className, selectors, baseUrl = '', generatedPageImport = './GeneratedPage' }) {
    const entries = [...selectors.entries()].map(([label, entry]) => PageObjectGenerator.renderEntry(label, entry));

    return [
      "'use strict';",
      '',
      '// Arquivo gerado pelo Skill Recorder cucumber. Seguro para editar: os seletores sao dados, nao logica.',
      `const GeneratedPage = require('${generatedPageImport}');`,
      '',
      `class ${className} extends GeneratedPage {`,
      `  static url = '${escapeSingleQuotes(baseUrl)}';`,
      '',
      '  static selectors = {',
      ...entries,
      '  };',
      '}',
      '',
      `module.exports = ${className};`,
      '',
    ].join('\n');
  }

  /**
   * Le as entradas `'Label': { selector: '...', frames: [...] },` do bloco `static selectors`.
   * @returns {Array<{label: string, selector: string, frames: string[]}>}
   */
  static parseSelectors(content, property = 'selectors') {
    const entryPattern =
      /^\s*'((?:\\.|[^'\\])*)'\s*:\s*\{\s*selector:\s*(?:'((?:\\.|[^'\\])*)'|([A-Za-z_$][\w$]*))\s*,\s*frames:\s*\[([^\]]*)\]\s*\}/;
    const unescape = (value) => String(value).replace(/\\(.)/g, '$1');
    const text = String(content || '');
    const constants = new Map([...text.matchAll(/^const\s+([A-Za-z_$][\w$]*)\s*=\s*'((?:\\.|[^'\\])*)';/gm)]
      .map((match) => [match[1], unescape(match[2])]));
    const declaration = new RegExp(`static\\s+${escapeRegExp(property)}\\s*=\\s*\\{`);
    const selectors = [];
    let inside = false;
    for (const line of text.split(/\r?\n/)) {
      if (!inside) {
        inside = declaration.test(line);
        if (inside && /\{\s*\};?\s*$/.test(line)) break;
        continue;
      }
      if (/^\s*\};?\s*$/.test(line)) break;
      const spread = /^\s*\.\.\.this\.([A-Za-z_$][\w$]*)\s*,?\s*$/.exec(line);
      if (spread && property === 'selectors' && spread[1] !== property) {
        selectors.push(...PageObjectGenerator.parseSelectors(text, spread[1]));
      }
      const match = line.match(entryPattern);
      if (!match) continue;
      const selector = match[3] ? constants.get(match[3]) : unescape(match[2]);
      if (selector === undefined) continue;
      const frames = [...match[4].matchAll(/'((?:\\.|[^'\\])*)'/g)].map((item) => unescape(item[1]));
      selectors.push({ label: unescape(match[1]), selector, frames });
    }
    return [...new Map(selectors.map((entry) => [entry.label, entry])).values()];
  }

  /** Base compartilhada com todo o comportamento generico. */
  generateBasePage() {
    const usesProjectBase = Boolean(this.basePageImport);
    const timeout = (category, name, fallback) => this.configImport
      ? `config.getTimeout('${category}', '${name}')`
      : fallback;
    const options = (category, name) => this.configImport
      ? `{ timeout: ${timeout(category, name)} }`
      : '';
    const visibleOptions = this.configImport
      ? `{ state: 'visible', timeout: ${timeout('element', 'selector')} }`
      : "{ state: 'visible' }";
    const header = usesProjectBase
      ? [
          `const ProjectBasePage = require('${this.basePageImport}');`,
          '',
          '// Reaproveita o BasePage ja existente no projeto (DRY).',
          'class GeneratedPage extends ProjectBasePage {',
        ]
      : [
          '// Nenhum BasePage encontrado no projeto: usa uma base minima equivalente.',
          'class GeneratedPage {',
          '  constructor(page) {',
          '    this.page = page;',
          '  }',
        ];

    return {
      fileName: 'GeneratedPage.js',
      content: [
        "'use strict';",
        '',
        ...(this.configImport ? [`const config = require('${escapeSingleQuotes(this.configImport)}');`, ''] : []),
        RESOLVE_FILL_VALUE_SOURCE,
        '',
        '// Arquivo gerado pelo Skill Recorder cucumber (comportamento compartilhado).',
        ...header,
        '  /** @returns {Record<string, {selector: string, frames: string[]}>} */',
        '  static get selectorMap() {',
        '    return this.selectors || {};',
        '  }',
        '',
        '  entryFor(label) {',
        '    const entry = this.constructor.selectorMap[label];',
        '    if (!entry) throw new Error(`Seletor nao mapeado para "${label}" em ${this.constructor.name}.`);',
        '    return entry;',
        '  }',
        '',
        '  locatorFor(label) {',
        '    const entry = this.entryFor(label);',
        '    let scope = this.page;',
        '    for (const frame of entry.frames || []) scope = scope.frameLocator(frame);',
        '    return scope.locator(entry.selector).first();',
        '  }',
        '',
        '  async goto(url) {',
        `    await this.page.goto(url, { waitUntil: 'domcontentloaded'${this.configImport ? `, timeout: ${timeout('page', 'navigation')}` : ''} });`,
        '  }',
        '',
        '  async clickOn(label) {',
        '    const locator = this.locatorFor(label);',
        `    await locator.waitFor(${visibleOptions});`,
        `    await locator.click(${options('action', 'click')});`,
        '  }',
        '',
        '  async fillIn(label, value) {',
        '    const resolvedValue = resolveFillValue(value);',
        '    const locator = this.locatorFor(label);',
        `    await locator.waitFor(${visibleOptions});`,
        `    await locator.fill(resolvedValue${this.configImport ? `, ${options('action', 'fill')}` : ''});`,
        '  }',
        '',
        '  async selectOption(label, value) {',
        '    const locator = this.locatorFor(label);',
        `    await locator.waitFor(${visibleOptions});`,
        '    try {',
        `      await locator.selectOption({ label: String(value) }${this.configImport ? `, ${options('action', 'select')}` : ''});`,
        '    } catch (error) {',
        `      await locator.selectOption(String(value)${this.configImport ? `, ${options('action', 'select')}` : ''});`,
        '    }',
        '  }',
        '',
        '  async setChecked(label, checked) {',
        '    const locator = this.locatorFor(label);',
        `    await locator.waitFor(${visibleOptions});`,
        `    await locator.setChecked(Boolean(checked)${this.configImport ? `, ${options('action', 'click')}` : ''});`,
        '  }',
        '',
        '  async pressKey(label, key) {',
        '    const locator = this.locatorFor(label);',
        `    await locator.press(key${this.configImport ? `, ${options('action', 'wait')}` : ''});`,
        '  }',
        '',
        `  async expectVisible(label, timeout = ${timeout('element', 'selector', '15000')}) {`,
        "    await this.locatorFor(label).waitFor({ state: 'visible', timeout });",
        '  }',
        '',
        `  async expectText(text, timeout = ${timeout('element', 'selector', '15000')}) {`,
        '    const locator = this.page.getByText(text, { exact: false }).first();',
        "    await locator.waitFor({ state: 'visible', timeout });",
        '  }',
        '',
        `  async expectUrl(expected, timeout = ${timeout('page', 'navigation', '15000')}) {`,
        ...(this.configImport
          ? ["    await this.page.waitForURL((url) => url.href.includes(expected), { waitUntil: 'domcontentloaded', timeout });"]
          : [
              '    const deadline = Date.now() + timeout;',
              '    while (Date.now() < deadline) {',
              '      if (this.page.url().includes(expected)) return;',
              '      await this.page.waitForTimeout(250);',
              '    }',
              '    throw new Error(`URL atual "${this.page.url()}" nao corresponde a "${expected}".`);',
            ]),
        '  }',
        '}',
        '',
        'module.exports = GeneratedPage;',
        '',
      ].join('\n'),
    };
  }

  /**
   * Catalogo que unifica os seletores de todos os Page Objects com `static selectors`.
   * @param {object} [options]
   * @param {string} [options.pagesDirImport] pasta dos Page Objects relativa ao catalogo
   */
  generateSelectorCatalog({ pagesDirImport = '.' } = {}) {
    return {
      fileName: 'SelectorCatalog.js',
      content: [
        "'use strict';",
        '',
        '// Arquivo gerado pelo Skill Recorder cucumber.',
        '// Une os seletores de todos os Page Objects do projeto que declaram `static selectors`,',
        '// permitindo que os steps genericos funcionem em qualquer fluxo sem duplicacao de codigo.',
        "const fs = require('fs');",
        "const path = require('path');",
        '',
        `const PAGES_DIR = path.resolve(__dirname, '${escapeSingleQuotes(pagesDirImport)}');`,
        "const EXCLUDED = new Set(['GeneratedPage.js', 'SelectorCatalog.js', 'UrlCatalog.js', 'BasePage.js']);",
        '',
        'function exportedClasses(file) {',
        '  try {',
        '    const exported = require(path.join(PAGES_DIR, file));',
        "    const candidates = typeof exported === 'function' ? [exported] : Object.values(exported || {});",
        "    return candidates.filter((item) => typeof item === 'function' && item.selectors);",
        '  } catch (error) {',
        '    console.warn(`[SelectorCatalog] Ignorando ${file}: ${error.message}`);',
        '    return [];',
        '  }',
        '}',
        '',
        'function loadPageClasses() {',
        '  return fs',
        '    .readdirSync(PAGES_DIR)',
        "    .filter((file) => file.endsWith('.js') && !EXCLUDED.has(file))",
        '    .sort()',
        '    .flatMap(exportedClasses);',
        '}',
        '',
        'class SelectorCatalog {',
        '  static get entries() {',
        '    if (!this._entries) {',
        '      this._entries = new Map();',
        '      for (const PageClass of loadPageClasses()) {',
        '        for (const [label, entry] of Object.entries(PageClass.selectors)) {',
        '          if (!this._entries.has(label)) this._entries.set(label, { ...entry, page: PageClass.name });',
        '        }',
        '      }',
        '    }',
        '    return this._entries;',
        '  }',
        '',
        '  static resolve(label) {',
        '    const entry = this.entries.get(label);',
        '    if (!entry) throw new Error(`Seletor nao encontrado no catalogo para "${label}".`);',
        '    return entry;',
        '  }',
        '',
        '  static has(label) {',
        '    return this.entries.has(label);',
        '  }',
        '',
        '  static reload() {',
        '    this._entries = null;',
        '    return this.entries;',
        '  }',
        '}',
        '',
        'module.exports = SelectorCatalog;',
        '',
      ].join('\n'),
    };
  }

  /**
   * Catalogo de URLs: traduz o nome amigavel usado na feature para o getter do env.js.
   * Mantem as URLs fora dos arquivos .feature (fonte unica: env.js do projeto).
   *
   * @param {Array<{name: string, accessor: string, url: string}>} entries
   * @param {string} envImport caminho de import do env.js do projeto (vazio se nao existir)
   */
  /**
   * Expressao JS que obtem a URL pelo getter do env.js (`env.getXUrl('/rota')`).
   * Sem getter (URL nao parametrizavel), devolve a URL literal.
   */
  static envUrlExpression(entry, envName = 'env') {
    const route = entry?.route ? `'${escapeSingleQuotes(entry.route)}'` : '';
    if (!entry?.accessor) return { expression: `'${escapeSingleQuotes(entry?.url || '')}'`, usesRoute: false, literal: true };
    if (!route || /^route\b/.test(String(entry.args?.[0] || ''))) {
      return { expression: `${envName}.${entry.accessor}(${route})`, usesRoute: false, literal: false };
    }
    return { expression: `withRoute(${envName}.${entry.accessor}(), ${route})`, usesRoute: true, literal: false };
  }

  static validateNavigationPages(feature, catalogContent = '') {
    const block = /^const PAGES = \{\r?\n([\s\S]*?)^\};/m.exec(catalogContent);
    const names = new Set([...(block?.[1] || '').matchAll(/^\s*'((?:\\.|[^'\\])*)':/gm)]
      .map((match) => match[1]));
    const missing = new Set();
    for (const match of feature.matchAll(/^\s*(?:Given|When|And|Then|Dado|Quando|E|Entao)\s+(?:I access the "((?:\\.|[^"\\])*)" page|que eu acesso a pagina "((?:\\.|[^"\\])*)")\s*$/gm)) {
      const name = (match[1] ?? match[2]).replace(/\\(.)/g, '$1');
      if (/^https?:\/\//i.test(name)) continue;
      if (!names.has(escapeSingleQuotes(name))) missing.add(name);
    }
    if (missing.size) {
      throw new Error(`Paginas da feature sem mapeamento em UrlCatalog: ${[...missing].join(', ')}. Cadastre um getter no env.js e seu alias no UrlCatalog antes de gerar.`);
    }
  }

  generateUrlCatalog(entries = [], envImport = '', existingContent = '') {
    const unique = new Map();
    for (const entry of entries) {
      if (entry?.name && !unique.has(entry.name)) unique.set(entry.name, entry);
    }

    const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
    const lines = existingContent.split(/\r?\n/);
    let endIndex = -1;
    if (existingContent) {
      const startIndex = lines.findIndex((line) => /^const PAGES = \{\s*$/.test(line));
      const endOffset = startIndex < 0 ? -1 : lines.slice(startIndex + 1).findIndex((line) => /^\};\s*$/.test(line));
      if (endOffset < 0) throw new Error('UrlCatalog.js nao atualizado: bloco PAGES em formato nao suportado. Integre os mapeamentos existentes antes de gerar novamente.');
      endIndex = startIndex + 1 + endOffset;
      const known = new Set();
      for (const line of lines.slice(startIndex + 1, endIndex)) {
        if (!line.trim() || line.trim().startsWith('//')) continue;
        const match = /^\s*'((?:\\.|[^'\\])*)':\s*\(\)\s*=>\s*.+,\s*$/.exec(line);
        if (!match) throw new Error('UrlCatalog.js nao atualizado: mapeamento em formato nao suportado. Integre os mapeamentos existentes antes de gerar novamente.');
        known.add(match[1]);
      }
      for (const name of unique.keys()) {
        if (known.has(escapeSingleQuotes(name))) unique.delete(name);
      }
    }

    let usesRoute = false;
    const mappings = [...unique.values()].map((entry) => {
      const url = PageObjectGenerator.envUrlExpression(entry);
      usesRoute ||= url.usesRoute;
      return `  '${escapeSingleQuotes(entry.name)}': () => ${url.expression},`;
    });
    const routeHelper = usesRoute ? ['', WITH_ROUTE_HELPER] : [];

    if (existingContent) {
      if (!mappings.length) return { fileName: 'UrlCatalog.js', content: existingContent };
      if (!/^const env = require\(/m.test(existingContent)) {
        throw new Error('UrlCatalog.js nao atualizado: import de env.js nao identificado.');
      }
      lines.splice(endIndex, 0, ...mappings);
      if (usesRoute && !existingContent.includes(WITH_ROUTE_HELPER)) {
        if (/\bwithRoute\b/.test(existingContent)) {
          throw new Error('UrlCatalog.js nao atualizado: helper withRoute personalizado exige integracao manual.');
        }
        lines.splice(lines.findIndex((line) => /^const PAGES = \{\s*$/.test(line)), 0, WITH_ROUTE_HELPER, '');
      }
      return { fileName: 'UrlCatalog.js', content: lines.join(eol) };
    }

    const envRequire = envImport
      ? `const env = require('${envImport}');`
      : 'const env = {}; // env.js nao encontrado no projeto.';

    return {
      fileName: 'UrlCatalog.js',
      content: [
        "'use strict';",
        '',
        '// Arquivo gerado pelo Skill Recorder cucumber.',
        '// As URLs vivem no env.js do projeto; aqui ficam apenas os nomes amigaveis.',
        envRequire,
        ...routeHelper,
        '',
        'const PAGES = {',
        ...mappings,
        '};',
        '',
        'class UrlCatalog {',
        '  static resolve(pageName) {',
        '    const resolver = PAGES[pageName];',
        '    if (!resolver) {',
        '      throw new Error(`Pagina "${pageName}" nao mapeada em UrlCatalog. Cadastre a URL no env.js.`);',
        '    }',
        '    return resolver();',
        '  }',
        '',
        '  static get names() {',
        '    return Object.keys(PAGES);',
        '  }',
        '}',
        '',
        'module.exports = UrlCatalog;',
        '',
      ].join('\n'),
    };
  }

  /** Linha `'Label': { selector: '...', frames: [...] },` do bloco `static selectors`. */
  static renderEntry(label, entry, indent = ' '.repeat(4)) {
    const frames = entry.frames?.length ? `[${entry.frames.map((frame) => `'${escapeSingleQuotes(frame)}'`).join(', ')}]` : '[]';
    return `${indent}'${escapeSingleQuotes(label)}': { selector: '${escapeSingleQuotes(entry.selector)}', frames: ${frames} },`;
  }

  /**
   * Incorpora os seletores gravados em um Page Object existente escrito a mao (ou editado),
   * sem tocar no restante do codigo: amplia o `static selectors` da classe ou o cria logo apos
   * a declaracao da classe. Labels ja mapeados sao mantidos (o codigo existente prevalece).
   * Retorna null quando a estrutura nao permite uma edicao segura.
   * @returns {{content: string, added: string[], kept: string[]}|null}
   */
  mergeIntoClass(existingContent, actions) {
    const content = String(existingContent || '');
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    const classPattern = /^class\s+([A-Za-z_$][\w$]*)\b[^{}]*\{\s*$/;
    const classLines = lines.map((line, index) => ({ index, match: line.match(classPattern) })).filter((item) => item.match);
    if (classLines.length !== 1) return null;
    const { index: classIndex, match } = classLines[0];
    const className = match[1];
    const exported = new RegExp(`module\\.exports\\s*=\\s*(?:${className}\\b|\\{[^}]*\\b${className}\\b)`).test(content);
    if (!exported) return null;

    const recorded = this.buildSelectorMap(actions);
    const startIndex = lines.findIndex((line) => /^\s+static\s+selectors\s*=\s*\{\s*$/.test(line));
    if (startIndex < 0) {
      if (/\bstatic\s+(?:get\s+)?selectors\b/.test(content)) return null;
      const added = [...recorded.keys()];
      if (!added.length) return { content, added, kept: [] };
      const block = ['  static selectors = {', ...[...recorded].map(([label, entry]) => PageObjectGenerator.renderEntry(label, entry)), '  };', ''];
      lines.splice(classIndex + 1, 0, ...block);
      return { content: lines.join(eol), added, kept: [] };
    }

    if (startIndex < classIndex) return null;
    const endOffset = lines.slice(startIndex + 1).findIndex((line) => /^\s*\};?\s*$/.test(line));
    if (endOffset < 0) return null;
    const endIndex = startIndex + 1 + endOffset;
    const body = lines.slice(startIndex + 1, endIndex).filter((line) => line.trim() && !line.trim().startsWith('//'));
    const dataEntry = /^\s*(?:'((?:\\.|[^'\\])*)'|[A-Za-z_$][\w$]*)\s*:\s*(?:\{\s*selector:\s*(?:'(?:\\.|[^'\\])*'|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*,\s*frames:\s*\[[^\]]*\]\s*(?:,\s*typingDelayMs:\s*\d+\s*)?\}|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\['(?:\\.|[^'\\])*'\])*)\s*,\s*$/;
    const spreadEntry = /^\s*\.\.\.[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*,\s*$/;
    if (body.some((line) => !dataEntry.test(line) && !spreadEntry.test(line))) return null;

    const known = new Set(body.flatMap((line) => {
      const match = /^\s*(?:'((?:\\.|[^'\\])*)'|([A-Za-z_$][\w$]*))\s*:/.exec(line);
      return match ? [(match[1] || match[2]).replace(/\\(.)/g, '$1')] : [];
    }));
    const added = [...recorded.keys()].filter((label) => !known.has(label));
    const kept = [...recorded.keys()].filter((label) => known.has(label));
    if (!added.length) return { content, added, kept };
    const indent = body[0]?.match(/^\s*/)[0] || `${lines[startIndex].match(/^\s*/)[0]}  `;
    lines.splice(endIndex, 0, ...added.map((label) => PageObjectGenerator.renderEntry(label, recorded.get(label), indent)));
    return { content: lines.join(eol), added, kept };
  }

  /** Caminho de import relativo entre dois arquivos, sempre com barras POSIX. */
  static relativeImport(fromDir, toFile) {
    const relative = path.relative(fromDir, toFile).replace(/\\/g, '/').replace(/\.js$/, '');
    return relative.startsWith('.') ? relative : `./${relative}`;
  }
}

module.exports = { PageObjectGenerator, WITH_ROUTE_HELPER };
