'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { RecordedAction } = require('../src/core/RecordedAction');
const { ActionType } = require('../src/core/ActionTypes');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { LegacyLayoutMigrator } = require('../src/generator/LegacyLayoutMigrator');
const { SkillApplication } = require('../src/app/SkillApplication');
const { loadConfig } = require('../src/infra/ConfigLoader');
const { validatePathContainment } = require('../src/utils/path-validator');
const {
  createTempDirectory,
  createTestDirectory,
  createTestSymlink,
  readTestDirectory,
  readTestFile,
  removeTestDirectory,
  removeTempDirectory,
  renameTestPath,
  safeTestPath,
  testPathExists,
  writeTestFile,
} = require('./helpers/sandbox');

const action = (type, extra = {}) => new RecordedAction({ type, ...extra });
const click = (label, selector) => action(ActionType.CLICK, { label, selector });
const read = (file) => fs.readFileSync(file, 'utf8');

function makeTarget() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-skill-layout-'));
  const dir = (...parts) => {
    const full = path.join(root, ...parts);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  fs.writeFileSync(
    path.join(dir('tests', 'pages', 'base'), 'BasePage.js'),
    'class BasePage {\n  constructor(page) {\n    this.page = page;\n  }\n}\nmodule.exports = BasePage;\n'
  );
  fs.writeFileSync(
    path.join(dir('tests', 'pages'), 'SettingsPage.js'),
    "class SettingsPage {\n  async open() {\n    console.log('abrindo');\n  }\n}\nmodule.exports = SettingsPage;\n"
  );
  dir('tests', 'step_definitions');
  return root;
}

function makeApp(root, actions) {
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false, start: () => ({ status: 'idle' }), status: () => ({ status: 'idle' }) },
  });
  app.store = { list: async () => actions.current };
  return app;
}

