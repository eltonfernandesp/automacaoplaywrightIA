'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { RecordedAction } = require('../src/core/RecordedAction');
const { ActionType } = require('../src/core/ActionTypes');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { FeatureGenerator } = require('../src/generator/FeatureGenerator');
const { FeatureLocator } = require('../src/generator/FeatureLocator');
const { FeatureStepsGenerator } = require('../src/generator/FeatureStepsGenerator');
const { SkillApplication } = require('../src/app/SkillApplication');
const { loadConfig } = require('../src/infra/ConfigLoader');

const click = (label, selector) => new RecordedAction({ type: ActionType.CLICK, label, selector });
const read = (file) => fs.readFileSync(file, 'utf8');

const PRICES_FEATURE = [
  'Feature: DEMO - PRICES',
  '',
  '  @prices',
  '  Scenario: Consultar preco',
  '    Given I access the page "https://example.com"',
  '    When I click on "Pesquisar"',
  '',
].join('\r\n');

const PRICES_PAGE = [
  "const BasePage = require('./base/BasePage');",
  '',
  'class PricesPage extends BasePage {',
  '  async waitPriceDeleted() {',
  "    console.log('deleted');",
  '  }',
  '}',
  '',
  'module.exports = PricesPage;',
  '',
].join('\n');

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-skill-feature-'));
  const write = (relative, content) => {
    const file = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  write('tests/pages/base/BasePage.js', 'class BasePage {\n  constructor(page) {\n    this.page = page;\n  }\n}\nmodule.exports = BasePage;\n');
  write('tests/pages/PricesPage.js', PRICES_PAGE);
  write('tests/features/01_Login.feature', 'Feature: DEMO - Login\n\n  Scenario: Logar\n    Given I access the page "https://example.com"\n');
  write('tests/features/05_Prices.feature', PRICES_FEATURE);
  write('tests/features/13_NML_Management.feature', '# language: pt\nFuncionalidade: DEMO - NML Mesa de Controle\n\n  Cenario: Abrir\n    Dado que eu acesso a pagina "https://example.com"\n');
  write('tests/step_definitions/prices/prices-search.steps.js', "const { When } = require('@cucumber/cucumber');\n");
  write('tests/step_definitions/nml_management_steps.js', "const { When } = require('@cucumber/cucumber');\n\nWhen('algo existente', async function () {});\n");
  return { root, write };
}

function makeApp(root, actions) {
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false, start: () => ({ status: 'idle' }), status: () => ({ status: 'idle' }) },
  });
  app.store = { list: async () => actions };
  return app;
}

test('FeatureLocator encontra feature pelo cabecalho (sem acento/caixa) e pelo nome do arquivo', () => {
  const { root } = makeProject();
  const locator = new FeatureLocator({ projectRoot: root, featureDirs: ['tests/features'], stepDirs: ['tests/step_definitions'] });

  const byHeader = locator.find('demo - prices');
  assert.strictEqual(byHeader.file, path.join(root, 'tests', 'features', '05_Prices.feature'));
  assert.strictEqual(byHeader.baseName, 'Prices');
  assert.strictEqual(locator.find('Prices').file, byHeader.file);
  assert.strictEqual(locator.find('05_Prices').file, byHeader.file);
  assert.strictEqual(locator.find('DEMO - NML Mesa de Controle').language, 'pt');
  assert.strictEqual(locator.find('Inexistente'), null);

  assert.deepStrictEqual(locator.stepsFileFor('NML_Management', path.join(root, 'tests', 'step_definitions')), {
    file: path.join(root, 'tests', 'step_definitions', 'nml_management_steps.js'),
    exists: true,
  });
  assert.deepStrictEqual(locator.stepsFileFor('Prices', path.join(root, 'tests', 'step_definitions')), {
    file: path.join(root, 'tests', 'step_definitions', 'prices', 'prices.steps.js'),
    exists: false,
  });
  assert.strictEqual(
    locator.newFeatureFile(path.join(root, 'tests', 'features'), 'Cadastro de Fornecedor'),
    path.join(root, 'tests', 'features', '14_Cadastro_de_Fornecedor.feature')
  );
});

