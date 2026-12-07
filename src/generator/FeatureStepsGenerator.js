'use strict';

const { toCucumberExpression } = require('./StepExpression');
const { StepDefinitionGenerator } = require('./StepDefinitionGenerator');

const KEYWORDS = Object.freeze({ given: 'Given', when: 'When', then: 'Then' });

/**
 * Arquivo de step definitions com o nome da feature.
 * Os steps genericos continuam compartilhados (evita "ambiguous step"); aqui ficam apenas os
 * steps especificos da feature. Steps que a ferramenta nao sabe implementar entram como
 * pendentes para o Copilot/QA implementarem usando o Page da feature.
 */
class FeatureStepsGenerator {
  /**
   * @param {Array<{text: string, keyword?: string}>} steps steps do cenario
   * @param {Array<{text: string, expression: string, pending: boolean}>} reused resultado do StepDefinitionGenerator
   */
  pendingDefinitions(steps, reused) {
    const unique = new Map();
    for (const item of reused.filter((entry) => entry.pending)) {
      if (unique.has(item.expression)) continue;
      const step = steps.find((candidate) => candidate.text === item.text);
      unique.set(item.expression, {
        keyword: KEYWORDS[String(step?.keyword || '').toLowerCase()] || 'When',
        expression: item.expression || toCucumberExpression(item.text).expression,
      });
    }
    return [...unique.values()];
  }

  /**
   * @param {object} params
   * @param {string|null} params.existingContent conteudo atual do arquivo (null quando nao existe)
   * @param {Array<{keyword: string, expression: string}>} params.definitions steps pendentes
   * @param {string} params.pageClass nome da classe do Page da feature
   * @param {string} params.pageImport caminho de import do Page a partir do arquivo de steps
   * @returns {{content: string, added: string[]}}
   */
  render({ existingContent, definitions, pageClass, pageImport, runner = 'cucumber' }) {
    const existing = existingContent === null || existingContent === undefined ? null : String(existingContent);
    if (existing !== null && /\b(?:Given|When|Then)\(/.test(existing)) {
      StepDefinitionGenerator.assertRunnerMatches(existing, runner, 'O arquivo de steps da feature');
    }
    const missing = definitions.filter((item) => !existing || !existing.includes(`'${this.#escape(item.expression)}'`));
    const blocks = missing.map((item) => this.#renderPending(item, runner));

    if (existing !== null) {
      if (!blocks.length) return { content: existing, added: [] };
      const eol = existing.includes('\r\n') ? '\r\n' : '\n';
      const content = `${existing.replace(/\s+$/, '')}${eol}${eol}${blocks.join(`${eol}${eol}`).replace(/\n/g, eol)}${eol}`;
      return { content, added: missing.map((item) => item.expression) };
    }

    const used = [...new Set(missing.map((item) => item.keyword))].sort();
    const lines = [
      "'use strict';",
      '',
      ...(used.length
        ? runner === 'playwright-bdd'
          ? ["const { createBdd } = require('playwright-bdd');", `const { ${used.join(', ')} } = createBdd();`]
          : [`const { ${used.join(', ')} } = require('@cucumber/cucumber');`]
        : []),
      `const ${pageClass} = require('${pageImport}');`,
      '',
      ...(blocks.length ? [blocks.join('\n\n'), ''] : []),
    ];
    return { content: lines.join('\n'), added: missing.map((item) => item.expression) };
  }

  #escape(expression) {
    return String(expression).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }

  #renderPending({ keyword, expression }, runner) {
    const count = (expression.match(/\{(?:string|int|float|word)\}/g) || []).length;
    const params = Array.from({ length: count }, (_, index) => `arg${index + 1}`);
    if (runner === 'playwright-bdd') {
      // playwright-bdd: sem World; o step pendente falha ate ser implementado.
      return [
        `${keyword}('${this.#escape(expression)}', async function (${['{ page }', ...params].join(', ')}) {`,
        "  throw new Error('pending');",
        '});',
      ].join('\n');
    }
    return [`${keyword}('${this.#escape(expression)}', async function (${params.join(', ')}) {`, "  return 'pending';", '});'].join('\n');
  }
}

module.exports = { FeatureStepsGenerator };
