'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { RecordedAction } = require('../src/core/RecordedAction');
const { ActionType } = require('../src/core/ActionTypes');
const { GherkinRuleEngine } = require('../src/mapper/GherkinRuleEngine');
const { FeatureGenerator } = require('../src/generator/FeatureGenerator');
const { StepDefinitionGenerator } = require('../src/generator/StepDefinitionGenerator');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { toCucumberExpression, expressionToRegExp, MAX_EXPRESSION_LENGTH } = require('../src/generator/StepExpression');

const action = (type, extra = {}) => new RecordedAction({ type, ...extra });

const emptyRepository = { findMatch: () => null, hasExpression: () => false };

test('expressoes opcionais existentes cobrem aliases sem gerar steps ambiguos', () => {
  const matcher = expressionToRegExp('I click( on) {string}');
  assert.ok(matcher.test('I click "Salvar"'));
  assert.ok(matcher.test('I click on "Salvar"'));
  assert.ok(!matcher.test('I click off "Salvar"'));
  assert.ok(expressionToRegExp('I click \\(on\\) {string}').test('I click (on) "Salvar"'));
  assert.ok(expressionToRegExp('I enter {int} / {float} as {word}').test('I enter -12 / 3.14 as value'));
  assert.ok(expressionToRegExp('{word}'.repeat(20)).test('a'.repeat(20)));
  assert.ok(!expressionToRegExp('{word}'.repeat(100)).test('a'.repeat(MAX_EXPRESSION_LENGTH)));
  assert.throws(() => expressionToRegExp('I click( on {string}'), /invalido|incompleto/);
  assert.throws(() => expressionToRegExp(`I click ${'x'.repeat(MAX_EXPRESSION_LENGTH)}`), /muito longa/);
  assert.throws(() => expressionToRegExp('I click \u0000'), /caracteres de controle/);
  assert.doesNotThrow(() => expressionToRegExp('I click (a+)+$ {string}'));
});

test('steps ausentes usam helper existente sem exigir imports novos no arquivo', async () => {
  const vm = require('vm');
  const { StepRepository } = require('../src/generator/StepRepository');
  const existing = "function pageObject(world) { return world.page; }\r\nmodule.exports.qa = true;\r\n";
  const generator = new StepDefinitionGenerator({
    stepRepository: emptyRepository,
    catalogImport: './SelectorCatalog',
    generatedPageImport: './GeneratedPage',
    urlCatalogImport: './UrlCatalog',
  });
  const result = generator.generate([], 'en', existing);
  assert.ok(result.content.startsWith(existing));
  const callbacks = new Map();
  const calls = [];
  const register = (expression, callback) => callbacks.set(expression, callback);
  const exports = { qa: false };
  vm.runInNewContext(result.content, {
    module: { exports },
    require: (name) => {
      if (name === '@cucumber/cucumber') return { Given: register, When: register, Then: register };
      if (name === './UrlCatalog') return { resolve: (name) => `url:${name}` };
      throw new Error(`Import inesperado: ${name}`);
    },
  });
  const world = { page: { goto: async (url) => calls.push(url), pressOnFocused: async (key) => calls.push(key) } };
  await callbacks.get('I access the {string} page').call(world, 'Home');
  await callbacks.get('I press {string}').call(world, 'Tab');
  assert.deepStrictEqual(calls, ['url:Home', 'Tab']);
  assert.strictEqual(exports.qa, true);
  assert.strictEqual(StepRepository.definitions(result.content).length, callbacks.size);
  assert.throws(() => generator.generate([], 'en', 'module.exports = {};'), /helper pageObject ausente/);
});

test('navegacao inicial vira Given e acoes viram When/And', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.NAVIGATE, { value: 'https://app.test', url: 'https://app.test' }),
    action(ActionType.CLICK, { label: 'Novo pedido', selector: '#novo' }),
    action(ActionType.CLICK, { label: 'Salvar', selector: '#salvar' }),
  ]);

  assert.deepStrictEqual(
    steps.map((step) => `${step.displayKeyword} ${step.text}`),
    ['Given I access the page "https://app.test"', 'When I click on "Novo pedido"', 'And I click on "Salvar"']
  );
});

test('validacoes viram Then', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.ASSERT_TEXT, { value: 'Pedido criado' }),
    action(ActionType.ASSERT_URL, { value: 'https://app.test/ok' }),
  ]);

  assert.strictEqual(steps[0].displayKeyword, 'Then');
  assert.strictEqual(steps[1].displayKeyword, 'And');
});