test('feature existente: cenario adicionado ao final, Page e steps com o nome da feature reaproveitados', async () => {
  const { root } = makeProject();
  const app = makeApp(root, [click('Excluir', '#excluir'), click('Confirmar', '#confirmar')]);
  const featureFile = path.join(root, 'tests', 'features', '05_Prices.feature');

  const lookup = app.lookupFeature({ featureName: 'DEMO - PRICES', scenarioName: 'Excluir preco' });
  assert.strictEqual(lookup.exists, true);
  assert.strictEqual(lookup.featureFile, 'tests/features/05_Prices.feature');
  assert.strictEqual(lookup.pageFile, 'tests/pages/PricesPage.js');
  assert.strictEqual(lookup.pageExists, true);
  assert.strictEqual(lookup.stepsFile, 'tests/step_definitions/prices/prices.steps.js');

  const result = await app.generate({ featureName: 'DEMO - PRICES', scenarioName: 'Excluir preco', tags: '@delete', generateSpec: false });

  const feature = read(featureFile);
  assert.ok(feature.startsWith(PRICES_FEATURE.trimEnd()), 'conteudo existente preservado');
  assert.match(feature, /\r\n\r\n  @delete\r\n  Scenario: Excluir preco\r\n    When I click on "Excluir"\r\n/);
  assert.strictEqual(result.featureExisted, true);
  assert.strictEqual(result.featureFile, featureFile);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'tests', 'features')).sort(), ['01_Login.feature', '05_Prices.feature', '13_NML_Management.feature']);

  const page = read(path.join(root, 'tests', 'pages', 'PricesPage.js'));
  assert.strictEqual(result.pageFile, path.join(root, 'tests', 'pages', 'PricesPage.js'));
  assert.ok(page.includes("console.log('deleted');"));
  assert.match(page, /class PricesPage extends BasePage \{\n  static selectors = \{\n    'Excluir': \{ selector: '#excluir', frames: \[\] \},\n    'Confirmar'/);
  assert.ok(!fs.readdirSync(path.join(root, 'tests', 'pages')).some((file) => /Recorded|DemoPrices/.test(file)));

  const stepsFile = path.join(root, 'tests', 'step_definitions', 'prices', 'prices.steps.js');
  assert.strictEqual(result.featureStepsFile, stepsFile);
  assert.match(read(stepsFile), /const PricesPage = require\('\.\.\/\.\.\/pages\/PricesPage'\);/);
  assert.strictEqual(app.lastGeneration.artifacts.featurePrefix, PRICES_FEATURE);
  assert.strictEqual(app.lastGeneration.artifacts.keepPage, true);

  const pageBefore = read(path.join(root, 'tests', 'pages', 'PricesPage.js'));
  await assert.rejects(
    app.generate({ featureName: 'Prices', scenarioName: 'excluir PRECO', generateSpec: false }),
    /ja existe em tests\/features\/05_Prices\.feature/
  );
  assert.strictEqual(read(path.join(root, 'tests', 'pages', 'PricesPage.js')), pageBefore, 'nada e gravado quando o cenario ja existe');
});

test('feature existente em portugues usa o idioma da feature e reaproveita o arquivo de steps existente', async () => {
  const { root } = makeProject();
  const app = makeApp(root, [click('Salvar', '#salvar')]);
  const stepsFile = path.join(root, 'tests', 'step_definitions', 'nml_management_steps.js');
  const stepsBefore = read(stepsFile);

  const result = await app.generate({ featureName: 'NML Management', scenarioName: 'Salvar programa', language: 'en', generateSpec: false });

  assert.strictEqual(result.target.languageChanged, true);
  assert.match(read(result.featureFile), /  Cenario: Salvar programa\n    Quando eu clico em "Salvar"\n$/);
  assert.strictEqual(result.featureStepsFile, stepsFile);
  assert.strictEqual(read(stepsFile), stepsBefore, 'sem steps pendentes o arquivo existente nao e alterado');
  assert.strictEqual(result.pageFile, path.join(root, 'tests', 'pages', 'NmlManagementPage.js'));
});

test('feature nova segue a convencao de nomes e cria feature, Page e steps com o mesmo nome', async () => {
  const { root } = makeProject();
  const app = makeApp(root, [click('Novo', '#novo')]);

  const result = await app.generate({ featureName: 'Cadastro de Fornecedor', scenarioName: 'Criar', generateSpec: false });

  assert.strictEqual(result.featureExisted, false);
  assert.strictEqual(result.featureFile, path.join(root, 'tests', 'features', '14_Cadastro_de_Fornecedor.feature'));
  assert.match(read(result.featureFile), /^Feature: Cadastro de Fornecedor\n\n  Scenario: Criar\n/);
  assert.strictEqual(result.pageFile, path.join(root, 'tests', 'pages', 'CadastroDeFornecedorPage.js'));
  assert.strictEqual(result.featureStepsFile, path.join(root, 'tests', 'step_definitions', 'cadastro_de_fornecedor_steps.js'));
  assert.match(read(result.featureStepsFile), /require\('\.\.\/pages\/CadastroDeFornecedorPage'\)/);
  assert.strictEqual(app.lastGeneration.artifacts.featurePrefix, '');
});

