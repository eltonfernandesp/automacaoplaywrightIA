'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BackgroundPlanner, readBackground } = require('../src/generator/BackgroundPlanner');
const { FeatureGenerator } = require('../src/generator/FeatureGenerator');
const { GherkinRuleEngine } = require('../src/mapper/GherkinRuleEngine');
const { RecordedAction } = require('../src/core/RecordedAction');
const { PlaywrightSpecGenerator } = require('../src/generator/PlaywrightSpecGenerator');

const action = (type, label = '', value = '', selector = `#${label}`) =>
  new RecordedAction({ type, label, value, selector });
const login = () => [
  action('navigate', '', 'https://example.test'),
  action('fill', 'E-mail', 'qa@example.test'),
  action('click', 'Avan\u00e7ar'),
  new RecordedAction({ type: 'fill', label: 'Senha', selector: '#pass', inputType: 'password', value: '${ENV:QA_SKILL_PASSWORD}' }),
  action('click', 'Entrar'),
  action('click', 'Sim'),
];
const SOURCE = [
  'Feature: Qualquer nome futuro',
  '',
  '  Background:',
  '    Given I access the "Demo-frontend" page',
  '    When I fill "E-mail" with "qa@example.test" I click on "Avan\u00e7ar"',
  '    And I fill "Senha" with "${ENV:QA_SKILL_PASSWORD}"',
  '    And I click on "Entrar" I click on "Sim"',
  '    Then validate field "Home"',
  '    When I click on the following elements in order',
  '      | element   |',
  '      | Portugu\u00eas |',
  '      | Salvar    |',
  '',
  '  @existing',
  '  Scenario: Existente',
  '    When I click on "Consultar"',
  '',
].join('\n');

function plan(actions, options = {}) {
  return new BackgroundPlanner().plan({
    actions, engine: new GherkinRuleEngine(), language: 'en',
    urlResolver: { resolve: () => ({ name: 'Demo-frontend' }) }, ...options,
  });
}

test('login capturado forma Background; Home e idioma continuam no cenario', () => {
  const flow = plan([...login(), action('assertVisible', 'Home'), action('click', 'Portugu\u00eas'), action('click', 'Salvar')]);
  const feature = new FeatureGenerator().generate({ ...flow, featureName: 'Nova', scenarioName: 'Consultar' });
  assert.match(feature, /Background:\n    Given I access the "Demo-frontend" page/);
  assert.match(feature, /And I fill "Senha" with "\$\{ENV:QA_SKILL_PASSWORD\}"/);
  assert.doesNotMatch(feature, /I am authenticated/);
  assert.equal(flow.backgroundSteps.length, 6);
  const scenario = feature.split('Scenario: Consultar')[1];
  assert.match(scenario, /Then the element "Home" should be visible/);
  assert.match(scenario, /I click on "Portugu\u00eas"/);
  assert.doesNotMatch(scenario, /E-mail|Senha|Entrar|Sim|I access/);
  assert.equal(flow.actions[3].value, '${ENV:QA_SKILL_PASSWORD}');
});

test('login de formulario adjacente e envio por Enter nao viram step composto', () => {
  const actions = login();
  actions.splice(2, 1);
  actions.splice(3, 2, action('press', '', 'Enter'), action('click', 'Consultar'));
  const flow = plan(actions);
  assert.match(flow.background, /And I fill "Senha" with "\$\{ENV:QA_SKILL_PASSWORD\}"/);
  assert.match(flow.background, /I press "Enter"/);
  assert.equal(flow.steps[0].text, 'I click on "Consultar"');
});

test('credenciais capturadas sem envio tambem formam Background sem inventar confirmacao', () => {
  const flow = plan([...login().slice(0, 4), action('click', 'Consultar')]);
  assert.match(flow.background, /I fill "Senha" with "\$\{ENV:QA_SKILL_PASSWORD\}"/);
  assert.doesNotMatch(flow.background, /Entrar|Sim/);
  assert.equal(flow.steps[0].text, 'I click on "Consultar"');
});

test('Background existente e preservado sem duplicar login ou navegacao', () => {
  const flow = plan([...login(), action('click', 'Novo')], { content: SOURCE });
  assert.equal(flow.background, '');
  assert.equal(flow.steps.length, 1);
  const feature = new FeatureGenerator().appendScenario(SOURCE, { steps: flow.steps, scenarioName: 'Novo' });
  assert.ok(feature.startsWith(SOURCE.trimEnd()));
  assert.equal((feature.match(/Background:/g) || []).length, 1);
  assert.equal((feature.match(/I fill "Senha"/g) || []).length, 1);
});

