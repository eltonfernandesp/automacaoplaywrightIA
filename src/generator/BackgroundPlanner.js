'use strict';

const { RecordedAction } = require('../core/RecordedAction');
const { ActionType } = require('../core/ActionTypes');

const HEADER = /^([ \t]*)(?:Background|Fundo|Contexto|Cen[aá]rio de Fundo)\s*:.*$/m;
const SECTION = /^[ \t]*(?:Rule|Regra|Scenario(?: Outline| Template)?|Example|Cen[aá]rio|Cenario|Esquema[^:]*|Exemplo|Background|Fundo|Contexto)\s*:/;

function readBackground(content) {
  const match = HEADER.exec(content || '');
  if (!match) return null;
  if (/^\s*(?:Rule|Regra)\s*:/m.test(content.slice(0, match.index))) return null;
  const lines = content.slice(match.index).split(/\r?\n/);
  let end = lines.findIndex((line, index) => index > 0 && (/^[ \t]*@/.test(line) || SECTION.test(line)));
  if (end < 0) end = lines.length;
  const body = lines.slice(1, end);
  while (body.length && !body.at(-1).trim()) body.pop();
  const stepIndent = Math.min(...body.filter((line) => line.trim()).map((line) => line.match(/^[ \t]*/)[0].length));
  return body.map((line) => line.trim() ? `  ${line.slice(stepIndent)}` : '').join('\n');
}

/** Separa apenas o prefixo de autenticacao; as validacoes continuam no cenario. */
class BackgroundPlanner {
  plan({ actions, engine, language, urlResolver, registerUrls = false, content, features = [] }) {
    const normalized = engine.normalizer.normalize(actions);
    const passwordIndex = normalized.findIndex((action) => action.type === ActionType.FILL &&
      (action.inputType === 'password' || /senha|password/i.test(`${action.label} ${action.selector}`)));
    const userIndex = normalized.findIndex((action, index) => index < passwordIndex &&
      action.type === ActionType.FILL && (action.inputType === 'email' ||
        /e-?mail|usu[aá]rio|user(?:name)?|login/i.test(`${action.friendlyName} ${action.label} ${action.selector}`)));
    let end = passwordIndex + 1;
    const name = (action) => action.friendlyName.replace(/\s+\([^)]*\)$/, '');
    const isSubmit = (action) => action && (
      (action.type === ActionType.CLICK && /^(entrar|sign in|log in|login|acessar|submit|avan[cç]ar|next|continuar|continue)$/i.test(name(action))) ||
      (action.type === ActionType.PRESS && action.value === 'Enter'));
    const captured = userIndex >= 0 && normalized.slice(0, userIndex).every((action) =>
      action.type === ActionType.NAVIGATE) &&
      normalized.slice(userIndex, passwordIndex).every((action) =>
        action.type === ActionType.FILL ||
        (action.type === ActionType.PRESS && action.value === 'Tab') ||
        (action.type === ActionType.CLICK && /^(avan[cç]ar|next|continuar|continue)$/i.test(name(action))));
    if (captured && isSubmit(normalized[end])) {
      end += 1;
      if (normalized[end]?.type === ActionType.CLICK && /^(sim|yes)$/i.test(name(normalized[end]))) end += 1;
    }
    const existing = readBackground(content);
    const options = { language, urlResolver, registerUrls };
    const capturedActions = captured ? normalized.slice(0, end).map((action, index) =>
      index === passwordIndex ? new RecordedAction({ ...action, value: '${ENV:QA_SKILL_PASSWORD}' }) : action) : [];
    const scenarioActions = captured ? normalized.slice(end) : normalized;
    let backgroundSteps = [];
    let background = '';
    if (existing === null && captured) {
      if (capturedActions[0]?.type !== ActionType.NAVIGATE) {
        throw new Error('Login capturado sem navegacao inicial. Grave o acesso a pagina ou crie o Background na feature de destino.');
      }
      backgroundSteps = engine.toSteps(capturedActions, options);
      background = backgroundSteps.map((step) => `  ${step.displayKeyword} ${step.text}`).join('\n');
    } else if (existing === null) {
      // Reutiliza o contrato Demo do projeto, nao um arquivo ou e-mail fixo da ferramenta.
      const candidates = features.filter((feature) => feature.language === language)
        .map((feature) => ({ ...feature, background: readBackground(feature.content) }))
        .filter((feature) => feature.background &&
          feature.background.includes('I access the "Demo-frontend" page') &&
          feature.background.includes('${ENV:QA_SKILL_PASSWORD}') &&
          /validate field "Home"/.test(feature.background) &&
          /\|\s*Português\s*\|/.test(feature.background) && /\|\s*Salvar\s*\|/.test(feature.background));
      const distinct = new Map(candidates.map((feature) => [
        feature.background.split('\n').map((line) =>
          line.trim().startsWith('|') ? line.trim().replace(/\s*\|\s*/g, '|') : line.trim()).join('\n'), feature,
      ]));
      if (distinct.size > 1) {
        throw new Error('Mais de um Background padrao Demo foi encontrado. Consolide os blocos ou crie o Background na feature de destino.');
      }
      background = candidates[0]?.background || '';
      if (background) {
        let keyword = 'given';
        backgroundSteps = background.split('\n').flatMap((line) => {
          const match = /^\s*(Given|When|Then|And|But)\s+(.+)$/.exec(line);
          if (!match) return [];
          if (!['And', 'But'].includes(match[1])) keyword = match[1].toLowerCase();
          return [{ keyword, displayKeyword: match[1], text: match[2], actions: [], rule: 'background-reuse' }];
        });
      }
    }
    // A navegacao inicial ja e executada pelo Background reutilizado.
    const reuse = existing !== null || (!captured && Boolean(background));
    const steps = engine.toSteps(reuse ? scenarioActions.filter((action, index) =>
      !(index === 0 && action.type === ActionType.NAVIGATE)) : scenarioActions, options);
    return {
      steps, backgroundSteps, background, requiresBackground: reuse && !captured,
      actions: captured ? [...capturedActions, ...scenarioActions] : actions,
    };
  }
}

module.exports = { BackgroundPlanner, readBackground };