test('LoginRule agrupa usuario, senha e botao em um unico Given', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.FILL, { label: 'Usuario', selector: '#user', value: 'qa@example.test' }),
    action(ActionType.FILL, { label: 'Senha', selector: '#password', value: 'segredo', html: '<input type="password">' }),
    action(ActionType.CLICK, { label: 'Entrar', selector: '#login' }),
  ]);

  assert.strictEqual(steps.length, 1);
  assert.strictEqual(steps[0].displayKeyword, 'Given');
  assert.strictEqual(steps[0].text, 'I am authenticated "qa@example.test" "segredo"');
});

test('clique que apenas da foco antes de preencher e descartado', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.CLICK, { label: 'Codigo', selector: '#codigo' }),
    action(ActionType.FILL, { label: 'Codigo', selector: '#codigo', value: 'ABC' }),
  ]);

  assert.strictEqual(steps.length, 1);
  assert.strictEqual(steps[0].text, 'I fill "Codigo" with "ABC"');
});

test('preenchimentos consecutivos do mesmo campo e frame preservam apenas o valor final', () => {
  const { ActionNormalizer } = require('../src/mapper/ActionNormalizer');
  const fill = (value, frameChain = ['#frame']) => action(ActionType.FILL, {
    label: 'Código', selector: '#code', value, frameChain,
  });
  const click = action(ActionType.CLICK, { label: 'Buscar', selector: '#search', frameChain: ['#frame'] });
  const normalized = new ActionNormalizer().normalize([
    fill('TA'), fill('TAU'), click, fill('FRD'), fill('ABC', ['#other']),
  ]);
  assert.deepStrictEqual(normalized.map((item) => item.value), ['TAU', '', 'FRD', 'ABC']);
});

test('cliques e preenchimentos em frames diferentes nao sao considerados o mesmo alvo', () => {
  const { ActionNormalizer } = require('../src/mapper/ActionNormalizer');
  const actions = [
    action(ActionType.CLICK, { label: 'Código', selector: '#code', frameChain: ['#one'] }),
    action(ActionType.FILL, { label: 'Código', selector: '#code', value: 'TAU', frameChain: ['#two'] }),
    action(ActionType.CLICK, { label: 'Salvar', selector: '#save', frameChain: ['#one'] }),
    action(ActionType.CLICK, { label: 'Salvar', selector: '#save', frameChain: ['#two'] }),
  ];
  assert.deepStrictEqual(new ActionNormalizer().normalize(actions), actions);
});

test('navegacoes repetidas e redirects em cadeia viram um unico Given', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.NAVIGATE, { value: 'https://app.test/' }),
    action(ActionType.NAVIGATE, { value: 'https://app.test?x=1' }),
    action(ActionType.NAVIGATE, { value: 'https://app.test/home' }),
  ]);

  assert.strictEqual(steps.length, 1);
  assert.strictEqual(steps[0].text, 'I access the page "https://app.test/"');
});

test('idioma pt gera palavras-chave em portugues', () => {
  const steps = new GherkinRuleEngine().toSteps(
    [action(ActionType.CLICK, { label: 'Salvar', selector: '#s' })],
    { language: 'pt' }
  );
  assert.strictEqual(steps[0].displayKeyword, 'Quando');
  assert.strictEqual(steps[0].text, 'eu clico em "Salvar"');
});

test('FeatureGenerator monta o arquivo .feature completo', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.NAVIGATE, { value: 'https://app.test' }),
    action(ActionType.CLICK, { label: 'Salvar', selector: '#s' }),
  ]);

  const feature = new FeatureGenerator().generate({
    steps,
    featureName: 'Pedidos',
    scenarioName: 'Criar pedido',
    tags: ['Regression', '@Smoke'],
  });

  assert.match(feature, /Feature: Pedidos/);
  assert.match(feature, /@Regression @Smoke/);
  assert.match(feature, /Scenario: Criar pedido/);
  assert.match(feature, /Given I access the page "https:\/\/app.test"/);
});

test('expressao Cucumber e extraida e volta a casar com o texto original', () => {
  const { expression, args } = toCucumberExpression('I fill "Codigo" with "ABC"');
  assert.strictEqual(expression, 'I fill {string} with {string}');
  assert.deepStrictEqual(args, ['Codigo', 'ABC']);
  assert.ok(expressionToRegExp(expression).test('I fill "Outro" with "123"'));
});