test('fallback busca o bloco completo em qualquer feature, inclusive para destinos novos', () => {
  const flow = plan([action('navigate', '', 'https://example.test'), action('click', 'Novo')], {
    features: [{ language: 'en', content: SOURCE }],
  });
  assert.equal(flow.background, readBackground(SOURCE));
  assert.equal(flow.backgroundSteps.length, 6);
  assert.equal(flow.steps.length, 1);
  assert.equal(flow.requiresBackground, true);
  const feature = new FeatureGenerator().generate({ ...flow, featureName: 'Nova', scenarioName: 'Novo' });
  assert.match(feature, /Then validate field "Home"/);
  assert.match(feature, /\| Portugu\u00eas \|/);
  assert.doesNotMatch(feature, /@existing|Scenario: Existente/);
});

test('padroes equivalentes com CRLF e indentacao distinta nao sao ambiguos', () => {
  const flow = plan([action('click', 'Novo')], {
    features: [
      { language: 'en', content: SOURCE },
      { language: 'en', content: SOURCE.replace(/^  /gm, '    ').replace(/\n/g, '\r\n') },
    ],
  });
  assert.equal(flow.background, readBackground(SOURCE));
});

test('padroes divergentes bloqueiam a geracao em vez de escolher credenciais arbitrarias', () => {
  assert.throws(() => plan([action('click', 'Novo')], {
    features: [
      { language: 'en', content: SOURCE },
      { language: 'en', content: SOURCE.replace('qa@example.test', 'other@example.test') },
    ],
  }), /Mais de um Background/);
});

test('projetos sem padrao Demo e formularios sem login mantem o fluxo capturado', () => {
  const actions = [action('navigate', '', 'https://example.test'), action('fill', 'Nome', 'QA'), action('click', 'Salvar')];
  const flow = plan(actions);
  assert.equal(flow.background, '');
  assert.equal(flow.steps.length, 3);
  assert.equal(flow.steps[0].displayKeyword, 'Given');
});

test('senha isolada ou login depois de acoes de negocio nao sao movidos', () => {
  assert.equal(plan([login()[3], action('click', 'Entrar')]).background, '');
  assert.equal(plan([action('click', 'Novo'), ...login()]).background, '');
});

test('login sem acesso inicial exige navegacao ou Background existente', () => {
  assert.throws(() => plan(login().slice(1)), /sem navegacao inicial/);
  assert.equal(plan([...login().slice(1), action('click', 'Novo')], { content: SOURCE }).steps.length, 1);
});

test('idioma pt usa Contexto e nao importa um Background ingles', () => {
  const flow = plan([...login(), action('click', 'Novo')], { language: 'pt' });
  const feature = new FeatureGenerator().generate({ ...flow, language: 'pt', featureName: 'Nova', scenarioName: 'Novo' });
  assert.match(feature, /Contexto:\n    Dado que eu acesso/);
  assert.match(feature, /E eu preencho "Senha" com "\$\{ENV:QA_SKILL_PASSWORD\}"/);
  assert.equal(plan([action('click', 'Novo')], { language: 'pt', features: [{ language: 'en', content: SOURCE }] }).background, '');
});

test('insercao em feature existente preserva tags, CRLF e indentacao', () => {
  const content = 'Feature: Nova\r\n\r\n    @tag\r\n    Scenario: Existente\r\n        When algo\r\n';
  const updated = new FeatureGenerator().addBackground(content, '  Given preparo');
  assert.ok(updated.includes('    Background:\r\n      Given preparo\r\n\r\n    @tag\r\n    Scenario: Existente'));
  assert.ok(updated.endsWith('        When algo\r\n'));
});

test('Background restrito a Rule nao e reutilizado como precondicao global', () => {
  assert.equal(readBackground('Feature: X\n  Rule: Regra\n    Background:\n      Given algo\n'), null);
});

test('spec opcional sinaliza Background reutilizado como precondicao pendente', () => {
  const spec = new PlaywrightSpecGenerator({ catalogImport: './Catalog', generatedPageImport: './Page' }).generate({
    scenarioName: 'Novo', actions: [action('navigate', '', 'https://example.test'), action('click', 'Novo')],
    requiresBackground: true,
  });
  assert.match(spec.content, /test\.fixme\(true/);
});
