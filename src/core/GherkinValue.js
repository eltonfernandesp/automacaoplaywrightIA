'use strict';

/** Caracteres de controle e invisiveis que quebram a leitura do arquivo .feature. */
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const INVISIBLE_CHARS = /[\u200b-\u200d\ufeff\u00ad]/g;
const LINE_BREAKS = /\r\n|\r|\n/g;

/**
 * Responsabilidade unica: tornar qualquer texto capturado da pagina seguro para
 * ser usado dentro de um parametro Gherkin, sem alterar o valor que sera digitado.
 *
 * Motivacao: o QA digita textos livres (senhas, e-mails, JSON, frases com aspas).
 * Sem escape, um unico `"` encerra o parametro e o step deixa de casar com
 * `{string}`, gerando um cenario invalido ou com o valor errado.
 */
class GherkinValue {
  /**
   * Valor para um parametro entre aspas duplas (`{string}`).
   *
   * Preserva o conteudo digitado: aspas e barras sao **escapadas**, nunca trocadas,
   * para que o Playwright preencha exatamente o texto gravado.
   *
   * @param {*} value
   * @returns {string} texto pronto para ser colocado entre aspas duplas
   */
  static quoted(value) {
    return GherkinValue.#clean(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  /**
   * Valor para uma celula de tabela de dados.
   * Em tabelas o separador e o `|`, que precisa de escape proprio.
   *
   * @param {*} value
   */
  static cell(value) {
    return GherkinValue.#clean(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
  }

  /**
   * Rotulo usado dentro de aspas (nome de campo, botao ou pagina).
   * Preserva a pontuacao para corresponder a chave do catalogo.
   *
   * @param {*} value
   */
  static label(value) {
    return GherkinValue.quoted(value);
  }

  /**
   * O texto sobrevive a um round-trip de escape/parse?
   * Usado nos testes e como guarda antes de escrever o arquivo.
   *
   * @param {*} value
   */
  static isSafe(value) {
    const quoted = GherkinValue.quoted(value);
    return !LINE_BREAKS.test(quoted) && GherkinValue.unquote(quoted) === GherkinValue.#clean(value);
  }

  /**
   * Operacao inversa de {@link GherkinValue.quoted} (usada em testes e no parser de steps).
   * @param {string} text
   */
  static unquote(text) {
    return String(text === undefined || text === null ? '' : text).replace(/\\(.)/g, '$1');
  }

  /** Normaliza espacos, quebras de linha e caracteres invisiveis. */
  static #clean(value) {
    if (value === undefined || value === null) return '';
    return String(value)
      .replace(LINE_BREAKS, ' ')
      .replace(/\t/g, ' ')
      .replace(CONTROL_CHARS, '')
      .replace(INVISIBLE_CHARS, '')
      .replace(/ {2,}/g, ' ')
      .trim();
  }
}

module.exports = { GherkinValue };