/** Carrega o SelectorCatalog gerado em um processo isolado e devolve os labels. */
function catalogLabels(root) {
  const catalog = path.join(root, 'tests', 'pages', 'base', 'SelectorCatalog.js');
  const result = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify([...require(${JSON.stringify(catalog)}).entries.keys()]))`], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.strictEqual(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
}

test('gerar apenas cliques repetidamente preserva alias de URL usado por features anteriores', async (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const support = path.join(root, 'tests', 'support');
  fs.mkdirSync(support, { recursive: true });
  fs.writeFileSync(path.join(support, 'env.js'), [
    'const FRONTEND = {',
    "  dev: 'https://front.test',",
    "  maverick: 'https://maverick.test'",
    '};',
    "const MAVERICK_URL = 'https://maverick.test';",
    'function getHomeUrl() {',
    '  return FRONTEND.dev;',
    '}',
    "function getMaverickUrl(route = '/#/home') {",
    '  return MAVERICK_URL + route;',
    '}',
    'module.exports = { getHomeUrl, getMaverickUrl };',
  ].join('\n'));
  const catalogPath = path.join(root, 'tests', 'pages', 'base', 'UrlCatalog.js');
  const original = new PageObjectGenerator().generateUrlCatalog([
    { name: 'maverick---demo-frontend', accessor: 'getMaverickUrl' },
  ], '../../support/env').content;
  fs.writeFileSync(catalogPath, original);
  const features = path.join(root, 'tests', 'features');
  fs.mkdirSync(features, { recursive: true });
  const oldFeature = path.join(features, '01_Login.feature');
  const featureContent = 'Feature: Login\n  Scenario: Login\n    Given I access the "maverick---demo-frontend" page\n';
  fs.writeFileSync(oldFeature, featureContent);
  const app = makeApp(root, { current: [click('Salvar', '#salvar')] });

  for (const scenarioName of ['Primeiro', 'Segundo']) {
    await app.generate({ featureName: 'Outbound', scenarioName, generateSpec: false });
    delete require.cache[require.resolve(catalogPath)];
    const catalog = require(catalogPath);
    assert.strictEqual(catalog.resolve('maverick---demo-frontend'), 'https://maverick.test/#/home');
    assert.strictEqual(catalog.resolve('Frontend'), 'https://front.test');
    assert.strictEqual(read(oldFeature), featureContent);
    assert.strictEqual(read(catalogPath).split("'maverick---demo-frontend':").length - 1, 1);
  }
});

test('geracao bloqueia revisao VS Code ainda nao validada antes de escrever artefatos', async (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = makeApp(root, { current: [click('Salvar', '#salvar')] });
  app.reviewer.hasPendingValidation = true;
  await assert.rejects(app.generate({ featureName: 'Fluxo', scenarioName: 'Novo' }), /Valide a revisao pendente/);
  assert.ok(!fs.existsSync(path.join(root, 'tests', 'pages', 'FluxoPage.js')));
});

test('geracao bloqueia catalogo desconhecido sem sobrescrever arquivos ou criar a feature', async (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const support = path.join(root, 'tests', 'support');
  fs.mkdirSync(support, { recursive: true });
  fs.writeFileSync(path.join(support, 'env.js'), 'module.exports = {};\n');
  const catalogPath = path.join(root, 'tests', 'pages', 'base', 'UrlCatalog.js');
  const original = 'module.exports = customCatalog;\n';
  fs.writeFileSync(catalogPath, original);
  const app = makeApp(root, { current: [click('Salvar', '#salvar')] });
  await assert.rejects(app.generate({ featureName: 'Outbound', scenarioName: 'Novo' }), /UrlCatalog\.js nao atualizado/);
  assert.strictEqual(read(catalogPath), original);
  assert.ok(!fs.existsSync(path.join(root, 'tests', 'pages', 'OutboundPage.js')));
  assert.ok(!fs.existsSync(path.join(root, 'tests', 'features')));
});

test('limpar acoes limpa estado da geracao e revisao sem encerrar a gravacao', async (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const actions = { current: [click('Salvar', '#salvar')] };
  const app = makeApp(root, actions);
  app.store.clear = async () => { actions.current = []; };
  app.recorder.store = app.store;
  app.lastGeneration = { slug: 'anterior' };
  app.envChanges = [{ key: 'anterior' }];
  app.recorder.lastNavigationUrl = 'https://app.test';
  const browser = {};
  app.recorder.browser = browser;
  let resetOptions;
  app.reviewer.reset = async (options) => {
    resetOptions = options;
    app.reviewer.hasPendingValidation = false;
    return { status: 'idle' };
  };
  app.reviewer.hasPendingValidation = true;

  assert.deepEqual(await app.clearActions(), { status: 'idle' });
  assert.deepEqual(resetOptions, { projectRoot: root, sessionsDir: app.sessionsDir });
  assert.deepEqual(await app.listActions(), []);
  assert.equal(app.lastGeneration, null);
  assert.deepEqual(app.envChanges, []);
  assert.equal(app.recorder.lastNavigationUrl, '');
  assert.equal(app.recorder.browser, browser);
  assert.equal(app.isRecording, true);
  assert.throws(() => app.startReview(), /Gere os artefatos/);
});

test('limpeza aguarda capturas enfileiradas para nao reaparecerem acoes anteriores', async (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const actions = { current: [] };
  const app = makeApp(root, actions);
  app.store.clear = async () => { actions.current = []; };
  app.recorder.store = app.store;
  app.reviewer.reset = async () => ({ status: 'idle' });
  let finishCapture;
  app.recorder.queue = new Promise((resolve) => { finishCapture = resolve; }).then(() => {
    actions.current.push(click('Anterior', '#anterior'));
  });
  const clear = app.clearActions();
  finishCapture();
  await clear;
  assert.deepEqual(await app.listActions(), []);
});

test('geracao substitui catalogo antigo com import de Page removido e preserva BasePage gerado editado', async (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const support = path.join(root, 'tests', 'pages', 'base');
  const catalog = path.join(support, 'SelectorCatalog.js');
  const generatedPage = path.join(support, 'GeneratedPage.js');
  const original = new PageObjectGenerator({ basePageImport: './BasePage' }).generateBasePage().content;
  fs.writeFileSync(generatedPage, `${original}\nmodule.exports.extra = true;\n`);
  const edited = read(generatedPage);
  fs.writeFileSync(catalog, "module.exports = require('../CenarioGravadoPage');\n");
  const app = makeApp(root, { current: [click('Salvar', '#salvar')] });

  await app.generate({ featureName: 'Fluxo', scenarioName: 'Novo', generateSpec: false, copilotReview: false });

  assert.doesNotMatch(read(catalog), /CenarioGravadoPage/);
  assert.deepStrictEqual(catalogLabels(root), ['Salvar']);
  assert.strictEqual(read(generatedPage), edited);
});

test('catalogo descobre Pages atuais e reload remove Pages excluidos sem imports obsoletos', (t) => {
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pages = path.join(root, 'tests', 'pages');
  const catalog = path.join(pages, 'base', 'SelectorCatalog.js');
  fs.writeFileSync(catalog, new PageObjectGenerator().generateSelectorCatalog({ pagesDirImport: '..' }).content);
  const removed = path.join(pages, 'CenarioGravadoPage.js');
  fs.writeFileSync(removed, "module.exports = class CenarioGravadoPage { static selectors = { Antigo: { selector: '#antigo', frames: [] } }; };\n");
  fs.writeFileSync(path.join(pages, 'APage.js'), "module.exports = class APage { static selectors = { Login: { selector: '#primeiro', frames: [] } }; };\n");
  fs.writeFileSync(path.join(pages, 'ZPage.js'), "exports.ZPage = class ZPage { static selectors = { Login: { selector: '#segundo', frames: [] } }; };\n");
  fs.mkdirSync(path.join(pages, 'nested'));
  fs.writeFileSync(path.join(pages, 'nested', 'IgnoredPage.js'), "throw new Error('subpastas nao devem ser carregadas');\n");
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const catalog = require(${JSON.stringify(catalog)});
    assert.equal(catalog.resolve('Login').selector, '#primeiro');
    assert.equal(catalog.has('Antigo'), true);
    fs.unlinkSync(${JSON.stringify(removed)});
    fs.writeFileSync(${JSON.stringify(path.join(pages, 'NewPage.js'))},
      "module.exports = class NewPage { static selectors = { Novo: { selector: '#novo', frames: [] } }; };");
    catalog.reload();
    assert.equal(catalog.has('Antigo'), false);
    assert.equal(catalog.resolve('Novo').selector, '#novo');
    assert.throws(() => catalog.resolve('Antigo'), /Seletor nao encontrado/);
  `], { cwd: root, encoding: 'utf8' });
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(result.stderr, '');
  assert.deepStrictEqual(catalogLabels(root).sort(), ['Login', 'Novo']);
});

