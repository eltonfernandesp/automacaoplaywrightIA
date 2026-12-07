'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { ActionType } = require('../src/core/ActionTypes');
const { RecordedAction } = require('../src/core/RecordedAction');
const { ReuseAnalyzer } = require('../src/review/ReuseAnalyzer');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { PlaywrightSpecGenerator } = require('../src/generator/PlaywrightSpecGenerator');
const { SkillApplication } = require('../src/app/SkillApplication');
const { loadConfig } = require('../src/infra/ConfigLoader');
const { FeatureLocator } = require('../src/generator/FeatureLocator');
const {
  createTempDirectory,
  createTestDirectory,
  readTestDirectory,
  readTestFile,
  removeTempDirectory,
  safeTestPath,
  testPathExists,
  writeTestFile,
} = require('./helpers/sandbox');

const action = (type, options = {}) => new RecordedAction({ type, ...options });
const click = (label, selector, frameChain = []) => action(ActionType.CLICK, { label, selector, frameChain });

function project(t) {
  const root = createTempDirectory();
  t.after(() => removeTempDirectory(root));
  const write = (relative, content) => {
    const file = safeTestPath(root, relative);
    createTestDirectory(root, path.dirname(file), { recursive: true });
    writeTestFile(root, file, content);
    return file;
  };
  return { root, write };
}

test('nomes dos specs descrevem feature/cenario sem usar o nome generico da gravacao', () => {
  assert.equal(PlaywrightSpecGenerator.fileName('Outbound', 'Item reversal'), 'outbound-item-reversal.spec.js');
  assert.equal(PlaywrightSpecGenerator.fileName('Outbound', 'Cenario gravado'), 'outbound.spec.js');
  assert.equal(PlaywrightSpecGenerator.fileName('Outbound', 'Outbound item reversal'), 'outbound-item-reversal.spec.js');
  assert.equal(PlaywrightSpecGenerator.fileName('Separação', 'Reversão do item'), 'separacao-reversao-do-item.spec.js');
  assert.throws(() => PlaywrightSpecGenerator.fileName('', 'Cenario gravado'), /nome descritivo/);
  assert.throws(() => PlaywrightSpecGenerator.fileName('Cenario gravado', 'Cenario gravado'), /nome descritivo/);
  assert.equal(loadConfig({ output: { specDir: 'tests\\specs\\recorded' } }).output.specDir, 'tests/specs');
  assert.equal(loadConfig({ output: { specDir: 'tests/custom-specs' } }).output.specDir, 'tests/custom-specs');
});

test('mantem nomes de Page validos que ja terminam em Page', async (t) => {
  const { root } = project(t);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Detalhes', '#details')] };

  const result = await app.generate({ featureName: 'Page', scenarioName: 'Page', generateSpec: false });

  assert.equal(result.pageFile, safeTestPath(root, 'tests', 'pages', 'Page.js'));
});

test('merge preserva constantes, spreads, metodos e logs sem gerar Page provisorio', () => {
  const source = [
    "const RELEASE_SELECTOR = '#release';",
    'class OutboundPage extends GeneratedPage {',
    '  static selectors = {',
    '    ...LoginPage.authenticationSelectors,',
    "    'Iniciar Release': { selector: RELEASE_SELECTOR, frames: [] },",
    "    'Confirmar': OtherPage.selectors['Sim'],",
    "    'Codigo': { selector: '#code', frames: [], typingDelayMs: 100 },",
    '  };',
    "  async open() { console.log('open'); }",
    '}',
    'module.exports = OutboundPage;',
  ].join('\r\n');
  const result = new PageObjectGenerator().mergeIntoClass(source, [click('Remover item', '#remove')]);
  assert.deepEqual(result.added, ['Remover item']);
  assert.equal(result.content.replace("    'Remover item': { selector: '#remove', frames: [] },\r\n", ''), source);
  assert.doesNotThrow(() => new vm.Script(result.content));
});

