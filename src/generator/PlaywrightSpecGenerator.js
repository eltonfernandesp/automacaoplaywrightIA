'use strict';

const { ActionType } = require('../core/ActionTypes');
const { escapeSingleQuotes, toKebabCase } = require('../core/naming');
const { ActionNormalizer } = require('../mapper/ActionNormalizer');
const { PageObjectGenerator, WITH_ROUTE_HELPER } = require('./PageObjectGenerator');
const { RESOLVE_FILL_VALUE_SOURCE } = require('../core/SecretReference');
const vm = require('node:vm');

/**
 * Gera um .spec.js puro do Playwright Test a partir das acoes.
 * Util para depuracao rapida e para times que nao usam Cucumber.
 * As URLs de `page.goto` vem dos getters do env.js do projeto (fonte unica, troca de ambiente via variavel).
 */
class PlaywrightSpecGenerator {
  /**
   * @param {object} [options]
   * @param {{resolve: Function}} [options.urlResolver] EnvUrlRegistry do projeto
   * @param {string} [options.envImport] caminho de import do env.js a partir da pasta do spec
   * @param {boolean} [options.registerUrls] cadastra no env.js as URLs ainda desconhecidas
   * @param {{normalize: Function}} [options.normalizer] remove redirects/ruido como no Gherkin
   */
  constructor({ urlResolver = null, envImport = '', configImport = '', catalogImport = '', generatedPageImport = '', registerUrls = false, normalizer = new ActionNormalizer() } = {}) {
    this.urlResolver = envImport ? urlResolver : null;
    this.envImport = envImport;
    this.configImport = configImport;
    this.registerUrls = registerUrls;
    this.normalizer = normalizer;
    this.catalogImport = catalogImport;
    this.generatedPageImport = generatedPageImport;
    if (Boolean(catalogImport) !== Boolean(generatedPageImport)) {
      throw new Error('O spec requer SelectorCatalog e GeneratedPage juntos para reaproveitar os Pages.');
    }
  }

  /**
   * @param {object} params
   * @param {string} params.scenarioName
   * @param {import('../core/RecordedAction').RecordedAction[]} params.actions
   */
  generate({ scenarioName, featureName = '', actions, requiresBackground = false }) {
    const state = { usesEnv: false, usesRoute: false };
    const normalized = this.normalizer ? this.normalizer.normalize(actions) : actions;
    const body = normalized.flatMap((action) => this.#renderAction(action, state)).map((line) => `  ${line}`);
    const envLines = state.usesEnv ? [`const env = require('${escapeSingleQuotes(this.envImport)}');`] : [];
    const routeLines = state.usesRoute ? [WITH_ROUTE_HELPER] : [];

    return {
      fileName: PlaywrightSpecGenerator.fileName(featureName, scenarioName),
      content: [
        "'use strict';",
        '',
        '// Arquivo gerado pelo Skill Recorder cucumber (Playwright Test puro).',
        `const { test${this.catalogImport ? '' : ', expect'} } = require('@playwright/test');`,
        ...(this.configImport ? [`const config = require('${escapeSingleQuotes(this.configImport)}');`] : []),
        ...(this.catalogImport ? [
          `const GeneratedPage = require('${escapeSingleQuotes(this.generatedPageImport)}');`,
          `const SelectorCatalog = require('${escapeSingleQuotes(this.catalogImport)}');`,
          '',
          'class RecordedFlowPage extends GeneratedPage {',
          '  entryFor(label) {',
          '    return SelectorCatalog.resolve(label);',
          '  }',
          '}',
        ] : []),
        ...envLines,
        ...(!this.catalogImport && normalized.some((action) => action.type === ActionType.FILL) ? ['', RESOLVE_FILL_VALUE_SOURCE] : []),
        ...(routeLines.length ? ['', ...routeLines] : []),
        '',
        ...(this.catalogImport && (requiresBackground || !normalized.some((action) => action.type === ActionType.NAVIGATE)) ? [
          "test.fixme(true, 'Pendente preparar login, navegacao e massa antes de executar o fluxo gravado.');",
        ] : []),
        `test('${escapeSingleQuotes(scenarioName)}', async ({ page }) => {`,
        ...(this.configImport ? [
          "  test.setTimeout(config.getTimeout('step', 'default'));",
          "  page.setDefaultTimeout(config.getTimeout('element', 'selector'));",
          "  page.setDefaultNavigationTimeout(config.getTimeout('page', 'navigation'));",
        ] : []),
        ...(this.catalogImport ? ['  const ui = new RecordedFlowPage(page);'] : []),
        ...body,
        '});',
        '',
      ].join('\n'),
    };
  }

  static fileName(featureName, scenarioName) {
    const isGeneric = (name) => !name || /^(?:(?:cenario|scenario|teste|test|fluxo|flow)-)?(?:gravado|recorded|gerado|generated)$/.test(name);
    const feature = isGeneric(toKebabCase(featureName)) ? '' : toKebabCase(featureName);
    const scenario = toKebabCase(scenarioName);
    const name = isGeneric(scenario) ? feature : scenario;
    if (!name) throw new Error('Informe um nome descritivo para a feature ou o cenario antes de gerar o spec.');
    const prefix = feature && name !== feature && !name.startsWith(`${feature}-`) ? `${feature}-` : '';
    return `${prefix}${name}.spec.js`;
  }

  static merge(existingContent, generatedContent, scenarioName) {
    const newline = existingContent.includes('\r\n') ? '\r\n' : '\n';
    const body = generatedContent.trimEnd().split(/\r?\n/).map(line => line ? `  ${line}` : '').join(newline);
    const content = [
      existingContent,
      '',
      `require('@playwright/test').test.describe('${escapeSingleQuotes(scenarioName)}', () => {`,
      body,
      '});',
      '',
    ].join(newline);
    try {
      new vm.Script(content);
    } catch (error) {
      throw new Error(`Nao foi possivel integrar o cenario ao spec existente: ${error.message}`, { cause: error });
    }
    return content;
  }

  #scopeExpression(action) {
    if (!action.isInsideFrame) return 'page';
    return action.frameChain.reduce(
      (scope, frame) => `${scope}.frameLocator('${escapeSingleQuotes(frame)}')`,
      'page'
    );
  }

