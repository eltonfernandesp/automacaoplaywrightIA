'use strict';

const { deburr } = require('./naming');

/**
 * Padroes que indicam um rotulo tecnico (id gerado, hash, classe utilitaria)
 * em vez de um texto que o QA reconheceria na tela.
 */
const ID_LIKE_PATTERNS = [
  /^id[A-Z_]/, //            idSIButton9, idSubmit
  /^[a-z]+_\d+$/i, //        button_12
  /^(ctl|ext|ember|mat|cdk|ng|css|js|el|elem|node)[-_]?\d*$/i,
  /^[a-f0-9]{8,}$/i, //      hash hexadecimal
  /^[a-z0-9]{2,}-[a-f0-9]{6,}$/i,
  /:r[0-9a-z]+:/i, //        ids do React
  /\d{3,}$/, //              termina com muitos digitos
  /^[^aeiouAEIOU\s]{4,}$/, // sequencia sem vogais (siglas tecnicas)
  /^[a-z0-9]+([_-][a-z0-9]+)+$/i, // identificadores snake_case / kebab-case
];

const TECHNICAL_PREFIXES = /^(btn|lbl|txt|inp|cmb|chk|rad|div|span|sel|fld|frm|tbl|col|row|grd|pnl|img|lnk|mnu|tab)[-_]?/i;

const GENERIC_WORDS = new Set(['button', 'input', 'select', 'div', 'span', 'link', 'submit', 'control']);

/**
 * Padroes de texto que sao **dados de exemplo**, nao nome de campo.
 * Ex.: placeholder "someone@example.com" ou aria-label "Insira a senha para user@example.test".
 * Usar isso como rotulo gera um parametro invalido e instavel na feature.
 */
const VALUE_LIKE_PATTERNS = [
  /[\w.+-]+@[\w-]+\.[\w.-]+/, //     e-mail (isolado ou dentro da frase)
  /^https?:\/\//i, //                URL
  /^\d{3}\.\d{3}\.\d{3}-\d{2}$/, //  CPF
  /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/, // CNPJ
  /^\(?\d{2}\)?[\s-]?\d{4,5}-?\d{4}$/, //  telefone
  /^\d{2}[/-]\d{2}[/-]\d{2,4}$/, //  data
  /^[\d.,]+$/, //                    somente numeros/pontuacao
  /^(R\$|US\$|\$|€)\s?[\d.,]+$/i, // moeda
];

/** Nome didatico por tipo de campo, quando nenhum rotulo utilizavel e encontrado. */
const FALLBACK_BY_INPUT_TYPE = Object.freeze({
  password: 'Senha',
  email: 'E-mail',
  tel: 'Telefone',
  search: 'Pesquisa',
  date: 'Data',
  time: 'Hora',
  number: 'Numero',
  url: 'Endereco',
  file: 'Arquivo',
  checkbox: 'Opcao',
  radio: 'Opcao',
  submit: 'Botao',
  button: 'Botao',
});

const FALLBACK_BY_ROLE = Object.freeze({
  button: 'Botao',
  link: 'Link',
  combobox: 'Lista',
  checkbox: 'Opcao',
  radio: 'Opcao',
  textbox: 'Campo',
});

/**
 * Responsabilidade unica: transformar um rotulo cru capturado da pagina
 * em um texto curto e didatico para o cenario Gherkin.
 */
class LabelHumanizer {
  /**
   * O rotulo parece um identificador tecnico em vez de um texto de tela?
   * @param {string} label
   */
  static isTechnical(label) {
    const value = String(label || '').trim();
    if (!value) return true;
    if (/\s/.test(value)) return false; // textos com espaco sao legiveis
    if (value.length > 40) return true;
    if (TECHNICAL_PREFIXES.test(value)) return true;
    return ID_LIKE_PATTERNS.some((pattern) => pattern.test(value));
  }

  /**
   * Converte identificadores tecnicos em texto legivel.
   * "idSIButton9" -> "SI Button"; "user_name" -> "User name".
   * @param {string} label
   */
  static humanize(label) {
    const raw = String(label || '').trim();
    if (!raw) return '';
    if (/\s/.test(raw) && !this.isTechnical(raw)) return raw;

    const words = deburr(raw)
      .replace(/^id(?=[A-Z_])/, '')
      .replace(TECHNICAL_PREFIXES, '')
      .replace(/\.(js|html|aspx?)$/i, '')
      .replace(/[_\-.]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/\s*\d+\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean);

    if (!words.length) return '';
    // Palavras genericas so sao descartadas quando sobra algo significativo.
    const meaningful = words.filter((word) => !GENERIC_WORDS.has(word.toLowerCase()));
    const text = (meaningful.length ? meaningful : words).join(' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  /**
   * O rotulo e na verdade um **dado de exemplo** (e-mail, CPF, data, valor)?
   * Rotulos assim mudam a cada execucao e poluem os parametros da feature.
   * @param {string} label
   */
  static isValueLike(label) {
    const value = String(label || '').trim();
    if (!value) return false;
    return VALUE_LIKE_PATTERNS.some((pattern) => pattern.test(value));
  }

  /**
   * Escolhe o melhor rotulo entre varios candidatos, priorizando textos de tela
   * e recorrendo a humanizacao apenas quando tudo e tecnico.
   *
   * @param {Array<string>} candidates em ordem de preferencia
   * @param {string} [fallback]
   * @param {{avoid?: string, inputType?: string, role?: string}} [options]
   *   `avoid` e o texto digitado pelo QA: um rotulo que o contenha viraria
   *   um parametro invalido (o nome do campo mudaria junto com o dado de teste).
   */
  static best(candidates, fallback = 'elemento', options = {}) {
    const cleaned = candidates
      .map((item) => String(item || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const usable = cleaned.filter((item) => this.#isUsable(item, options.avoid));
    const natural = usable.filter((item) => !this.isTechnical(item));

    // 1) Texto que o QA realmente enxerga na tela (tem espaco ou capitalizacao).
    const onScreen = natural.find((item) => this.#looksLikeScreenText(item));
    if (onScreen) return this.#capitalize(onScreen);

    // 2) Nomes de atributo ("passwd", "loginfmt") sao menos didaticos que o tipo
    //    do campo: "Senha" e "E-mail" descrevem melhor o que aparece na tela.
    const byInputType = FALLBACK_BY_INPUT_TYPE[options.inputType];
    if (byInputType) return byInputType;

    // 3) Atributo legivel ("pais" -> "Pais").
    if (natural.length) return this.#capitalize(natural[0]);

    for (const candidate of usable) {
      const humanized = this.humanize(candidate);
      if (humanized && !this.isValueLike(humanized)) return humanized;
    }

    return FALLBACK_BY_ROLE[options.role] || fallback;
  }

  /** Textos de tela costumam ter mais de uma palavra ou comecar com maiuscula. */
  static #looksLikeScreenText(label) {
    return /\s/.test(label) || /[A-Z]/.test(label);
  }

  /** Um candidato so serve se nao for um dado de exemplo nem repetir o valor digitado. */
  static #isUsable(candidate, avoid) {
    if (this.isValueLike(candidate)) return false;
    const typed = String(avoid || '').trim();
    if (typed.length < 3) return true;
    const normalize = (text) => deburr(text).toLowerCase();
    return !normalize(candidate).includes(normalize(typed));
  }

  /** Primeira letra maiuscula quando o rotulo veio de um atributo tecnico (ex.: name="pais"). */
  static #capitalize(label) {
    if (/[A-Z]/.test(label)) return label;
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
}

module.exports = { LabelHumanizer };