test('merge preserva typingDelayMs e labels existentes em geracoes sucessivas', () => {
  const source = [
    'class SettingsPage extends BasePage {',
    '  static selectors = {',
    "    'Codigo': { selector: '#code', frames: ['#frame'], typingDelayMs: 100 },",
    '  };',
    '}',
    'module.exports = SettingsPage;',
  ].join('\n');
  const generator = new PageObjectGenerator();
  const first = generator.mergeIntoClass(source, [click('Codigo', '#other'), click('Process Execution', '#processExec-id')]);
  assert.deepEqual(first.kept, ['Codigo']);
  assert.deepEqual(first.added, ['Process Execution']);
  assert.equal(first.content.replace("    'Process Execution': { selector: '#processExec-id', frames: [] },\n", ''), source);
  const second = generator.mergeIntoClass(first.content, [click('Process Execution', '#processExec-id')]);
  assert.deepEqual(second.added, []);
  assert.equal(second.content, first.content);
});

test('reuso respeita ordem do catalogo, conflitos, frames e acoes repetidas', (t) => {
  const { root, write } = project(t);
  const generator = new PageObjectGenerator();
  const page = (name, actions) => generator.generatePageClass({ name, actions }).content;
  write('tests\\pages\\AFirstPage.js', page('AFirst', [click('Buscar', '#search')]));
  write('tests\\pages\\ZLastPage.js', page('ZLast', [click('Buscar', '#other'), click('Buscar no frame', '#search', ['#frame'])]));
  const result = new ReuseAnalyzer({ pagesDir: path.join(root, 'tests', 'pages') }).resolveActions([
    click('Pesquisar', '#search'),
    click('Buscar', '#other'),
    click('Buscar', '#search', ['#frame']),
    click('Buscar', '#new'),
    click('Buscar', '#new'),
  ], 'Outbound');
  assert.deepEqual(result.actions.map((item) => item.friendlyName), [
    'Buscar', 'Buscar (Outbound)', 'Buscar no frame', 'Buscar (Outbound) (2)', 'Buscar (Outbound) (2)',
  ]);
  assert.deepEqual(result.added.map((item) => item.selector), ['#other', '#new']);
  assert.deepEqual(result.reused, ['Buscar', 'Buscar no frame']);
});

test('reuso preserva o label resolvido mesmo quando o valor preenchido faz parte dele', (t) => {
  const { root, write } = project(t);
  const generator = new PageObjectGenerator();
  write('tests\\pages\\SettingsPage.js', generator.generatePageClass({
    name: 'Settings',
    actions: [click('Código Divisão *', '#division')],
  }).content);
  const result = new ReuseAnalyzer({ pagesDir: path.join(root, 'tests', 'pages') }).resolveActions([
    action(ActionType.FILL, { label: 'Campo', selector: '#division', value: 'Divisão' }),
  ], 'Settings');
  assert.equal(result.actions[0].friendlyName, 'Código Divisão *');
  assert.deepEqual(result.reused, ['Código Divisão *']);
  assert.match(new (require('../src/mapper/GherkinRuleEngine').GherkinRuleEngine)().toSteps(result.actions)[0].text,
    /^I fill "Código Divisão \*" with "Divisão"$/);
});

test('reuso reconhece constantes literais e seletores de autenticacao espalhados no proprio Page', (t) => {
  const { root, write } = project(t);
  write('tests\\pages\\LoginPage.js', [
    "const LOGIN_SELECTOR = '#login';",
    'class LoginPage {',
    '  static authenticationSelectors = {',
    "    'Sim': { selector: LOGIN_SELECTOR, frames: [] },",
    '  };',
    '  static selectors = {',
    '    ...this.authenticationSelectors,',
    "    'Home': { selector: '#home', frames: [] },",
    '  };',
    '}',
    'module.exports = LoginPage;',
  ].join('\n'));
  const result = new ReuseAnalyzer({ pagesDir: path.join(root, 'tests', 'pages') })
    .resolveActions([click('Manter conectado', '#login')], 'Outbound');
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.reused, ['Sim']);
  assert.equal(result.actions[0].friendlyName, 'Sim');
});

test('reuso nao confunde textos com espacos diferentes nem usa classes nao exportadas', (t) => {
  const { root, write } = project(t);
  const generator = new PageObjectGenerator();
  write('tests\\pages\\UnexportedPage.js', "class UnexportedPage {\n  static selectors = {\n    'Nao exportado': { selector: '#missing', frames: [] },\n  };\n}\n");
  write('tests\\pages\\TextPage.js', generator.generatePageClass({ name: 'Text', actions: [click('Texto', '[title=\"a  b\"]')] }).content);
  const result = new ReuseAnalyzer({ pagesDir: path.join(root, 'tests', 'pages') })
    .resolveActions([click('Novo texto', '[title=\"a b\"]'), click('Disponivel', '#missing')], 'Outbound');
  assert.equal(result.added.length, 2);
  assert.deepEqual(result.reused, []);
});

