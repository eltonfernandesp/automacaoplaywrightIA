'use strict';

const { ActionType } = require('../core/ActionTypes');
const { getPhrases } = require('../mapper/phrases');
const { toCucumberExpression } = require('./StepExpression');

/**
 * Catalogo de implementacoes genericas por tipo de acao.
 * Cada comportamento existe uma unica vez no projeto (DRY): novos cenarios gravados
 * reaproveitam estes steps e adicionam apenas seletores ao Page Object.
 */
const IMPLEMENTATIONS = Object.freeze({
  [ActionType.NAVIGATE]: { params: ['url'], body: ['await pageObject(this).goto(url);'] },
  navigateNamed: {
    params: ['pageName'],
    body: ['await pageObject(this).goto(UrlCatalog.resolve(pageName));'],
  },
  clickSequence: {
    params: ['table'],
    body: [
      'for (const [label] of table.raw().slice(1)) {',
      '  await pageObject(this).clickOn(label);',
      '}',
    ],
  },
  [ActionType.CLICK]: { params: ['label'], body: ['await pageObject(this).clickOn(label);'] },
  [ActionType.FILL]: {
    params: ['label', 'value'],
    body: ['await pageObject(this).fillIn(label, value);'],
  },
  [ActionType.SELECT]: {
    params: ['value', 'label'],
    body: ['await pageObject(this).selectOption(label, value);'],
  },
  [ActionType.CHECK]: { params: ['label'], body: ['await pageObject(this).setChecked(label, true);'] },
  [ActionType.UNCHECK]: {
    params: ['label'],
    body: ['await pageObject(this).setChecked(label, false);'],
  },
  [ActionType.PRESS]: { params: ['key'], body: ['await pageObject(this).pressOnFocused(key);'] },
  [ActionType.ASSERT_TEXT]: { params: ['text'], body: ['await pageObject(this).expectText(text);'] },
  [ActionType.ASSERT_VISIBLE]: {
    params: ['label'],
    body: ['await pageObject(this).expectVisible(label);'],
  },
  [ActionType.ASSERT_URL]: { params: ['url'], body: ['await pageObject(this).expectUrl(url);'] },
});

const KEYWORD_BY_TYPE = Object.freeze({
  [ActionType.NAVIGATE]: 'Given',
  navigateNamed: 'Given',
  [ActionType.ASSERT_TEXT]: 'Then',
  [ActionType.ASSERT_VISIBLE]: 'Then',
  [ActionType.ASSERT_URL]: 'Then',
});

/** Argumentos de exemplo usados para materializar a frase de cada step generico. */
const SAMPLE_ARGS = Object.freeze({ label: 'elemento', value: 'valor', url: 'url', count: 3 });

/**
 * Gera o arquivo de step definitions genericos, ignorando tudo que o projeto ja cobre.
 * Depende apenas de abstracoes (StepRepository + caminhos de import) — DIP.
 */
class StepDefinitionGenerator {
  /**
   * @param {object} deps
   * @param {import('./StepRepository').StepRepository} deps.stepRepository
   * @param {string} deps.catalogImport caminho de import do SelectorCatalog
   * @param {string} deps.generatedPageImport caminho de import do GeneratedPage
   */
  constructor({ stepRepository, catalogImport, generatedPageImport, urlCatalogImport = '', runner = 'cucumber' }) {
    this.runner = runner;
    this.stepRepository = stepRepository;
    this.catalogImport = catalogImport;
    this.generatedPageImport = generatedPageImport;
    this.urlCatalogImport = urlCatalogImport;
  }

  /**
   * Separa os steps do cenario entre "precisa gerar" e "ja coberto pelo projeto".
   * @param {Array<{text: string, actions: any[], rule: string}>} steps
   */
  analyze(steps) {
    const required = new Map();
    const reused = [];

    for (const step of steps) {
      const { expression } = toCucumberExpression(step.text);
      const existing = this.stepRepository.findMatch(step.text);
      if (existing) {
        reused.push({ text: step.text, expression, file: existing.file, pending: false });
        continue;
      }
      const type = step.stepType || step.actions?.[0]?.type;
      const implementation = IMPLEMENTATIONS[type];
      if (!implementation) {
        reused.push({ text: step.text, expression, file: null, pending: true });
        continue;
      }
      if (!required.has(expression)) {
        required.set(expression, { expression, type, implementation, sample: step.text });
      }
    }

    return { required: [...required.values()], reused };
  }

  /**
   * Lista todas as expressoes genericas do idioma que o projeto ainda NAO cobre.
   * Gerar sempre o conjunto completo torna o arquivo deterministico e idempotente.
   * @param {string} language
   */
  catalogue(language) {
    const phrases = getPhrases(language);
    const items = [];
    for (const [type, implementation] of Object.entries(IMPLEMENTATIONS)) {
      const template = phrases[type];
      if (typeof template !== 'function') continue;
      if (type === 'navigateNamed' && !this.urlCatalogImport) continue;
      const sample = template(SAMPLE_ARGS);
      if (this.stepRepository.findMatch(sample)) continue;
      items.push({ type, implementation, expression: toCucumberExpression(sample).expression, sample });
    }
    return items;
  }