test('steps ja existentes no projeto nao sao gerados novamente (DRY)', () => {
  const repository = {
    findMatch: (text) => (/^I click on/.test(text) ? { file: 'steps.js', expression: 'x' } : null),
  };
  const generator = new StepDefinitionGenerator({
    stepRepository: repository,
    catalogImport: '../../pages/generated/SelectorCatalog',
    generatedPageImport: '../../pages/generated/GeneratedPage',
  });

  const steps = new GherkinRuleEngine().toSteps([action(ActionType.CLICK, { label: 'Salvar', selector: '#s' })]);
  const result = generator.generate(steps, 'en');

  assert.strictEqual(result.required.length, 0);
  assert.strictEqual(result.reused.length, 1);
  assert.doesNotMatch(result.content, /I click on \{string\}/);
  assert.match(result.content, /I fill \{string\} with \{string\}/);
});

test('step definitions gerados importam o Page Object compartilhado', () => {
  const generator = new StepDefinitionGenerator({
    stepRepository: emptyRepository,
    catalogImport: '../../pages/generated/SelectorCatalog',
    generatedPageImport: '../../pages/generated/GeneratedPage',
  });
  const steps = new GherkinRuleEngine().toSteps([action(ActionType.CLICK, { label: 'Salvar', selector: '#s' })]);
  const result = generator.generate(steps, 'en');

  assert.match(result.content, /require\('..\/..\/pages\/generated\/GeneratedPage'\)/);
  assert.match(result.content, /class CatalogDrivenPage extends GeneratedPage/);
  assert.strictEqual(result.fileName, 'ui-generic.en.steps.js');
});

test('PageObjectGenerator mapeia seletores e resolve rotulos duplicados', () => {
  const generator = new PageObjectGenerator({ basePageImport: '../base/BasePage' });
  const map = generator.buildSelectorMap([
    action(ActionType.CLICK, { label: 'Salvar', selector: '#salvar' }),
    action(ActionType.CLICK, { label: 'Salvar', selector: '#salvar-2' }),
  ]);

  assert.deepStrictEqual([...map.keys()], ['Salvar', 'Salvar (2)']);
  assert.strictEqual(map.get('Salvar (2)').selector, '#salvar-2');
});

test('PageObjectGenerator gera classe com seletores e frames', () => {
  const generator = new PageObjectGenerator({ basePageImport: '../base/BasePage' });
  const { content, className } = generator.generatePageClass({
    name: 'Criar pedido',
    actions: [action(ActionType.CLICK, { label: 'Salvar', selector: '#s', frameChain: ['#demo'] })],
    baseUrl: 'https://app.test',
  });

  assert.strictEqual(className, 'CriarPedidoPage');
  assert.match(content, /'Salvar': \{ selector: '#s', frames: \['#demo'\] \}/);
  assert.match(content, /extends GeneratedPage/);
});

test('GeneratedPage reaproveita o BasePage do projeto quando existe', () => {
  const withBase = new PageObjectGenerator({ basePageImport: '../base/BasePage' }).generateBasePage();
  const withoutBase = new PageObjectGenerator().generateBasePage();

  assert.match(withBase.content, /class GeneratedPage extends ProjectBasePage/);
  assert.match(withoutBase.content, /class GeneratedPage \{/);
});

// ---------------------------------------------------------------- ajustes de feature

const os = require('node:os');
const fs = require('node:fs');
const nodePath = require('node:path');
const { LabelHumanizer } = require('../src/core/LabelHumanizer');
const { EnvUrlRegistry } = require('../src/generator/EnvUrlRegistry');

test('LabelHumanizer descarta rotulos tecnicos e preserva textos naturais', () => {
  assert.ok(LabelHumanizer.isTechnical('idSIButton9'));
  assert.ok(LabelHumanizer.isTechnical('btn_submit_01'));
  assert.ok(!LabelHumanizer.isTechnical('Entrar'));
  assert.ok(!LabelHumanizer.isTechnical('Numero do pedido'));
  assert.strictEqual(LabelHumanizer.best(['idSIButton9', 'Entrar'], 'botao'), 'Entrar');
  assert.strictEqual(LabelHumanizer.best(['Salvar pedido'], 'botao'), 'Salvar pedido');
});

test('a feature usa o nome da pagina e nunca a URL', () => {
  const registry = {
    resolve: () => ({ name: 'Demo', accessor: 'getDemoUrl', url: 'https://demo.test' }),
  };
  const steps = new GherkinRuleEngine({ urlResolver: registry }).toSteps([
    action(ActionType.NAVIGATE, { value: 'https://demo.test', url: 'https://demo.test' }),
    action(ActionType.FILL, { label: 'Placa', value: 'ABC1234', selector: '#placa' }),
  ]);

  const feature = new FeatureGenerator().generate({
    steps,
    featureName: 'Consulta',
    scenarioName: 'Consulta por placa',
  });

  assert.ok(feature.includes('Given I access the "Demo" page'));
  assert.ok(!/https?:\/\//.test(feature), 'a feature nao deve conter URLs');
});

test('cliques consecutivos viram um unico step com tabela', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.CLICK, { label: 'Menu', selector: '#menu' }),
    action(ActionType.CLICK, { label: 'Pedidos', selector: '#pedidos' }),
    action(ActionType.CLICK, { label: 'Novo', selector: '#novo' }),
  ]);

  assert.strictEqual(steps.length, 1);
  assert.strictEqual(steps[0].stepType, 'clickSequence');

  const feature = new FeatureGenerator().generate({
    steps,
    featureName: 'Navegacao',
    scenarioName: 'Menu',
  });

  assert.ok(feature.includes('When I click on the following elements in order'));
  assert.ok(feature.includes('| Pedidos'));
  assert.strictEqual((feature.match(/\bAnd\b/g) || []).length, 0);
});