  #locator(action) {
    return `${this.#scopeExpression(action)}.locator('${escapeSingleQuotes(action.selector)}').first()`;
  }

  /** `env.getXUrl('/rota')` quando a URL esta (ou foi cadastrada) no env.js; literal apenas sem env.js. */
  #gotoTarget(url, state) {
    const literal = `'${escapeSingleQuotes(url)}'`;
    if (!this.urlResolver || !url) return literal;
    let entry = null;
    try {
      entry = this.urlResolver.resolve(url, { register: this.registerUrls });
    } catch {
      return literal;
    }
    const target = PageObjectGenerator.envUrlExpression(entry);
    if (target.literal) return literal;
    state.usesEnv = true;
    state.usesRoute ||= target.usesRoute;
    return target.expression;
  }

  #renderAction(action, state) {
    if (this.catalogImport) return this.#renderSharedAction(action, state);
    const comment = `// ${action.type}: ${action.friendlyName}`;
    const locator = this.#locator(action);
    const options = (category, name) => this.configImport
      ? `{ timeout: config.getTimeout('${category}', '${name}') }`
      : '';
    const argument = (category, name) => this.configImport ? `, ${options(category, name)}` : '';
    const wait = this.configImport
      ? [`await ${locator}.waitFor({ state: 'visible', timeout: config.getTimeout('element', 'selector') });`]
      : [];

    switch (action.type) {
      case ActionType.NAVIGATE:
        return [comment, `await page.goto(${this.#gotoTarget(action.value || action.url, state)}${this.configImport ? ", { waitUntil: 'domcontentloaded', timeout: config.getTimeout('page', 'navigation') }" : ''});`, ''];
      case ActionType.CLICK:
        return [comment, ...wait, `await ${locator}.click(${options('action', 'click')});`, ''];
      case ActionType.FILL:
        return [comment, ...wait, `await ${locator}.fill(resolveFillValue('${escapeSingleQuotes(action.value)}')${argument('action', 'fill')});`, ''];
      case ActionType.SELECT:
        return [comment, ...wait, `await ${locator}.selectOption({ label: '${escapeSingleQuotes(action.value)}' }${argument('action', 'select')});`, ''];
      case ActionType.CHECK:
        return [comment, ...wait, `await ${locator}.check(${options('action', 'click')});`, ''];
      case ActionType.UNCHECK:
        return [comment, ...wait, `await ${locator}.uncheck(${options('action', 'click')});`, ''];
      case ActionType.PRESS:
        return [comment, `await ${locator}.press('${escapeSingleQuotes(action.value)}'${argument('action', 'wait')});`, ''];
      case ActionType.ASSERT_VISIBLE:
        return [comment, `await expect(${locator}).toBeVisible(${options('element', 'selector')});`, ''];
      case ActionType.ASSERT_TEXT:
        return [
          comment,
          `await expect(page.getByText('${escapeSingleQuotes(action.value)}').first()).toBeVisible(${options('element', 'selector')});`,
          '',
        ];
      case ActionType.ASSERT_URL:
        return [comment, `await expect(page).toHaveURL(/${this.#urlPattern(action.value)}/${argument('page', 'navigation')});`, ''];
      default:
        return [`// acao nao suportada: ${action.type}`, ''];
    }

  }

  #renderSharedAction(action, state) {
    const label = `'${escapeSingleQuotes(action.friendlyName)}'`;
    const value = `'${escapeSingleQuotes(action.value)}'`;
    switch (action.type) {
      case ActionType.NAVIGATE:
        return [`await ui.goto(${this.#gotoTarget(action.value || action.url, state)});`];
      case ActionType.CLICK:
        return [`await ui.clickOn(${label});`];
      case ActionType.FILL:
        return [`await ui.fillIn(${label}, ${value});`];
      case ActionType.SELECT:
        return [`await ui.selectOption(${label}, ${value});`];
      case ActionType.CHECK:
      case ActionType.UNCHECK:
        return [`await ui.setChecked(${label}, ${action.type === ActionType.CHECK});`];
      case ActionType.PRESS:
        return [`await ui.pressKey(${label}, ${value});`];
      case ActionType.ASSERT_VISIBLE:
        return [`await ui.expectVisible(${label});`];
      case ActionType.ASSERT_TEXT:
        return [`await ui.expectText(${value});`];
      case ActionType.ASSERT_URL:
        return [`await ui.expectUrl(${value});`];
      default:
        throw new Error(`Acao nao suportada no spec: ${action.type}`);
    }
  }

  #urlPattern(url) {
    return String(url || '')
      .replace(/^https?:\/\//, '')
      .replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
}

module.exports = { PlaywrightSpecGenerator };