test('mergeIntoClass amplia static selectors existente sem alterar labels ja mapeados', () => {
  const content = [
    'class MenuPage {',
    '  static selectors = {',
    "    'Salvar': { selector: '#salvar-antigo', frames: [] },",
    '  };',
    '',
    '  async abrir() {}',
    '}',
    'module.exports = { MenuPage };',
    '',
  ].join('\r\n');
  const result = new PageObjectGenerator().mergeIntoClass(content, [click('Salvar', '#salvar'), click('Sair', '#sair')]);
  assert.deepStrictEqual(result.added, ['Sair']);
  assert.deepStrictEqual(result.kept, ['Salvar']);
  assert.ok(result.content.includes("'Salvar': { selector: '#salvar-antigo', frames: [] },\r\n    'Sair': { selector: '#sair', frames: [] },\r\n  };"));
  assert.strictEqual(new PageObjectGenerator().mergeIntoClass('module.exports = class X {};', [click('A', '#a')]), null);
  assert.strictEqual(new PageObjectGenerator().mergeIntoClass('class A {\n}\nclass B {\n}\nmodule.exports = A;', [click('A', '#a')]), null);
});

test('FeatureStepsGenerator cria stubs pendentes apenas para steps nao cobertos', () => {
  const generator = new FeatureStepsGenerator();
  const steps = [{ keyword: 'then', text: 'o total deve ser "10"' }];
  const definitions = generator.pendingDefinitions(steps, [
    { text: 'o total deve ser "10"', expression: 'o total deve ser {string}', pending: true },
    { text: 'eu clico em "A"', expression: 'eu clico em {string}', pending: false },
  ]);
  assert.deepStrictEqual(definitions, [{ keyword: 'Then', expression: 'o total deve ser {string}' }]);

  const created = generator.render({ existingContent: null, definitions, pageClass: 'XPage', pageImport: '../pages/XPage' });
  assert.match(created.content, /^'use strict';\n\nconst \{ Then \} = require\('@cucumber\/cucumber'\);\nconst XPage = require\('\.\.\/pages\/XPage'\);/);
  assert.match(created.content, /Then\('o total deve ser \{string\}', async function \(arg1\) \{\n  return 'pending';\n\}\);/);

  const again = generator.render({ existingContent: created.content, definitions, pageClass: 'XPage', pageImport: '../pages/XPage' });
  assert.deepStrictEqual(again.added, []);
  assert.strictEqual(again.content, created.content);
});

test('appendScenario respeita a indentacao do arquivo existente', () => {
  const existing = 'Feature: X\n    Scenario: A\n        Given algo\n';
  const content = new FeatureGenerator().appendScenario(existing, {
    steps: [{ displayKeyword: 'When', text: 'I click on "B"' }],
    scenarioName: 'B',
    tags: ['smoke'],
  });
  assert.strictEqual(content, 'Feature: X\n    Scenario: A\n        Given algo\n\n    @smoke\n    Scenario: B\n        When I click on "B"\n');
});

test('preview e geracao criam o mesmo Background de login, sem duplicar no cenario', async () => {
  const { root } = makeProject();
  const actions = [
    new RecordedAction({ type: 'navigate', value: 'https://example.com' }),
    new RecordedAction({ type: 'fill', label: 'E-mail', selector: '#email', value: 'qa@example.test' }),
    new RecordedAction({ type: 'click', label: 'Avan\u00e7ar', selector: '#next' }),
    new RecordedAction({ type: 'fill', label: 'Senha', selector: '#pass', inputType: 'password', value: '${ENV:QA_SKILL_PASSWORD}' }),
    click('Entrar', '#login'),
    click('Sim', '#yes'),
    click('Consultar', '#consultar'),
  ];
  const app = makeApp(root, actions);
  const meta = { featureName: 'Autenticacao Nova', scenarioName: 'Consultar', generateSpec: true };
  const preview = await app.preview(meta);
  const result = await app.generate(meta);
  assert.strictEqual(result.feature, preview.feature);
  assert.match(read(result.featureFile), /Background:\n    Given I access the "Example" page/);
  assert.match(result.feature, /And I fill "Senha" with "\$\{ENV:QA_SKILL_PASSWORD\}"/);
  assert.match(result.feature, /Scenario: Consultar\n    When I click on "Consultar"/);
  assert.doesNotMatch(result.feature.split('Scenario: Consultar')[1], /Senha|E-mail|Entrar/);
  assert.match(read(result.specFile), /QA_SKILL_PASSWORD/);
});