test('cliques em controles de formulario interrompem sequencias e preenchimentos ficam separados', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.CLICK, { label: 'Menu', selector: '#menu', tagName: 'button', role: 'button' }),
    action(ActionType.CLICK, { label: 'Settings', selector: '#settings', tagName: 'a', role: 'link' }),
    action(ActionType.CLICK, { label: 'Countries', selector: '#countries', tagName: 'a', role: 'link' }),
    action(ActionType.CLICK, { label: 'Country code', selector: '#country-code', tagName: 'fsn-input-text' }),
    action(ActionType.FILL, { label: 'Country code', selector: '#country-code', tagName: 'fsn-input-text', value: 'BRT' }),
    action(ActionType.CLICK, { label: 'Currency', selector: '#currency', tagName: 'fsn-select' }),
    action(ActionType.CLICK, { label: 'Test currency', selector: '#test-currency', tagName: 'li', role: 'option' }),
    action(ActionType.CLICK, { label: 'Save', selector: '#save', tagName: 'button', role: 'button' }),
    action(ActionType.CLICK, { label: 'Back', selector: '#back', tagName: 'a', role: 'link' }),
    action(ActionType.CLICK, { label: 'Confirm', selector: '#confirm', tagName: 'button', role: 'button' }),
  ]);

  assert.deepEqual(
    steps.map(({ stepType, text }) => [stepType, text]),
    [
      ['clickSequence', 'I click on the following elements in order'],
      ['fill', 'I fill "Country code" with "BRT"'],
      ['click', 'I click on "Currency"'],
      ['click', 'I click on "Test currency"'],
      ['clickSequence', 'I click on the following elements in order'],
    ]
  );
  assert.deepEqual(steps[0].dataTable.rows, [['Menu'], ['Settings'], ['Countries']]);
  assert.deepEqual(steps[4].dataTable.rows, [['Save'], ['Back'], ['Confirm']]);
});

test('cliques duplicados consecutivos no mesmo elemento sao descartados', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.CLICK, { label: 'Salvar', selector: '#salvar' }),
    action(ActionType.CLICK, { label: 'Salvar', selector: '#salvar' }),
  ]);

  assert.strictEqual(steps.length, 1);
});

test('EnvUrlRegistry reutiliza URL existente e registra apenas a nova', () => {
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'qa-skill-env-'));
  const envFilePath = nodePath.join(dir, 'env.js');
  fs.writeFileSync(
    envFilePath,
    [
      "const DEMO = {",
      "  dev: 'https://demo-dev.test',",
      "};",
      '',
      'function getDemoUrl() {',
      '  return DEMO.dev;',
      '}',
      '',
      'module.exports = {',
      '  getDemoUrl,',
      '};',
      '',
    ].join('\n'),
    'utf8'
  );

  const registry = new EnvUrlRegistry({ envFilePath });
  const existing = registry.resolve('https://demo-dev.test/');
  assert.strictEqual(existing.accessor, 'getDemoUrl');
  assert.strictEqual(existing.isNew, false);

  const created = registry.resolve('https://portal.test/app', { register: true });
  assert.strictEqual(created.isNew, true);

  const updated = fs.readFileSync(envFilePath, 'utf8');
  assert.ok(updated.includes("'https://portal.test'"));
  assert.ok(updated.includes(`function ${created.accessor}(route = '/app')`));
  assert.ok(new RegExp(`module\\.exports[\\s\\S]*${created.accessor}`).test(updated));

  // idempotente: registrar de novo nao duplica
  new EnvUrlRegistry({ envFilePath }).resolve('https://portal.test/app', { register: true });
  const again = fs.readFileSync(envFilePath, 'utf8');
  assert.strictEqual(again.split(`function ${created.accessor}`).length - 1, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

// ------------------------------------------------- seguranca dos parametros da feature

const { GherkinValue } = require('../src/core/GherkinValue');

test('valores digitados com aspas continuam validos como parametro {string}', () => {
  const typed = 'Senha "forte" \\ 2014@@';
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.FILL, { label: 'Senha', value: typed, selector: '#pass' }),
  ]);

  const [step] = steps;
  const { expression, args } = toCucumberExpression(step.text);

  assert.strictEqual(expression, 'I fill {string} with {string}');
  assert.deepStrictEqual(args, ['Senha', typed], 'o valor digitado deve ser preservado');
  assert.ok(expressionToRegExp(expression).test(step.text), 'o step deve casar com a expressao');
});