test('gravacao bloqueia gerador que tente remover Tab ou restringir alias existente', async (t) => {
  const { StepDefinitionGenerator } = require('../src/generator/StepDefinitionGenerator');
  const root = makeTarget();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const shared = path.join(root, 'tests', 'step_definitions', 'shared');
  fs.mkdirSync(shared, { recursive: true });
  const file = path.join(shared, 'ui-generic.en.steps.js');
  const original = "When('Tab', async function () {});\nWhen('I click( on) {string}', async function () {});\n";
  fs.writeFileSync(file, original);
  const generate = StepDefinitionGenerator.prototype.generate;
  t.after(() => { StepDefinitionGenerator.prototype.generate = generate; });
  StepDefinitionGenerator.prototype.generate = () => ({
    content: "When('I click on {string}', async function () {});", reused: [],
  });
  const app = makeApp(root, { current: [click('Salvar', '#salvar')] });
  await assert.rejects(app.generate({ featureName: 'Fluxo', scenarioName: 'Novo', copilotReview: false }),
    /Step existente removido ou alterado/);
  assert.equal(read(file), original);
  assert.ok(!fs.existsSync(path.join(root, 'tests', 'features', 'fluxo.feature')));
});

test('artefatos sao gerados junto do codigo existente, sem pastas generated, preservando o Page manual da feature', async () => {
  const root = makeTarget();
  const settingsOriginal = read(path.join(root, 'tests', 'pages', 'SettingsPage.js'));
  const actions = { current: [click('Salvar', '#salvar'), action(ActionType.FILL, { label: 'Nome', selector: '#nome', value: 'QA' })] };
  const app = makeApp(root, actions);

  const result = await app.generate({ scenarioName: 'Settings', generateSpec: false, copilotReview: false });

  const pages = path.join(root, 'tests', 'pages');
  const settings = read(path.join(pages, 'SettingsPage.js'));
  assert.strictEqual(result.pageFile, path.join(pages, 'SettingsPage.js'), 'Page com o nome da feature e reaproveitado');
  assert.ok(settings.includes("console.log('abrindo');"), 'codigo manual preservado');
  assert.strictEqual(settings.replace(/  static selectors = \{\n[\s\S]*?\n  \};\n\n/, ''), settingsOriginal);
  assert.ok(!fs.existsSync(path.join(pages, 'SettingsRecordedPage.js')));
  assert.strictEqual(result.featureFile, path.join(root, 'tests', 'features', 'settings.feature'));
  assert.strictEqual(result.featureStepsFile, path.join(root, 'tests', 'step_definitions', 'settings_steps.js'));
  assert.match(read(result.featureStepsFile), /require\('\.\.\/pages\/SettingsPage'\)/);
  assert.match(read(path.join(pages, 'base', 'GeneratedPage.js')), /require\('\.\/BasePage'\)/);
  assert.ok(fs.existsSync(path.join(root, 'tests', 'step_definitions', 'shared', 'ui-generic.en.steps.js')));
  assert.ok(!fs.existsSync(path.join(pages, 'generated')));
  assert.ok(!fs.existsSync(path.join(root, 'tests', 'step_definitions', 'generated')));
  assert.deepStrictEqual(catalogLabels(root).sort(), ['Nome', 'Salvar']);

  const steps = read(path.join(root, 'tests', 'step_definitions', 'shared', 'ui-generic.en.steps.js'));
  assert.match(steps, /require\('\.\.\/\.\.\/pages\/base\/SelectorCatalog'\)/);
  assert.match(steps, /require\('\.\.\/\.\.\/pages\/base\/GeneratedPage'\)/);
});