test('sem nome de feature ou cenario descritivo a geracao e bloqueada antes de criar artefatos', async (t) => {
  const { root } = project(t);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Remover', '#remove')] };
  await assert.rejects(app.generate(), /nome descritivo/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('geracao padrao mantem os dados na feature sem criar spec de apoio', async t => {
  const { root } = project(t);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  const email = 'qa@example.test';
  app.store = { list: async () => [
    action(ActionType.FILL, { label: 'E-mail', selector: '#email', value: email }),
  ] };
  const result = await app.generate({ featureName: 'Settings', scenarioName: 'Manage Status Type' });
  assert.match(fs.readFileSync(result.featureFile, 'utf8'), /I fill "E mail" with "qa@example\.test"/);
  assert.equal(result.specFile, '');
  assert.equal(app.lastGeneration.artifacts.specFile, '');
  assert.equal(fs.existsSync(path.join(root, 'tests', 'specs')), false);
  for (const file of result.files.filter(file => file.endsWith('.js'))) {
    assert.ok(!fs.readFileSync(file, 'utf8').includes(email), file);
  }
});

test('geracao sucessiva reutiliza Page com typingDelayMs e steps existentes sem novos arquivos', async t => {
  const { root, write } = project(t);
  const pageFile = write('tests\\pages\\SettingsPage.js', [
    'class SettingsPage {',
    '  static selectors = {',
    "    'Codigo': { selector: '#code', frames: [], typingDelayMs: 100 },",
    '  };',
    "  async open() { console.log('settings'); }",
    '}',
    'module.exports = SettingsPage;',
  ].join('\r\n'));
  const stepsFile = write('tests\\step_definitions\\core\\settings.steps.js', '// steps existentes\n');
  const original = fs.readFileSync(pageFile, 'utf8');
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Process Execution', '#processExec-id')] };
  const first = await app.generate({ featureName: 'Settings', scenarioName: 'Manage Process Execution' });
  assert.equal(first.pageFile, pageFile);
  assert.equal(first.featureStepsFile, stepsFile);
  assert.equal(fs.readFileSync(stepsFile, 'utf8'), '// steps existentes\n');
  assert.equal(fs.readFileSync(pageFile, 'utf8')
    .replace("    'Process Execution': { selector: '#processExec-id', frames: [] },\r\n", ''), original);
  const pagesBefore = fs.readdirSync(path.dirname(pageFile)).sort();
  const stepsBefore = fs.readdirSync(path.join(root, 'tests', 'step_definitions')).sort();
  const second = await app.generate({ featureName: 'Settings', scenarioName: 'Manage Process Execution Again' });
  assert.equal(second.pageFile, pageFile);
  assert.equal(second.pageMerge.created, false);
  assert.deepEqual(fs.readdirSync(path.dirname(pageFile)).sort(), pagesBefore);
  assert.deepEqual(fs.readdirSync(path.join(root, 'tests', 'step_definitions')).sort(), stepsBefore);
  assert.ok(!pagesBefore.some(name => /FlowPage/.test(name)));
});

test('Page nao editavel bloqueia geracao sem criar arquivos alternativos ou feature', async t => {
  const { root, write } = project(t);
  const original = 'module.exports = class SettingsPage { static get selectors() { return {}; } };\n';
  const pageFile = write('tests\\pages\\SettingsPage.js', original);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Process Execution', '#processExec-id')] };
  await assert.rejects(app.generate({ featureName: 'Settings', scenarioName: 'Manage Process Execution' }),
    /Ajuste o static selectors nesse arquivo.*nenhum FlowPage/);
  assert.equal(fs.readFileSync(pageFile, 'utf8'), original);
  assert.deepEqual(readTestDirectory(root, path.dirname(pageFile)), ['SettingsPage.js']);
  assert.equal(testPathExists(root, 'tests', 'features'), false);
  assert.equal(testPathExists(root, 'tests', 'step_definitions'), false);
});

test('geracao sem spec preserva specs existentes mesmo invalidos ou ambiguos', async t => {
  const { root, write } = project(t);
  const originals = [
    write('tests\\specs\\settings.spec.js', 'const broken = ;'),
    write('tests\\specs\\admin\\Settings.spec.js', '// manual'),
  ];
  const contents = originals.map(file => readTestFile(root, file, 'utf8'));
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Detalhes', '#details')] };
  for (const meta of [
    { scenarioName: 'Default' },
    { scenarioName: 'Disabled', generateSpec: false },
  ]) {
    const result = await app.generate({ featureName: 'Settings', ...meta });
    assert.equal(result.specFile, '');
    assert.ok(result.files.every(file => !file.endsWith('.spec.js')));
  }
  assert.deepEqual(originals.map(file => readTestFile(root, file, 'utf8')), contents);
  assert.deepEqual(readTestDirectory(root, 'tests', 'specs'), ['admin', 'settings.spec.js']);
});

test('geracao integra ao Page real e acrescenta ao spec existente sem criar sufixo', async (t) => {
  const { root, write } = project(t);
  const generator = new PageObjectGenerator();
  write('tests\\pages\\LoginPage.js', generator.generatePageClass({ name: 'Login', actions: [click('Sim', '#login')] }).content);
  const pageFile = write('tests\\pages\\OutboundPage.js', [
    "const GeneratedPage = require('./base/GeneratedPage');",
    "const RELEASE_SELECTOR = '#release';",
    'class OutboundPage extends GeneratedPage {',
    '  static selectors = {',
    "    'Iniciar Release': { selector: RELEASE_SELECTOR, frames: [] },",
    "    'Fechar notificacao': { selector: '#close', frames: [] },",
    '  };',
    "  async open() { console.log('open'); }",
    '}',
    'module.exports = OutboundPage;',
  ].join('\n'));
  const existingSpec = write('tests\\specs\\outbound-item-reversal.spec.js', '// manual');
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });

  app.store = { list: async () => [click('Sim', '#confirm'), click('Mensagem longa', '#close')] };
  const preview = await app.preview({ featureName: 'Outbound', scenarioName: 'Item reversal' });
  const result = await app.generate({ featureName: 'Outbound', scenarioName: 'Item reversal', generateSpec: true });
  assert.equal(result.feature, preview.feature);
  assert.equal(result.pageFile, pageFile);
  assert.equal(result.specFile, existingSpec);
  assert.ok(fs.readFileSync(existingSpec, 'utf8').startsWith('// manual\n'));
  assert.equal(testPathExists(root, 'tests', 'specs', 'outbound-item-reversal-2.spec.js'), false);
  assert.equal(testPathExists(root, 'tests', 'specs', 'recorded'), false);
  assert.equal(readTestDirectory(root, path.dirname(pageFile)).some((name) => /Recorded/.test(name)), false);
  const spec = readTestFile(root, result.specFile, 'utf8');
  const page = readTestFile(root, pageFile, 'utf8');
  assert.match(page, /'Sim \(outbound\)': \{ selector: '#confirm'/);
  assert.doesNotMatch(page, /Mensagem longa/);
  assert.match(spec, /ui\.clickOn\('Sim \(outbound\)'\)/);
  assert.match(spec, /ui\.clickOn\('Fechar notificacao'\)/);
  assert.match(spec, /test\.fixme\(true/);
  assert.doesNotMatch(spec, /page\.locator|waitFor\(|resolveFillValue|#confirm/);
  assert.equal(app.lastGeneration.artifacts.specFile, result.specFile);
  assert.deepEqual(app.lastGeneration.artifacts.reviewLabels, ['Sim (outbound)', 'Fechar notificacao']);
  assert.deepEqual(result.selectorReuse, ['Fechar notificacao']);
});

test('geracao reutiliza spec da feature em subpasta e preserva testes e imports relativos', async t => {
  const { root, write } = project(t);
  const original = [
    "const { test } = require('@playwright/test');",
    "test('Original', async () => {});",
    '',
  ].join('\r\n');
  const specFile = write('tests\\specs\\admin\\05_Settings.Spec.js', original);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Detalhes', '#details')] };
  for (const scenarioName of ['Division', 'Country']) {
    const result = await app.generate({ featureName: 'Settings', scenarioName, generateSpec: true });
    assert.equal(result.specFile, specFile);
  }
  const content = readTestFile(root, specFile, 'utf8');
  assert.ok(content.startsWith(original));
  assert.match(content, /test\.describe\('Division'/);
  assert.match(content, /test\.describe\('Country'/);
  assert.match(content, /require\('\.\.\/\.\.\/pages\/base\/GeneratedPage'\)/);
  assert.doesNotThrow(() => new vm.Script(content));
  assert.deepEqual(readTestDirectory(root, 'tests', 'specs'), ['admin']);
});

test('nova feature cria um unico spec e cenarios seguintes reutilizam o mesmo arquivo', async t => {
  const { root } = project(t);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Detalhes', '#details')] };
  const first = await app.generate({ featureName: 'Inventory', scenarioName: 'Create item', generateSpec: true });
  const second = await app.generate({ featureName: 'Inventory', scenarioName: 'View item', generateSpec: true });
  assert.equal(first.specFile, path.join(root, 'tests', 'specs', 'inventory.spec.js'));
  assert.equal(second.specFile, first.specFile);
  assert.deepEqual(readTestDirectory(root, path.dirname(first.specFile)), ['inventory.spec.js']);
});

test('localizacao prioriza feature, respeita contexto legado e bloqueia ambiguidades', t => {
  const { root, write } = project(t);
  const dir = safeTestPath(root, 'tests', 'specs');
  const locator = new FeatureLocator({ projectRoot: root });
  write('tests\\specs\\unrelated.spec.js', '// unrelated');
  const legacy = write('tests\\specs\\settings-country.spec.js', '// legacy');
  assert.equal(locator.specFileFor('Settings', dir, 'settings-division.spec.js'), legacy);
  const exactLegacy = write('tests\\specs\\settings-division.spec.js', '// exact legacy');
  assert.equal(locator.specFileFor('Settings', dir, 'settings-division.spec.js'), exactLegacy);
  assert.throws(() => locator.specFileFor('Settings', dir, 'settings-new.spec.js'), /Mais de um spec/);
  const feature = write('tests\\specs\\Settings.spec.js', '// feature');
  assert.equal(locator.specFileFor('Settings', dir, 'settings-division.spec.js'), feature);
  write('tests\\specs\\admin\\settings.spec.js', '// ambiguous feature');
  assert.throws(() => locator.specFileFor('Settings', dir, 'settings-division.spec.js'), /Mais de um spec/);
});

test('spec reutiliza metodos publicos para todos os tipos de acao e mantem valores e ordem', async () => {
  const calls = [];
  let callback;
  class SharedPage {
    constructor(page) { this.page = page; }
  }
  for (const method of ['goto', 'clickOn', 'fillIn', 'selectOption', 'setChecked', 'pressKey', 'expectVisible', 'expectText', 'expectUrl']) {
    SharedPage.prototype[method] = async (...args) => { calls.push([method, ...args]); };
  }
  const content = new PlaywrightSpecGenerator({
    catalogImport: './SelectorCatalog', generatedPageImport: './GeneratedPage', normalizer: null,
  }).generate({ featureName: 'Outbound', scenarioName: 'Reverter item', actions: [
    action(ActionType.NAVIGATE, { value: 'https://example.test' }),
    click('Detalhes', '#details'),
    action(ActionType.FILL, { label: 'Senha', selector: '#password', value: '${ENV:QA_SKILL_PASSWORD}' }),
    action(ActionType.SELECT, { label: 'Deposito', selector: '#warehouse', value: 'D8' }),
    action(ActionType.CHECK, { label: 'Item', selector: '#item' }),
    action(ActionType.UNCHECK, { label: 'Item', selector: '#item' }),
    action(ActionType.PRESS, { label: 'Item', selector: '#item', value: 'Tab' }),
    action(ActionType.ASSERT_VISIBLE, { label: 'Item', selector: '#item' }),
    action(ActionType.ASSERT_TEXT, { value: 'Removido' }),
    action(ActionType.ASSERT_URL, { value: 'https://example.test/done' }),
  ] }).content;
  vm.runInNewContext(content, {
    require: (name) => {
      if (name === '@playwright/test') return { test: (_name, fn) => { callback = fn; } };
      if (name === './GeneratedPage') return SharedPage;
      if (name === './SelectorCatalog') return { resolve: () => ({ selector: '#new', frames: [] }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  await callback({ page: {} });
  assert.deepEqual(calls, [
    ['goto', 'https://example.test'], ['clickOn', 'Detalhes'], ['fillIn', 'Senha', '${ENV:QA_SKILL_PASSWORD}'],
    ['selectOption', 'Deposito', 'D8'], ['setChecked', 'Item', true], ['setChecked', 'Item', false],
    ['pressKey', 'Item', 'Tab'], ['expectVisible', 'Item'], ['expectText', 'Removido'],
    ['expectUrl', 'https://example.test/done'],
  ]);
  assert.doesNotMatch(content, /test\.fixme|page\.locator|resolveFillValue/);
});

test('gravacao sem navegacao e marcada como pendente antes de solicitar fixtures do navegador', () => {
  const generator = new PlaywrightSpecGenerator({ catalogImport: './Catalog', generatedPageImport: './Base' });
  const { content } = generator.generate({ featureName: 'Outbound', scenarioName: 'Reverter item', actions: [click('Remover', '#remove')] });
  const calls = [];
  const register = (title) => calls.push(['test', title]);
  register.fixme = (condition, reason) => calls.push(['fixme', condition, reason]);
  vm.runInNewContext(content, {
    require: (name) => {
      if (name === '@playwright/test') return { test: register };
      if (name === './Base') return class {};
      if (name === './Catalog') return {};
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  assert.equal(calls[0][0], 'fixme');
  assert.equal(calls[0][1], true);
  assert.match(calls[0][2], /login, navegacao e massa/);
  assert.deepEqual(calls[1], ['test', 'Reverter item']);
});

test('merge preserva codigo manual, CRLF e isola imports, helpers e fixme em geracoes sucessivas', () => {
  const generator = new PlaywrightSpecGenerator({ catalogImport: './Catalog', generatedPageImport: './Base' });
  const original = [
    "'use strict';",
    "const { test } = require('@playwright/test');",
    'class RecordedFlowPage {}',
    "test('Manual', async () => {});",
    '',
  ].join('\r\n');
  let content = original;
  for (const scenarioName of ["Reversão d'item", 'Segundo fluxo']) {
    const generated = generator.generate({ featureName: 'Outbound', scenarioName, actions: [click('Detalhes', '#details')] });
    content = PlaywrightSpecGenerator.merge(content, generated.content, scenarioName);
  }
  assert.ok(content.startsWith(original));
  assert.doesNotMatch(content, /(?<!\r)\n/);
  const registrations = [];
  let scope = 'root';
  const register = title => registrations.push(['test', scope, title]);
  register.describe = (title, callback) => {
    const parent = scope;
    scope = title;
    callback();
    scope = parent;
  };
  register.fixme = condition => registrations.push(['fixme', scope, condition]);
  vm.runInNewContext(content, {
    require: name => {
      if (name === '@playwright/test') return { test: register };
      if (name === './Base') return class {};
      if (name === './Catalog') return {};
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  assert.deepEqual(registrations, [
    ['test', 'root', 'Manual'],
    ['fixme', "Reversão d'item", true],
    ['test', "Reversão d'item", "Reversão d'item"],
    ['fixme', 'Segundo fluxo', true],
    ['test', 'Segundo fluxo', 'Segundo fluxo'],
  ]);
});

test('spec existente invalido bloqueia a geracao sem alterar spec ou feature', async t => {
  const { root, write } = project(t);
  const existing = 'const broken = ;';
  const specFile = write('tests\\specs\\outbound.spec.js', existing);
  const app = new SkillApplication({
    config: loadConfig({ output: { projectRoot: root }, copilotReview: { enabled: false } }),
    reviewer: { isRunning: false },
  });
  app.store = { list: async () => [click('Detalhes', '#details')] };
  await assert.rejects(app.generate({ featureName: 'Outbound', scenarioName: 'Cenario gravado', generateSpec: true }), /integrar o cenario ao spec existente/);
  assert.equal(readTestFile(root, specFile, 'utf8'), existing);
  assert.equal(testPathExists(root, 'tests', 'features'), false);
  assert.deepEqual(readTestDirectory(root, path.dirname(specFile)), ['outbound.spec.js']);
});