  /**
   * @param {Array<{text: string, actions: any[]}>} steps
   * @param {string} [language]
   * @returns {{content: string|null, required: any[], reused: any[], fileName: string}}
   */
  generate(steps = [], language = 'en', existingContent = null) {
    const { required, reused } = this.analyze(steps);
    const items = this.catalogue(language);
    const fileName = `ui-generic.${language}.steps.js`;
    if (!items.length) return { content: null, required, reused, fileName };

    if (existingContent !== null) {
      StepDefinitionGenerator.assertRunnerMatches(existingContent, this.runner, fileName);
      if (!/\bfunction\s+pageObject\s*\(|\b(?:const|let|var)\s+pageObject\s*=/.test(existingContent)) {
        throw new Error(`${fileName}: helper pageObject ausente; revise o arquivo existente sem substitui-lo.`);
      }
      const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
      const blocks = items.map((item) => this.#renderStep(item, true)).join('\n').replace(/\n/g, eol);
      return { content: `${existingContent}${eol}${blocks}`, required, reused, fileName };
    }

    const content = [
      "'use strict';",
      '',
      '// Arquivo gerado pelo Skill Recorder cucumber.',
      '// Steps genericos e reutilizaveis. Toda a logica de interacao vive em GeneratedPage,',
      '// evitando duplicacao entre steps e Page Objects.',
      ...(this.runner === 'playwright-bdd'
        ? ["const { createBdd } = require('playwright-bdd');", 'const { Given, When, Then } = createBdd();']
        : ["const { Given, When, Then } = require('@cucumber/cucumber');"]),
      `const GeneratedPage = require('${this.generatedPageImport}');`,
      `const SelectorCatalog = require('${this.catalogImport}');`,
      ...(this.urlCatalogImport ? [`const UrlCatalog = require('${this.urlCatalogImport}');`] : []),
      '',
      '/** Page Object cujo mapa de seletores vem do catalogo compartilhado. */',
      'class CatalogDrivenPage extends GeneratedPage {',
      '  entryFor(label) {',
      '    return SelectorCatalog.resolve(label);',
      '  }',
      '',
      '  async pressOnFocused(key) {',
      '    await this.page.keyboard.press(key);',
      '  }',
      '}',
      '',
      '/** Resolve a page do World (compativel com hooks que usam this.page ou global.page). */',
      'function pageObject(world) {',
      '  const page = world?.page || global.page;',
      '  if (!page) throw new Error("World sem \'page\': verifique os hooks do projeto.");',
      '  if (!world.__qaSkillPage || world.__qaSkillPage.page !== page) {',
      '    world.__qaSkillPage = new CatalogDrivenPage(page);',
      '  }',
      '  return world.__qaSkillPage;',
      '}',
      '',
      ...items.map((item) => this.#renderStep(item)),
      'module.exports = { CatalogDrivenPage, pageObject };',
      '',
    ].join('\n');

    return { content, required, reused, fileName };
  }

  #renderStep({ expression, type, implementation }, append = false) {
    const keyword = KEYWORD_BY_TYPE[type] || 'When';
    const params = implementation.params.join(', ');
    const bdd = this.runner === 'playwright-bdd';
    const register = !append ? keyword
      : bdd ? `require('playwright-bdd').createBdd().${keyword}` : `require('@cucumber/cucumber').${keyword}`;
    const body = implementation.body.map((line) => {
      let result = append && type === 'navigateNamed'
        ? line.replace('UrlCatalog.resolve', `require('${this.urlCatalogImport}').resolve`)
        : line;
      // playwright-bdd nao tem World: o Page vem da fixture { page } do Playwright Test.
      if (bdd) result = result.replace(/pageObject\(this\)/g, 'pageObject({ page })');
      return result;
    });
    const signature = bdd ? ['{ page }', ...(params ? [params] : [])].join(', ') : params;
    return [
      `${register}('${expression.replace(/'/g, "\\'")}', async function (${signature}) {`,
      ...body.map((line) => `  ${line}`),
      '});',
      '',
    ].join('\n');
  }

  /**
   * Steps existentes escritos para outro runner (Cucumber x playwright-bdd) nao funcionam no runner atual.
   * @throws {Error} orientando a remover o arquivo gerado e gerar novamente
   */
  static assertRunnerMatches(content, runner, fileName) {
    const bddFile = /require\(['"]playwright-bdd['"]\)/.test(content);
    const cucumberFile = /require\(['"]@cucumber\/cucumber['"]\)/.test(content);
    if (runner === 'playwright-bdd' && cucumberFile && !bddFile) {
      throw new Error(`${fileName} foi gerado para o Cucumber e o runner atual e playwright-bdd. Remova esse arquivo gerado (ou escolha o runner Cucumber) e gere novamente.`);
    }
    if (runner === 'cucumber' && bddFile && !cucumberFile) {
      throw new Error(`${fileName} foi gerado para o playwright-bdd e o runner atual e Cucumber. Remova esse arquivo gerado (ou escolha o runner playwright-bdd) e gere novamente.`);
    }
  }

  /** Expressoes suportadas nativamente (usado na UI e no README). */
  static supportedExpressions(language = 'en') {
    const phrases = getPhrases(language);
    return Object.keys(IMPLEMENTATIONS)
      .filter((type) => typeof phrases[type] === 'function')
      .map((type) => toCucumberExpression(phrases[type](SAMPLE_ARGS)).expression);
  }
}

module.exports = { StepDefinitionGenerator, IMPLEMENTATIONS, KEYWORD_BY_TYPE };