test('Background padrao encontrado em qualquer feature e copiado para features futuras', async () => {
  const { root, write } = makeProject();
  write('tests/support/env.js', "const FRONTEND_URL = 'https://example.test';\nfunction getFrontendUrl() {\n  return FRONTEND_URL;\n}\nmodule.exports = { getFrontendUrl };\n");
  write('tests/pages/base/UrlCatalog.js', new PageObjectGenerator().generateUrlCatalog([
    { name: 'Demo-frontend', accessor: 'getFrontendUrl' },
  ], '../../support/env').content);
  const background = [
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
  ].join('\n');
  write('tests/features/14_QualquerNome.feature', `Feature: Fonte futura\n\n${background}\n\n  Scenario: Existente\n    When algo\n`);
  const app = makeApp(root, [click('Consultar', '#consultar')]);
  const meta = { featureName: 'Feature Futura', scenarioName: 'Consultar' };
  const preview = await app.preview(meta);
  const result = await app.generate(meta);
  assert.strictEqual(result.feature, preview.feature);
  assert.ok(result.feature.includes(background));
  assert.strictEqual((result.feature.match(/Background:/g) || []).length, 1);
  const initial = read(result.featureFile);
  await app.generate({ ...meta, scenarioName: 'Consultar novamente' });
  assert.ok(read(result.featureFile).startsWith(initial.trimEnd()));
  assert.strictEqual((read(result.featureFile).match(/Background:/g) || []).length, 1);
});

test('Background existente com Frontend Dev ganha alias do env indireto sem alterar cenarios', async () => {
  const { root, write } = makeProject();
  const env = [
    "const FRONTEND_DEV_URL = 'https://desktop.example.test';",
    'const FRONTEND = {',
    '  dev: FRONTEND_DEV_URL,',
    '  maverick: FRONTEND_DEV_URL',
    '};',
    'function getHomeUrl() {',
    '  return FRONTEND.dev;',
    '}',
    'module.exports = { getHomeUrl };',
    '',
  ].join('\n');
  write('tests/support/env.js', env);
  const feature = 'Feature: Aliases\n\n  Background:\n    Given I access the "Frontend Dev" page\n\n  Scenario: Antigo\n    When algo\n';
  write('tests/features/14_Aliases.feature', feature);
  write('tests/pages/base/UrlCatalog.js', new PageObjectGenerator().generateUrlCatalog([
    { name: 'frontend-dev', accessor: 'getOrderUrl' },
  ], '../../support/env').content);
  const app = makeApp(root, [click('Consultar', '#consultar')]);
  const meta = { featureName: 'Aliases', scenarioName: 'Novo' };
  const preview = await app.preview(meta);
  const result = await app.generate(meta);
  assert.strictEqual(preview.feature, result.feature);
  assert.ok(result.feature.startsWith(feature.trimEnd()));
  const catalog = read(path.join(root, 'tests', 'pages', 'base', 'UrlCatalog.js'));
  assert.ok(catalog.includes("'Frontend Dev': () => env.getHomeUrl(),"));
  assert.ok(catalog.includes("'frontend-dev': () => env.getOrderUrl(),"), 'nao altera alias de outra aplicacao');
  assert.strictEqual(read(path.join(root, 'tests', 'support', 'env.js')), env);
});

test('alias desconhecido no Background bloqueia preview e geracao antes de criar artefatos', async () => {
  const { root, write } = makeProject();
  const feature = 'Feature: Alias ausente\n\n  Background:\n    Given I access the "Pagina inexistente" page\n\n  Scenario: Antigo\n    When algo\n';
  const file = write('tests/features/14_Alias.feature', feature);
  const app = makeApp(root, [click('Consultar', '#consultar')]);
  const meta = { featureName: 'Alias ausente', scenarioName: 'Novo' };
  await assert.rejects(app.preview(meta), /Pagina inexistente/);
  await assert.rejects(app.generate(meta), /Pagina inexistente/);
  assert.strictEqual(read(file), feature);
  assert.strictEqual(fs.existsSync(path.join(root, 'tests', 'pages', 'AliasPage.js')), false);
  assert.strictEqual(fs.existsSync(path.join(root, 'tests', 'pages', 'base', 'GeneratedPage.js')), false);
});

test('adicionar Background a feature existente protege o prefixo atualizado da revisao', async () => {
  const { root } = makeProject();
  const app = makeApp(root, [
    new RecordedAction({ type: 'navigate', value: 'https://example.com' }),
    new RecordedAction({ type: 'fill', label: 'Usuario', selector: '#user', value: 'qa@example.test' }),
    new RecordedAction({ type: 'fill', label: 'Senha', selector: '#password', inputType: 'password', value: '${ENV:QA_SKILL_PASSWORD}' }),
    click('Entrar', '#login'), click('Excluir', '#excluir'),
  ]);
  const result = await app.generate({ featureName: 'Prices', scenarioName: 'Excluir com login' });
  assert.ok(result.feature.startsWith(app.lastGeneration.artifacts.featurePrefix.trimEnd()));
  assert.match(app.lastGeneration.artifacts.featurePrefix, /Background:/);
  assert.match(result.feature, /@prices\r\n  Scenario: Consultar preco/);
  assert.match(result.feature, /Scenario: Excluir com login\r\n    When I click on "Excluir"/);
});
