'use strict';

const { ActionType } = require('../core/ActionTypes');

/**
 * Frases Gherkin por idioma. Adicionar um idioma novo = adicionar uma chave aqui,
 * sem tocar nas regras nem nos geradores (Open/Closed).
 */
const PHRASES = Object.freeze({
  en: {
    keywords: { given: 'Given', when: 'When', then: 'Then', and: 'And', but: 'But' },
    featureHeader: 'Feature',
    backgroundHeader: 'Background',
    scenarioHeader: 'Scenario',
    [ActionType.NAVIGATE]: ({ value }) => `I access the page "${value}"`,
    navigateNamed: ({ label }) => `I access the "${label}" page`,
    clickSequence: () => 'I click on the following elements in order',
    clickSequenceColumn: 'element',
    [ActionType.CLICK]: ({ label }) => `I click on "${label}"`,
    [ActionType.FILL]: ({ label, value }) => `I fill "${label}" with "${value}"`,
    [ActionType.SELECT]: ({ label, value }) => `I select "${value}" in "${label}"`,
    [ActionType.CHECK]: ({ label }) => `I check "${label}"`,
    [ActionType.UNCHECK]: ({ label }) => `I uncheck "${label}"`,
    [ActionType.PRESS]: ({ value }) => `I press "${value}"`,
    [ActionType.ASSERT_TEXT]: ({ value }) => `I should see "${value}"`,
    [ActionType.ASSERT_VISIBLE]: ({ label }) => `the element "${label}" should be visible`,
    [ActionType.ASSERT_URL]: ({ value }) => `the current URL should be "${value}"`,
  },
  pt: {
    keywords: { given: 'Dado', when: 'Quando', then: 'Entao', and: 'E', but: 'Mas' },
    featureHeader: 'Funcionalidade',
    backgroundHeader: 'Contexto',
    scenarioHeader: 'Cenario',
    [ActionType.NAVIGATE]: ({ value }) => `que eu acesso a pagina "${value}"`,
    navigateNamed: ({ label }) => `que eu acesso a pagina "${label}"`,
    clickSequence: () => 'eu clico nos seguintes elementos na ordem',
    clickSequenceColumn: 'elemento',
    [ActionType.CLICK]: ({ label }) => `eu clico em "${label}"`,
    [ActionType.FILL]: ({ label, value }) => `eu preencho "${label}" com "${value}"`,
    [ActionType.SELECT]: ({ label, value }) => `eu seleciono "${value}" em "${label}"`,
    [ActionType.CHECK]: ({ label }) => `eu marco "${label}"`,
    [ActionType.UNCHECK]: ({ label }) => `eu desmarco "${label}"`,
    [ActionType.PRESS]: ({ value }) => `eu pressiono "${value}"`,
    [ActionType.ASSERT_TEXT]: ({ value }) => `eu devo ver "${value}"`,
    [ActionType.ASSERT_VISIBLE]: ({ label }) => `o elemento "${label}" deve estar visivel`,
    [ActionType.ASSERT_URL]: ({ value }) => `a URL atual deve ser "${value}"`,
  },
});

/** @param {string} language */
function getPhrases(language) {
  return PHRASES[language] || PHRASES.en;
}

module.exports = { PHRASES, getPhrases };
