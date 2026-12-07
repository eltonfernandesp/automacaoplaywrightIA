'use strict';

const { GherkinValue } = require('../core/GherkinValue');

/** Mesmo padrao usado pelo cucumber-expressions: aceita aspas escapadas (\"). */
const QUOTED_PARAMETER = /"((?:[^"\\]|\\.)*)"/g;
const MAX_EXPRESSION_LENGTH = 4096;
const UNSUPPORTED_CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const MAX_MATCH_INPUT_LENGTH = 4096;
const MAX_MATCH_STEPS = 100000;
const MAX_OPTIONAL_VARIANTS = 64;

const PARAMETER_PATTERNS = Object.freeze({
  '{string}': '"((?:[^"\\\\]|\\\\.)*)"',
  '{int}': '(-?\\d+)',
  '{float}': '(-?\\d*\\.?\\d+)',
  '{word}': '(\\S+)',
});

/**
 * Converte o texto de um step ("I click on \"Save\"") na expressao Cucumber
 * correspondente ("I click on {string}") e nos argumentos extraidos.
 * @param {string} text
 */
function toCucumberExpression(text) {
  const args = [];
  const expression = String(text).replace(QUOTED_PARAMETER, (_match, value) => {
    args.push(GherkinValue.unquote(value));
    return '{string}';
  });
  return { expression, args };
}

/**
 * Converte uma expressao Cucumber em matcher limitado para verificar cobertura por steps existentes.
 * @param {string} expression
 */
function expressionToRegExp(expression) {
  const text = String(expression);
  if (!text || text.length > MAX_EXPRESSION_LENGTH || UNSUPPORTED_CONTROL_CHARACTERS.test(text)) {
    throw new Error('Expressao Cucumber vazia, muito longa ou com caracteres de controle.');
  }
  const tokens = [];
  const stack = [tokens];
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '\\') {
      if (++index >= text.length) throw new Error(`Expressao Cucumber invalida: ${text}`);
      stack[stack.length - 1].push({ type: 'literal', value: text[index] });
    } else if (character === '(') {
      if (stack.length > 1) throw new Error(`Texto opcional aninhado: ${text}`);
      const optional = { type: 'optional', tokens: [] };
      stack[stack.length - 1].push(optional);
      stack.push(optional.tokens);
    } else if (character === ')') {
      if (stack.length === 1) throw new Error(`Texto opcional invalido: ${text}`);
      stack.pop();
    } else if (character === '{') {
      const end = text.indexOf('}', index);
      const token = text.slice(index, end + 1);
      if (stack.length > 1 || !Object.prototype.hasOwnProperty.call(PARAMETER_PATTERNS, token)) {
        throw new Error(`Parametro Cucumber invalido: ${text}`);
      }
      stack[stack.length - 1].push({ type: 'parameter', name: token.slice(1, -1) });
      index = end;
    } else {
      const current = stack[stack.length - 1];
      const last = current[current.length - 1];
      if (last?.type === 'literal') last.value += character;
      else current.push({ type: 'literal', value: character });
    }
  }
  if (stack.length > 1) throw new Error(`Texto opcional incompleto: ${text}`);

  const variants = [[]];
  for (const token of tokens) {
    if (token.type === 'optional') {
      if (variants.length * 2 > MAX_OPTIONAL_VARIANTS) {
        throw new Error('Expressao Cucumber possui grupos opcionais demais.');
      }
      const included = variants.map((variant) => [...variant, ...token.tokens]);
      variants.push(...included);
    } else {
      for (const variant of variants) variant.push(token);
    }
  }

  return {
    test(value) {
      return this.exec(value) !== null;
    },
    exec(value) {
      const input = String(value);
      if (input.length > MAX_MATCH_INPUT_LENGTH) return null;
      const state = { steps: 0 };
      for (const variant of variants) {
        const captures = matchTokens(variant, input, state);
        if (captures) return [input, ...captures];
      }
      return null;
    },
  };
}

function matchTokens(tokens, input, state) {
  const pending = [[0, 0, []]];
  const visited = new Set();
  while (pending.length) {
    if (++state.steps > MAX_MATCH_STEPS) return false;
    const [tokenIndex, inputIndex, captures] = pending.pop();
    if (tokenIndex === tokens.length) {
      if (inputIndex === input.length) return captures;
      continue;
    }
    const key = `${tokenIndex}:${inputIndex}`;
    if (visited.has(key)) continue;
    visited.add(key);

    const token = tokens[tokenIndex];
    if (token.type === 'literal') {
      if (input.startsWith(token.value, inputIndex)) {
        pending.push([tokenIndex + 1, inputIndex + token.value.length, captures]);
      }
      continue;
    }

    const ends = parameterEnds(token.name, input, inputIndex, state);
    for (let index = ends.length - 1; index >= 0; index -= 1) {
      const end = ends[index];
      const value = token.name === 'string'
        ? input.slice(inputIndex + 1, end - 1)
        : input.slice(inputIndex, end);
      pending.push([tokenIndex + 1, end, [...captures, value]]);
    }
  }
  return null;
}

function parameterEnds(name, input, start, state) {
  const ends = [];
  const addEnd = (end) => {
    if (++state.steps > MAX_MATCH_STEPS) return false;
    ends.push(end);
    return true;
  };

  if (name === 'string') {
    if (input[start] !== '"') return ends;
    for (let index = start + 1; index < input.length; index += 1) {
      if (input[index] === '\\') {
        const escaped = input[index + 1];
        if (escaped === undefined || /[\r\n\u2028\u2029]/.test(escaped)) return ends;
        index += 1;
      } else if (input[index] === '"') {
        addEnd(index + 1);
        return ends;
      }
    }
    return ends;
  }

  let index = start;
  if (input[index] === '-') index += 1;
  if (name === 'word') {
    for (index = start; index < input.length && !/\s/.test(input[index]); index += 1) {
      if (!addEnd(index + 1)) return ends;
    }
    return ends.reverse();
  }

  const beforeDecimalStart = index;
  while (index < input.length && /\d/.test(input[index])) {
    index += 1;
    if (name === 'float' || index > beforeDecimalStart) {
      if (!addEnd(index)) return ends;
    }
  }
  if (name === 'float' && input[index] === '.') {
    index += 1;
    while (index < input.length && /\d/.test(input[index])) {
      index += 1;
      if (!addEnd(index)) return ends;
    }
  }
  return ends.reverse();
}

module.exports = { toCucumberExpression, expressionToRegExp, PARAMETER_PATTERNS, MAX_EXPRESSION_LENGTH };