test('regravar o mesmo fluxo incorpora seletores no Page gerado; Page editado nunca e sobrescrito', async () => {
  const root = makeTarget();
  const actions = { current: [click('Salvar', '#salvar')] };
  const app = makeApp(root, actions);
  const pageFile = path.join(root, 'tests', 'pages', 'FluxoAPage.js');

  await app.generate({ featureName: 'Fluxo A', scenarioName: 'Cenario 1', generateSpec: false, copilotReview: false });
  actions.current = [click('Salvar', '#btn-salvar'), click('Cancelar', '#cancelar')];
  const second = await app.generate({ featureName: 'Fluxo A', scenarioName: 'Cenario 2', generateSpec: false, copilotReview: false });

  assert.strictEqual(second.pageFile, pageFile);
  const content = read(pageFile);
  assert.match(content, /'Salvar': \{ selector: '#salvar'/);
  assert.match(content, /'Salvar \(fluxo-a\)': \{ selector: '#btn-salvar'/);
  assert.match(content, /'Cancelar'/);

  fs.appendFileSync(pageFile, '\nmodule.exports.extra = true;\n');
  const edited = read(pageFile);
  actions.current = [click('Salvar', '#outro-salvar'), click('Excluir', '#excluir')];
  const third = await app.generate({ featureName: 'Fluxo A', scenarioName: 'Cenario 3', generateSpec: false, copilotReview: false });
  assert.strictEqual(third.pageFile, pageFile);
  const afterEdit = read(pageFile);
  assert.ok(afterEdit.includes('module.exports.extra = true;'), 'edicao do QA preservada');
  assert.match(afterEdit, /'Salvar': \{ selector: '#salvar'/, 'label existente nao e sobrescrito');
  assert.match(afterEdit, /'Excluir': \{ selector: '#excluir'/);
  assert.notStrictEqual(afterEdit, edited);

  fs.writeFileSync(pageFile, "module.exports = class FluxoAPage { static get selectors() { return {}; } };\n");
  const featureBefore = read(path.join(root, 'tests', 'features', 'fluxo-a.feature'));
  const pagesBefore = fs.readdirSync(path.dirname(pageFile)).sort();
  await assert.rejects(
    app.generate({ featureName: 'Fluxo A', scenarioName: 'Cenario 4', generateSpec: false, copilotReview: false }),
    /Page existente .*nao permite integrar seletores.*nenhum FlowPage sera criado/
  );
  assert.deepStrictEqual(fs.readdirSync(path.dirname(pageFile)).sort(), pagesBefore);
  assert.strictEqual(read(path.join(root, 'tests', 'features', 'fluxo-a.feature')), featureBefore);
  assert.strictEqual(read(pageFile), "module.exports = class FluxoAPage { static get selectors() { return {}; } };\n");

  const feature = read(path.join(root, 'tests', 'features', 'fluxo-a.feature'));
  assert.strictEqual(feature.match(/^Feature:/gm).length, 1);
  assert.deepStrictEqual(feature.match(/Scenario: .+/g), ['Scenario: Cenario 1', 'Scenario: Cenario 2', 'Scenario: Cenario 3']);
});

test('steps genericos: acrescenta somente ausentes preservando Tab, aliases e codigo do QA', async () => {
  const root = makeTarget();
  const actions = { current: [click('Salvar', '#salvar')] };
  const app = makeApp(root, actions);
  const stepsFile = path.join(root, 'tests', 'step_definitions', 'shared', 'ui-generic.en.steps.js');

  await app.generate({ featureName: 'Fluxo', scenarioName: 'C1', generateSpec: false, copilotReview: false });
  fs.writeFileSync(stepsFile, read(stepsFile).replace(
    "When('I click on {string}'", "When('I click( on) {string}'"
  ));
  fs.appendFileSync(stepsFile, "\nWhen('Tab', async function () { await pageObject(this).pressOnFocused('Tab'); });\nmodule.exports.qa = true;\n");
  const edited = read(stepsFile);

  const again = await app.generate({ featureName: 'Fluxo', scenarioName: 'C2', generateSpec: false, copilotReview: false });
  assert.strictEqual(read(stepsFile), edited, 'nada faltando: arquivo nao pode ser reescrito');
  assert.ok(!again.files.includes(stepsFile));

  fs.writeFileSync(stepsFile, edited.replace(
    /When\('I fill \{string\} with \{string\}', async function \(label, value\) \{[\s\S]*?\n\}\);\n\n/,
    ''
  ));
  const beforeAppend = read(stepsFile);
  actions.current = [click('Salvar', '#salvar'), action(ActionType.FILL, { label: 'Nome', selector: '#nome', value: 'QA' })];
  await app.generate({ featureName: 'Fluxo', scenarioName: 'C3', generateSpec: false, copilotReview: false });
  const regenerated = read(stepsFile);
  assert.ok(regenerated.startsWith(beforeAppend), 'todo o conteudo existente permanece intacto');
  assert.match(regenerated, /I click\( on\) \{string\}/);
  assert.match(regenerated, /I fill \{string\} with \{string\}/);
  assert.strictEqual(regenerated.match(/I click\( on\) \{string\}'/g).length, 1);
  assert.strictEqual(regenerated.match(/'Tab'/g).length, 2);
  assert.strictEqual(regenerated.match(/I fill \{string\} with \{string\}'/g).length, 1);
  assert.match(regenerated, /module.exports.qa = true/);
  const registered = new Map();
  const register = (expression, callback) => {
    assert.ok(!registered.has(expression), `Step duplicado: ${expression}`);
    registered.set(expression, callback);
  };
  require('vm').runInNewContext(regenerated, {
    module: { exports: {} },
    require: (name) => {
      if (name === '@cucumber/cucumber') return { Given: register, When: register, Then: register };
      if (name.endsWith('/GeneratedPage')) return class { constructor(page) { this.page = page; } };
      if (name.endsWith('/SelectorCatalog')) return {};
      throw new Error(`Import inesperado: ${name}`);
    },
  });
  const keys = [];
  await registered.get('Tab').call({ page: { keyboard: { press: async (key) => keys.push(key) } } });
  assert.deepStrictEqual(keys, ['Tab'], 'Tab atua no elemento focado');
  await app.generate({ featureName: 'Fluxo', scenarioName: 'C4', generateSpec: false, copilotReview: false });
  assert.strictEqual(read(stepsFile), regenerated, 'segunda geracao e idempotente');
});

test('layout antigo (pastas generated) e migrado automaticamente na proxima geracao', async () => {
  const root = makeTarget();
  const legacyPages = path.join(root, 'tests', 'pages', 'generated');
  const legacySteps = path.join(root, 'tests', 'step_definitions', 'generated');
  fs.mkdirSync(legacyPages, { recursive: true });
  fs.mkdirSync(legacySteps, { recursive: true });
  const generator = new PageObjectGenerator();
  fs.writeFileSync(path.join(legacyPages, 'GeneratedPage.js'), generator.generateBasePage().content);
  fs.writeFileSync(path.join(legacyPages, 'SelectorCatalog.js'), generator.generateSelectorCatalog().content);
  fs.writeFileSync(
    path.join(legacyPages, 'AntigoPage.js'),
    generator.generatePageClass({ name: 'Antigo', actions: [click('Buscar', '#buscar')] }).content
  );
  fs.writeFileSync(path.join(legacyPages, 'SettingsPage.js'), generator.generatePageClass({ name: 'Settings', actions: [click('Aplicar', '#aplicar')] }).content);
  fs.writeFileSync(path.join(legacySteps, 'ui-generic.en.steps.js'), '// Arquivo gerado pelo QA Skill Recorder.\n');

  const app = makeApp(root, { current: [click('Salvar', '#salvar')] });
  const result = await app.generate({ scenarioName: 'Novo', generateSpec: false, copilotReview: false });

  const pages = path.join(root, 'tests', 'pages');
  assert.ok(!fs.existsSync(legacyPages) && !fs.existsSync(legacySteps));
  assert.match(read(path.join(pages, 'AntigoPage.js')), /require\('\.\/base\/GeneratedPage'\)/);
  assert.match(read(path.join(pages, 'SettingsRecordedPage.js')), /'Aplicar'/, 'colisao com Page manual usa nome alternativo');
  assert.doesNotMatch(read(path.join(pages, 'SettingsPage.js')), /Aplicar/);
  assert.strictEqual(result.migration.moved.length, 2);
  assert.deepStrictEqual(catalogLabels(root).sort(), ['Aplicar', 'Buscar', 'Salvar']);
});

test('migracao preserva infraestrutura antiga se um arquivo manual ainda depende dela', () => {
  const root = makeTarget();
  const legacyPages = path.join(root, 'tests', 'pages', 'generated');
  fs.mkdirSync(legacyPages, { recursive: true });
  fs.writeFileSync(path.join(legacyPages, 'GeneratedPage.js'), new PageObjectGenerator().generateBasePage().content);
  fs.writeFileSync(path.join(legacyPages, 'ManualPage.js'), "const GeneratedPage = require('./GeneratedPage');\nmodule.exports = class ManualPage extends GeneratedPage {};\n");

  const result = new LegacyLayoutMigrator({
    projectRoot: root,
    pagesDir: path.join(root, 'tests', 'pages'),
    supportDir: path.join(root, 'tests', 'pages', 'base'),
    stepsDir: path.join(root, 'tests', 'step_definitions', 'shared'),
  }).migrate();

  assert.ok(fs.existsSync(path.join(legacyPages, 'GeneratedPage.js')));
  assert.ok(fs.existsSync(path.join(legacyPages, 'ManualPage.js')));
  assert.strictEqual(result.removed.length, 0);
  assert.strictEqual(result.kept.length, 2);
});

function migrationFixture(t) {
  const container = createTempDirectory();
  t.after(() => removeTempDirectory(container));
  const root = safeTestPath(container, 'project');
  const outside = safeTestPath(container, 'project-other');
  const legacy = safeTestPath(container, 'project', 'tests', 'pages', 'generated');
  createTestDirectory(container, legacy, { recursive: true });
  createTestDirectory(container, outside);
  const source = safeTestPath(container, 'project', 'tests', 'pages', 'generated', 'Login Page.js');
  writeTestFile(container, source, "// QA Skill Recorder\nconst Page = require('./GeneratedPage');\n");
  const deps = {
    projectRoot: root,
    pagesDir: path.join(root, 'tests', 'pages'),
    supportDir: path.join(root, 'tests', 'pages', 'base'),
    stepsDir: path.join(root, 'tests', 'step_definitions', 'shared'),
  };
  return { container, root, outside, legacy, source, deps };
}

test('migracao rejeita diretorios configurados fora da raiz antes de modificar arquivos', (t) => {
  const { container, outside, source, deps } = migrationFixture(t);
  const original = readTestFile(container, source, 'utf8');
  for (const key of ['pagesDir', 'supportDir', 'stepsDir']) {
    assert.throws(
      () => new LegacyLayoutMigrator({ ...deps, [key]: outside }).migrate(),
      /fora da raiz do projeto/
    );
    assert.strictEqual(readTestFile(container, source, 'utf8'), original);
    assert.deepStrictEqual(readTestDirectory(container, outside), []);
  }
});

test('migracao rejeita ancestral simbolico externo mesmo quando o destino ainda nao existe', (t) => {
  const { container, root, outside, source, deps } = migrationFixture(t);
  const linked = safeTestPath(container, 'project', 'linked');
  createTestSymlink(container, outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(
    () => new LegacyLayoutMigrator({ ...deps, pagesDir: path.join(linked, 'new-pages') }).migrate(),
    /Link de migracao fora da raiz/
  );
  assert.ok(testPathExists(container, source));
  assert.deepStrictEqual(readTestDirectory(container, outside), []);
});

test('migracao rejeita diretorio legado simbolico externo antes de remover arquivos', (t) => {
  const { container, outside, legacy, source, deps } = migrationFixture(t);
  renameTestPath(container, source, safeTestPath(container, 'project-other', 'Login Page.js'));
  removeTestDirectory(container, legacy);
  createTestSymlink(container, outside, legacy, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => new LegacyLayoutMigrator(deps).migrate(), /Link de migracao fora da raiz/);
  assert.ok(testPathExists(container, outside, 'Login Page.js'));
});

test('validacao de caminhos bloqueia escapes por links simbolicos', (t) => {
  const sandbox = createTempDirectory();
  t.after(() => removeTempDirectory(sandbox));
  const root = safeTestPath(sandbox, 'root');
  const outside = safeTestPath(sandbox, 'outside');
  createTestDirectory(sandbox, root);
  createTestDirectory(sandbox, outside);
  const link = safeTestPath(sandbox, 'root', 'linked');
  createTestSymlink(sandbox, outside, link, process.platform === 'win32' ? 'junction' : 'dir');

  assert.throws(
    () => validatePathContainment(root, path.join(link, 'secret.txt')),
    /simbolico|symbolic link/i
  );
  assert.throws(
    () => validatePathContainment(root, path.join('..', 'outside.txt')),
    /Path traversal blocked/
  );
  assert.strictEqual(
    validatePathContainment(root, path.join('safe', 'new-file.txt')),
    path.join(root, 'safe', 'new-file.txt')
  );
  assert.strictEqual(
    validatePathContainment(root, path.join(root, 'safe', 'absolute-file.txt')),
    path.join(root, 'safe', 'absolute-file.txt')
  );
});

test('migracao preserva nomes legitimos e arquivos existentes ao escolher destino', (t) => {
  const { container, source, deps } = migrationFixture(t);
  const existing = path.join(deps.pagesDir, 'Login Page.js');
  fs.writeFileSync(existing, '// arquivo manual\n');
  const result = new LegacyLayoutMigrator(deps).migrate();
  const target = path.join(deps.pagesDir, 'Login RecordedPage.js');
  assert.deepStrictEqual(result.moved, [{ from: source, to: target }]);
  assert.strictEqual(read(existing), '// arquivo manual\n');
  assert.match(read(target), /require\('\.\/base\/GeneratedPage'\)/);
  assert.ok(!testPathExists(container, source));
});

test('mergeIntoGenerated so atua em Page no formato gerado', () => {
  const generator = new PageObjectGenerator();
  const original = generator.generatePageClass({ name: 'Fluxo', actions: [click('A', '#a')], generatedPageImport: './base/GeneratedPage' }).content;
  const merged = generator.mergeIntoGenerated(original.replace(/\n/g, '\r\n'), [click('B', '#b')], './base/GeneratedPage');
  assert.match(merged, /'A': \{ selector: '#a'/);
  assert.match(merged, /'B': \{ selector: '#b'/);
  assert.strictEqual(generator.mergeIntoGenerated(`${original}// editado\n`, [click('B', '#b')], './base/GeneratedPage'), null);
  assert.strictEqual(generator.mergeIntoGenerated(original, [click('B', '#b')], './GeneratedPage'), null);
});
