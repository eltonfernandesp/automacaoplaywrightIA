'use strict';

const { getPhrases } = require('../mapper/phrases');

const INDENT = '  ';

/** Gera o conteudo de um arquivo .feature a partir dos steps mapeados. */
class FeatureGenerator {
  /**
   * @param {object} params
   * @param {Array<{displayKeyword: string, text: string}>} params.steps
   * @param {string} params.featureName
   * @param {string} params.scenarioName
   * @param {string[]} [params.tags]
   * @param {string} [params.language]
   * @param {string} [params.description]
   * @returns {string}
   */
  generate({ steps, featureName, scenarioName, tags = [], language = 'en', description = '', background = '' }) {
    const phrases = getPhrases(language);
    const lines = [];

    if (language !== 'en') lines.push(`# language: ${language}`);
    lines.push(`${phrases.featureHeader}: ${featureName}`);
    if (description) {
      lines.push('');
      description.split(/\r?\n/).forEach((line) => lines.push(`${INDENT}${line}`));
    }
    lines.push('');
    if (background) {
      lines.push(`${INDENT}${phrases.backgroundHeader}:`);
      lines.push(...background.split('\n').map((line) => `${INDENT}${line}`));
      lines.push('');
    }
    lines.push(...this.renderScenario({ steps, scenarioName, tags, language }));
    lines.push('');
    return lines.join('\n');
  }

  /**
   * Linhas de um cenario (tags + cabecalho + steps) com a indentacao informada.
   * @returns {string[]}
   */
  renderScenario({ steps, scenarioName, tags = [], language = 'en', indent = INDENT, stepIndent = `${indent}${INDENT}` }) {
    const phrases = getPhrases(language);
    const lines = [];
    const normalizedTags = tags.map((tag) => (tag.startsWith('@') ? tag : `@${tag}`)).filter(Boolean);
    if (normalizedTags.length) lines.push(`${indent}${normalizedTags.join(' ')}`);
    lines.push(`${indent}${phrases.scenarioHeader}: ${scenarioName}`);
    if (!steps.length) lines.push(`${stepIndent}# Nenhuma acao gravada.`);
    for (const step of steps) {
      lines.push(`${stepIndent}${step.displayKeyword} ${step.text}`);
      lines.push(...this.#renderDataTable(step.dataTable, `${stepIndent}${INDENT}`));
    }
    return lines;
  }

  /**
   * Adiciona um cenario ao final de uma feature existente, preservando todo o conteudo,
   * a quebra de linha (CRLF/LF) e a indentacao usada no arquivo.
   * @param {string} existingContent
   * @param {object} params mesmos parametros de `renderScenario`
   * @returns {string}
   */
  appendScenario(existingContent, params) {
    const content = String(existingContent || '');
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    const scenarioIndex = lines.findIndex((line) => /^\s*(?:Scenario|Example|Cen[aá]rio|Esquema do Cen[aá]rio|Exemplo)\b[^:]*:/.test(line));
    const indent = scenarioIndex >= 0 ? lines[scenarioIndex].match(/^\s*/)[0] : INDENT;
    const stepLine = scenarioIndex >= 0 ? lines.slice(scenarioIndex + 1).find((line) => line.trim() && !line.trim().startsWith('#')) : null;
    const stepIndent = stepLine && stepLine.match(/^\s*/)[0].length > indent.length ? stepLine.match(/^\s*/)[0] : `${indent}${INDENT}`;
    const body = this.renderScenario({ ...params, indent, stepIndent });
    return `${content.replace(/\s+$/, '')}${eol}${eol}${body.join(eol)}${eol}`;
  }

  addBackground(content, background, language = 'en') {
    if (!background) return content;
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    let index = lines.findIndex((line) => /^\s*(?:Scenario|Example|Cen[aá]rio|Cenario|Esquema|Exemplo)\b/.test(line));
    const indent = index >= 0 ? lines[index].match(/^\s*/)[0] : INDENT;
    if (index < 0) index = lines.length;
    while (index > 0 && (!lines[index - 1].trim() || /^\s*@/.test(lines[index - 1]))) index -= 1;
    const block = ['', `${indent}${getPhrases(language).backgroundHeader}:`,
      ...background.split('\n').map((line) => `${indent}${line}`)];
    lines.splice(index, 0, ...block);
    return lines.join(eol);
  }

  /** Tabela de dados Gherkin com colunas alinhadas. */
  #renderDataTable(dataTable, indent = `${INDENT}${INDENT}${INDENT}`) {
    if (!dataTable || !Array.isArray(dataTable.rows) || !dataTable.rows.length) return [];

    const allRows = [dataTable.header || [], ...dataTable.rows].filter((row) => row.length);
    const widths = allRows[0].map((_, column) =>
      Math.max(...allRows.map((row) => String(row[column] ?? '').length))
    );
    const toLine = (row) =>
      `${indent}| ${row
        .map((cell, column) => String(cell ?? '').padEnd(widths[column]))
        .join(' | ')} |`;

    return allRows.map(toLine);
  }
}

module.exports = { FeatureGenerator };