test('quebras de linha e caracteres de controle nao quebram a linha do step', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.FILL, { label: 'Observacao', value: 'linha 1\nlinha 2\tfim', selector: '#obs' }),
  ]);

  assert.strictEqual(steps[0].text, 'I fill "Observacao" with "linha 1 linha 2 fim"');
  assert.strictEqual(steps[0].text.split('\n').length, 1);
});

test('celulas da tabela escapam o separador |', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.CLICK, { label: 'Menu | Config', selector: '#a' }),
    action(ActionType.CLICK, { label: 'Pedidos', selector: '#b' }),
    action(ActionType.CLICK, { label: 'Novo', selector: '#c' }),
  ]);

  const feature = new FeatureGenerator().generate({
    steps,
    featureName: 'F',
    scenarioName: 'S',
  });

  assert.ok(feature.includes('Menu \\| Config'));
  const tableLines = feature.split('\n').filter((line) => line.trim().startsWith('|'));
  tableLines.forEach((line) => {
    const columns = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/);
    assert.strictEqual(columns.length, 1, `celula invalida: ${line}`);
  });
});

test('rotulo nunca repete o texto digitado no campo', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.FILL, {
      labelCandidates: ['Insira a senha para qa-user@example.test', 'passwd'],
      value: 'PrimeiroAcesso2014@@',
      selector: '#pass',
      inputType: 'password',
    }),
  ]);

  assert.strictEqual(steps[0].text, 'I fill "Senha" with "PrimeiroAcesso2014@@"');
});

test('placeholder com dado de exemplo nao vira rotulo', () => {
  const steps = new GherkinRuleEngine().toSteps([
    action(ActionType.FILL, {
      labelCandidates: ['someone@example.com', 'loginfmt'],
      value: 'qa-user@example.test',
      selector: '#user',
      inputType: 'email',
    }),
  ]);

  assert.strictEqual(steps[0].text, 'I fill "E-mail" with "qa-user@example.test"');
});

test('GherkinValue preserva o valor no round-trip de escape', () => {
  for (const value of ['abc', 'a"b', 'a\\b', 'a|b', 'PrimeiroAcesso2014@@', '']) {
    assert.ok(GherkinValue.isSafe(value), `valor inseguro: ${value}`);
  }
});

test('nome de pagina ignora GUIDs e tokens opacos da URL', () => {
  assert.strictEqual(
    EnvUrlRegistry.nameFromUrl(
      'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/oauth2/authorize'
    ),
    'Login Microsoftonline Oauth2'
  );
});

test('navegacoes causadas por cliques nao viram steps', () => {
  const steps = new GherkinRuleEngine({
    urlResolver: { resolve: (url) => ({ name: url.includes('sso') ? 'Sso' : 'Portal', url }) },
  }).toSteps([
    action(ActionType.NAVIGATE, { value: 'https://portal.test', url: 'https://portal.test' }),
    action(ActionType.NAVIGATE, { value: 'https://sso.test', url: 'https://sso.test' }),
    action(ActionType.FILL, { label: 'Usuario', value: 'qa', selector: '#u' }),
    action(ActionType.NAVIGATE, { value: 'https://portal.test/home', url: 'https://portal.test/home' }),
  ]);

  const texts = steps.map((step) => `${step.displayKeyword} ${step.text}`);
  assert.deepStrictEqual(texts, [
    'Given I access the "Portal" page',
    'When I fill "Usuario" with "qa"',
  ]);
});
