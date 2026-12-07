'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { EnvUrlRegistry } = require('../src/generator/EnvUrlRegistry');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const { CopilotPromptBuilder } = require('../src/review/CopilotPromptBuilder');
const { exportedNames } = require('../src/review/CopilotReviewService');
const { SkillApplication } = require('../src/app/SkillApplication');
const { loadConfig } = require('../src/infra/ConfigLoader');
const { RecordedAction } = require('../src/core/RecordedAction');
const {
  createTempDirectory,
  readTestFile,
  removeTempDirectory,
  safeTestPath,
  writeTestFile,
} = require('./helpers/sandbox');

const ENV_SOURCE = [
  "const ENV = (process.env.QA_SKILL_TARGET_ENV || 'dev').toLowerCase();",
  '',
  'const FRONTEND = {',
  "  dev: 'https://front-dev.example.test',",
  "  maverick: 'https://maverick---front-dev.example.test'",
  '};',
  '',
  'const PWA = {',
  "  dev: 'https://pwa-dev-111111111111.run.app',",
  "  qa: 'https://pwa-qa-222222222222.run.app'",
  '};',
  '',
  'function getHomeUrl() {',
  "  return ENV === 'maverick' ? FRONTEND.maverick : FRONTEND.dev;",
  '}',
  '',
  "function getPwaUrl(route = '') {",
  "  return `${ENV === 'qa' ? PWA.qa : PWA.dev}${route}`;",
  '}',
  '',
  'module.exports = {',
  '  getHomeUrl,',
  '  getPwaUrl',
  '};',
  '',
].join('\r\n');

function tempEnv(source = ENV_SOURCE) {
  const dir = createTempDirectory();
  const file = safeTestPath(dir, 'env.js');
  writeTestFile(dir, file, source, 'utf8');
  return { dir, file, cleanup: () => removeTempDirectory(dir) };
}

function loadEnv(file, targetEnv) {
  const previous = process.env.QA_SKILL_TARGET_ENV;
  if (targetEnv === undefined) delete process.env.QA_SKILL_TARGET_ENV;
  else process.env.QA_SKILL_TARGET_ENV = targetEnv;
  try {
    delete require.cache[require.resolve(file)];
    return require(file);
  } finally {
    if (previous === undefined) delete process.env.QA_SKILL_TARGET_ENV;
    else process.env.QA_SKILL_TARGET_ENV = previous;
  }
}

function loadCatalog(content, env) {
  const module = { exports: {} };
  vm.runInNewContext(content, {
    module,
    require(id) {
      assert.strictEqual(id, './env');
      return env;
    },
  });
  return module.exports;
}

test('constantes indiretas preservam aliases e escolhem getter do frontend, nunca Order', () => {
  const source = [
    "throw new Error('env.js nao deve ser executado pelo indexador');",
    "const FRONTEND_DEV_URL = 'https://desktop.example.test';",
    'const FRONTEND = {',
    '  dev: FRONTEND_DEV_URL,',
    '  maverick: FRONTEND_DEV_URL',
    '};',
    'const DEMO = {',
    '  dev: `${FRONTEND.dev}/`',
    '};',
    'const FRONTEND_ALIAS_URL = FRONTEND_DEV_URL;',
    'const ORDER = {',
    "  dev: 'https://orders.example.test'",
    '};',
    'function getHomeUrl() {',
    '  return FRONTEND.dev;',
    '}',
    'function getDemoUrl() {',
    '  return DEMO.dev;',
    '}',
    'function getOrderUrl() {',
    '  return ORDER.dev;',
    '}',
    'module.exports = { getHomeUrl, getDemoUrl, getOrderUrl };',
    '',
  ].join('\n');
  const env = tempEnv(source);
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file }).load();
    const entries = registry.entries();
    assert.strictEqual(registry.analyze('https://desktop.example.test').entry.accessor, 'getHomeUrl');
    assert.strictEqual(entries.find((entry) => entry.name === 'Frontend Dev').accessor, 'getHomeUrl');
    assert.strictEqual(entries.find((entry) => entry.name === 'Demo').accessor, 'getDemoUrl');
    const catalog = loadCatalog(new PageObjectGenerator().generateUrlCatalog(entries, './env').content, {
      getHomeUrl: () => 'https://desktop.example.test',
      getDemoUrl: () => 'https://desktop.example.test/',
      getOrderUrl: () => 'https://orders.example.test',
    });
    assert.strictEqual(catalog.resolve('Frontend Dev'), 'https://desktop.example.test');
    assert.strictEqual(catalog.resolve('Frontend'), 'https://desktop.example.test');
    assert.strictEqual(catalog.resolve('Order'), 'https://orders.example.test');
    assert.strictEqual(fs.readFileSync(env.file, 'utf8'), source);
  } finally {
    env.cleanup();
  }
});

test('referencias ciclicas e dinamicas nao inventam getters ou executam codigo', () => {
  const env = tempEnv([
    'const CYCLE_A_URL = CYCLE_B_URL;',
    'const CYCLE_B_URL = CYCLE_A_URL;',
    "const DYNAMIC_URL = process.env.UNKNOWN || 'https://dynamic.example.test';",
    "const UNUSED_URL = 'https://unused.example.test';",
    'module.exports = {};',
  ].join('\n'));
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file }).load();
    assert.deepStrictEqual(registry.entries(), []);
    assert.strictEqual(registry.analyze('https://unused.example.test').status, 'new');
  } finally {
    env.cleanup();
  }
});

test('validacao de nomes e exata, cobre portugues e ignora navegacao por URL literal', () => {
  const content = new PageObjectGenerator().generateUrlCatalog([
    { name: "Pagina d'apoio", accessor: 'getHomeUrl' },
  ], './env').content;
  assert.doesNotThrow(() => PageObjectGenerator.validateNavigationPages(
    'Given I access the "Pagina d\'apoio" page\nDado que eu acesso a pagina "https://example.test"', content));
  assert.throws(() => PageObjectGenerator.validateNavigationPages(
    'Given I access the "Frontend Dev" page', content), /Frontend Dev/);
  assert.throws(() => PageObjectGenerator.validateNavigationPages(
    'Dado que eu acesso a pagina "frontend-dev"', content), /frontend-dev/);
});

test('URL nova cria env.js ausente com getter exportado, rota e ambiente', () => {
  const dir = createTempDirectory();
  try {
    const file = safeTestPath(dir, 'tests', 'support', 'env.js');
    const registry = new EnvUrlRegistry({ envFilePath: file });
    const url = 'https://wwwqa.future.example.com/#/orders?filter=open';
    assert.strictEqual(registry.analyze(url).status, 'new');
    assert.strictEqual(fs.existsSync(file), false, 'consulta nao cria o arquivo');
    const result = registry.register(url);
    assert.strictEqual(result.written, true);
    assert.strictEqual(loadEnv(file)[result.entry.accessor](), url);
    assert.strictEqual(loadEnv(file, 'hml')[result.entry.accessor](), 'https://wwwhml.future.example.com/#/orders?filter=open');
    const reloaded = new EnvUrlRegistry({ envFilePath: file }).load();
    assert.strictEqual(reloaded.startUrls().current, url);
    assert.strictEqual(reloaded.register(url).written, false);
    assert.strictEqual((fs.readFileSync(file, 'utf8').match(new RegExp(`function ${result.entry.accessor}\\(`, 'g')) || []).length, 1);
  } finally {
    removeTempDirectory(dir);
  }
});

test('env.js vazio recebe implementacao utilizavel', () => {
  const env = tempEnv('');
  try {
    const result = new EnvUrlRegistry({ envFilePath: env.file }).register('https://future.example.test/path');
    assert.strictEqual(result.written, true);
    assert.strictEqual(loadEnv(env.file)[result.entry.accessor](), 'https://future.example.test/path');
  } finally {
    env.cleanup();
  }
});

test('URLs novas geram Background e catalogo executavel sem alias ausente, inclusive apos recarregar', async () => {
  const dir = createTempDirectory();
  try {
    const urls = [
      'https://wwwqa.new-recorder.example.com/#/orders?filter=open',
      'https://new-app-qa-123456789012.run.app/#/home',
    ];
    for (const [index, url] of urls.entries()) {
      const actions = [
        new RecordedAction({ type: 'navigate', value: url }),
        new RecordedAction({ type: 'fill', label: 'E-mail', selector: '#email', value: 'qa@example.test' }),
        new RecordedAction({ type: 'fill', label: 'Senha', selector: '#password', inputType: 'password', value: '${ENV:QA_SKILL_PASSWORD}' }),
        new RecordedAction({ type: 'click', label: 'Entrar', selector: '#login' }),
        new RecordedAction({ type: 'click', label: 'Consultar', selector: '#consultar' }),
      ];
      const makeApp = () => {
        const app = new SkillApplication({
          config: loadConfig({ output: { projectRoot: dir }, copilotReview: { enabled: false } }),
          reviewer: { isRunning: false, status: () => ({ status: 'idle' }) },
        });
        app.store = { list: async () => actions };
        return app;
      };
      const app = makeApp();
      const registered = app.registerStartUrl(url);
      assert.strictEqual(registered.status, 'new');
      assert.strictEqual(registered.written, true);
      const meta = { featureName: `Nova aplicacao ${index}`, scenarioName: 'Consultar' };
      const preview = await app.preview(meta);
      const generated = await app.generate(meta);
      assert.strictEqual(preview.feature, generated.feature);
      const pageName = /Given I access the "([^"]+)" page/.exec(generated.feature)?.[1];
      assert.ok(pageName, 'Background usa nome amigavel');
      assert.match(generated.feature, /Background:/);
      const catalogFile = safeTestPath(dir, 'tests', 'pages', 'base', 'UrlCatalog.js');
      delete require.cache[require.resolve(catalogFile)];
      const envFile = safeTestPath(dir, 'tests', 'support', 'env.js');
      delete require.cache[require.resolve(envFile)];
      assert.strictEqual(require(catalogFile).resolve(pageName), url, 'nome gerado resolve a URL completa correta');
      const reloaded = makeApp();
      const reused = reloaded.registerStartUrl(url);
      assert.ok(['exists', 'template'].includes(reused.status));
      assert.strictEqual(reused.written, false);
      const again = await reloaded.generate({ ...meta, scenarioName: 'Consultar novamente' });
      delete require.cache[require.resolve(catalogFile)];
      delete require.cache[require.resolve(envFile)];
      assert.strictEqual(require(catalogFile).resolve(pageName), url);
      assert.strictEqual((again.feature.match(/Background:/g) || []).length, 1);
    }
  } finally {
    removeTempDirectory(dir);
  }
});

test('URL inicial e implementada antes de criar sessao e abrir o navegador', async () => {
  const dir = createTempDirectory();
  try {
    const app = new SkillApplication({
      config: loadConfig({ output: { projectRoot: dir }, reuse: { envFilePath: 'custom\\env.js' } }),
      reviewer: {},
    });
    const file = safeTestPath(dir, 'custom', 'env.js');
    const url = 'https://future.example.test/#/home';
    const order = [];
    app.store = { startNewSession: async () => {
      assert.strictEqual(fs.existsSync(file), true);
      order.push('session');
    } };
    app.recorder = { isRunning: false, start: async (options) => {
      assert.strictEqual(options.url, url);
      const registry = new EnvUrlRegistry({ envFilePath: file }).load();
      const entry = registry.analyze(url).entry;
      assert.strictEqual(loadEnv(file)[entry.accessor](), url);
      order.push('browser');
      return { started: true };
    } };
    const result = await app.startRecording({ url });
    assert.strictEqual(result.envUrl.written, true);
    assert.deepStrictEqual(order, ['session', 'browser']);
    assert.ok(app.envChanges.some((change) => change.status === 'new'));
  } finally {
    removeTempDirectory(dir);
  }
});

test('falha de sintaxe bloqueia gravacao e preserva env.js', async () => {
  const env = tempEnv('const broken = ;\nmodule.exports = {};\n');
  try {
    const app = new SkillApplication({
      config: loadConfig({ output: { projectRoot: env.dir }, reuse: { envFilePath: 'env.js' } }),
      reviewer: {},
    });
    let called = false;
    app.store = { startNewSession: async () => { called = true; } };
    app.recorder = { isRunning: false, start: async () => { called = true; } };
    await assert.rejects(app.startRecording({ url: 'https://future.example.test' }), /Nao foi possivel atualizar o env.js/);
    assert.strictEqual(called, false);
    assert.strictEqual(readTestFile(env.dir, env.file, 'utf8'), 'const broken = ;\nmodule.exports = {};\n');
  } finally {
    env.cleanup();
  }
});

test('falhas de leitura e escrita do env.js sao explicitas', (t) => {
  const env = tempEnv();
  try {
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === env.file) throw new Error('test read denied');
      return read(file, ...args);
    });
    assert.throws(() => new EnvUrlRegistry({ envFilePath: env.file }).register('https://future.example.test'), /Nao foi possivel ler env.js/);
    t.mock.restoreAll();
    t.mock.method(fs, 'writeFileSync', () => { throw new Error('test write denied'); });
    assert.throws(() => new EnvUrlRegistry({ envFilePath: env.file }).register('https://future.example.test'), /test write denied/);
  } finally {
    t.mock.restoreAll();
    env.cleanup();
  }
});

test('URL inicial nao-http e rejeitada sem criar env.js', () => {
  const dir = createTempDirectory();
  try {
    const app = new SkillApplication({ config: loadConfig({ output: { projectRoot: dir } }), reviewer: {} });
    assert.throws(() => app.registerStartUrl('file:///example'), /URL inicial http\(s\) valida/);
    assert.strictEqual(fs.existsSync(safeTestPath(dir, 'tests', 'support', 'env.js')), false);
  } finally {
    removeTempDirectory(dir);
  }
});

test('catalogo preserva aliases, resolvers, helpers e CRLF ao adicionar URLs sem duplicar nomes', () => {
  const generator = new PageObjectGenerator();
  const name = "Pagina d'apoio\\nova";
  const existing = generator.generateUrlCatalog([
    { name: 'maverick---demo-frontend', accessor: 'getMaverickDemoFrontendUrl' },
    { name, accessor: 'getHomeUrl', route: '/antiga' },
  ], './env').content.replace(/\n/g, '\r\n');
  const entries = [
    { name, accessor: 'getPwaUrl' },
    { name: 'Pwa', accessor: 'getPwaUrl', route: '/nova' },
  ];
  const result = generator.generateUrlCatalog(entries, './env', existing);
  const catalog = loadCatalog(result.content, {
    getMaverickDemoFrontendUrl: () => 'https://maverick.test/#/home',
    getHomeUrl: () => 'https://home.test/',
    getPwaUrl: () => 'https://pwa.test',
  });
  assert.strictEqual(catalog.resolve('maverick---demo-frontend'), 'https://maverick.test/#/home');
  assert.strictEqual(catalog.resolve(name), 'https://home.test/antiga');
  assert.strictEqual(catalog.resolve('Pwa'), 'https://pwa.test/nova');
  assert.ok(!/[^\r]\n/.test(result.content));
  assert.strictEqual(result.content.split('const withRoute =').length - 1, 1);
  assert.strictEqual(generator.generateUrlCatalog(entries, './env', result.content).content, result.content);
  assert.strictEqual(generator.generateUrlCatalog([], './env', result.content).content, result.content);
});

test('catalogo existente ganha helper de rota mantendo strict mode e exports', () => {
  const generator = new PageObjectGenerator();
  const existing = generator.generateUrlCatalog([
    { name: 'Frontend', accessor: 'getHomeUrl' },
  ], './env').content + '\nmodule.exports.custom = true;\n';
  const result = generator.generateUrlCatalog([
    { name: 'Outra rota', accessor: 'getHomeUrl', route: '/outra' },
  ], './env', existing);
  assert.ok(result.content.startsWith("'use strict';"));
  const catalog = loadCatalog(result.content, { getHomeUrl: () => 'https://home.test/' });
  assert.strictEqual(catalog.resolve('Frontend'), 'https://home.test/');
  assert.strictEqual(catalog.resolve('Outra rota'), 'https://home.test/outra');
  assert.strictEqual(catalog.custom, true);
  assert.strictEqual(result.content.split('const withRoute =').length - 1, 1);
});

test('catalogo em formato desconhecido falha explicitamente em vez de apagar mapeamentos', () => {
  const generator = new PageObjectGenerator();
  const entry = { name: 'Frontend', accessor: 'getHomeUrl' };
  for (const content of [
    'module.exports = customCatalog;\n',
    "const PAGES = {\n  ...customPages,\n};\n",
    "const PAGES = {\n  'Frontend': customResolver,\n};\n",
  ]) {
    assert.throws(() => generator.generateUrlCatalog([entry], './env', content), /UrlCatalog\.js nao atualizado/);
  }
  const existing = generator.generateUrlCatalog([], './env').content;
  assert.throws(() => generator.generateUrlCatalog([entry], './env',
    existing.replace("const env = require('./env');", 'const env = customEnv;')), /import de env\.js nao identificado/);
  assert.throws(() => generator.generateUrlCatalog([{ ...entry, route: '/nova' }], './env',
    existing + '\nconst withRoute = customRoute;\n'), /helper withRoute personalizado/);
});

test('envTokenOf identifica o ambiente no host (prefixo www e segmento com hifen)', () => {
  assert.deepStrictEqual(EnvUrlRegistry.envTokenOf('wwwqa.demo.example.com'), { token: 'qa', siteHost: 'www{env}.demo.example.com' });
  assert.deepStrictEqual(EnvUrlRegistry.envTokenOf('app-hml.example.test'), { token: 'hml', siteHost: 'app-{env}.example.test' });
  assert.strictEqual(EnvUrlRegistry.envTokenOf('portal.test'), null, 'o TLD nunca e tratado como ambiente');
  assert.strictEqual(EnvUrlRegistry.envTokenOf('www.demo.example.com'), null);
});

test('URL nova com ambiente no host vira template {env} e troca so o ambiente', () => {
  const env = tempEnv();
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file });
    const result = registry.register('https://wwwqa.demo.example.com/#');
    assert.strictEqual(result.status, 'new');
    assert.strictEqual(result.written, true);
    assert.strictEqual(result.entry.accessor, 'getDemoExampleUrl');
    assert.strictEqual(result.entry.value, 'https://www{env}.demo.example.com');

    const content = readTestFile(env.dir, env.file, 'utf8');
    assert.ok(!/[^\r]\n/.test(content), 'o EOL CRLF do arquivo deve ser preservado');
    assert.ok(content.includes('function resolveEnvUrl('));
    assert.ok(!content.includes('QA_SKILL_ENV'), 'reaproveita o ENV ja declarado no arquivo');

    assert.strictEqual(loadEnv(env.file).getDemoExampleUrl(), 'https://wwwqa.demo.example.com/#', 'sem variavel explicita preserva ambiente e rota da URL gravada');
    assert.strictEqual(loadEnv(env.file, 'hml').getDemoExampleUrl('/#/prices'), 'https://wwwhml.demo.example.com/#/prices');
    assert.strictEqual(loadEnv(env.file, 'qa').getHomeUrl(), 'https://front-dev.example.test', 'getters existentes nao mudam');

    const again = new EnvUrlRegistry({ envFilePath: env.file }).register('https://wwwhml.demo.example.com/');
    assert.strictEqual(again.status, 'template');
    assert.strictEqual(again.written, true);
    assert.strictEqual(again.envToken, 'hml');
    assert.ok(fs.readFileSync(env.file, 'utf8').includes("URL inicial da ultima gravacao: getDemoExampleUrl('/')"));
  } finally {
    env.cleanup();
  }
});

test('URL existente preserva o codigo do env.js e atualiza apenas o marcador inicial', () => {
  const env = tempEnv();
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file });
    assert.strictEqual(registry.register('https://front-dev.example.test/#/home').status, 'exists');

    const sameOrigin = registry.register('http://front-dev.example.test/admin/users');
    assert.strictEqual(sameOrigin.status, 'origin');
    assert.deepStrictEqual(sameOrigin.schemeStandardized, { from: 'http', to: 'https' });
    assert.strictEqual(sameOrigin.entry.accessor, 'getHomeUrl');
    assert.strictEqual(sameOrigin.route, '/admin/users');
    const marker = [
      '// >>> Skill Recorder cucumber: URLs registradas automaticamente',
      "// Skill Recorder cucumber - URL inicial da ultima gravacao: getHomeUrl('/admin/users')",
      '// <<< Skill Recorder cucumber',
      '',
      '',
    ].join('\r\n');
    assert.strictEqual(fs.readFileSync(env.file, 'utf8'), ENV_SOURCE.replace('module.exports = {', `${marker}module.exports = {`));

    const catalog = new PageObjectGenerator({}).generateUrlCatalog(registry.entries(), './env').content;
    assert.ok(catalog.includes("withRoute(env.getHomeUrl(), '/admin/users')"));
  } finally {
    env.cleanup();
  }
});

test('marcadores antigos de URL continuam sendo lidos e sao atualizados ao registrar', () => {
  const legacy = [
    '// >>> QA Skill Recorder: URLs registradas automaticamente',
    "// QA Skill Recorder - URL inicial da ultima gravacao: getHomeUrl('/old')",
    '// <<< QA Skill Recorder',
    '',
  ].join('\r\n');
  const env = tempEnv(ENV_SOURCE.replace('module.exports = {', `${legacy}module.exports = {`));
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file }).load();
    assert.strictEqual(registry.startUrls().current, 'https://front-dev.example.test/old');
    registry.register('https://new.example.test/path');
    const content = fs.readFileSync(env.file, 'utf8');
    assert.strictEqual((content.match(/URLs registradas automaticamente/g) || []).length, 1);
    assert.ok(content.includes('// >>> Skill Recorder cucumber: URLs registradas automaticamente'));
    assert.ok(content.includes('// <<< Skill Recorder cucumber'));
    assert.ok(!content.includes('QA Skill Recorder'));
    assert.ok(new EnvUrlRegistry({ envFilePath: env.file }).load().startUrls().current.includes('new.example.test'));
  } finally {
    env.cleanup();
  }
});

test('mesma aplicacao em outro ambiente entra no mapa existente e sinaliza o getter para o Copilot', () => {
  const env = tempEnv();
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file });
    const result = registry.register('https://front-hml.example.test');
    assert.strictEqual(result.status, 'variant');
    assert.strictEqual(result.group, 'FRONTEND');
    assert.strictEqual(result.needsGetterUpdate, true);
    assert.strictEqual(registry.changes.length, 1);
    assert.ok(fs.readFileSync(env.file, 'utf8').includes("  hml: 'https://front-hml.example.test'\r\n};"));
    assert.strictEqual(loadEnv(env.file).getHomeUrl(), 'https://front-dev.example.test');
  } finally {
    env.cleanup();
  }
});

test('host com id por ambiente vira mapa e arquivo sem ENV ganha a variavel gerenciada', () => {
  const env = tempEnv("module.exports = {\n  x: 1\n};\n");
  try {
    const result = new EnvUrlRegistry({ envFilePath: env.file }).register('https://svc-qa-222222222222.run.app/app');
    assert.strictEqual(result.entry.kind, 'map');
    const content = fs.readFileSync(env.file, 'utf8');
    assert.ok(content.includes("const QA_SKILL_ENV = (process.env.QA_SKILL_TARGET_ENV || 'dev').toLowerCase();"));
    const loaded = loadEnv(env.file);
    assert.strictEqual(loaded.x, 1);
    assert.strictEqual(loaded[result.entry.accessor](), 'https://svc-qa-222222222222.run.app/app', 'sem a chave do ambiente usa a URL gravada');
  } finally {
    env.cleanup();
  }
});

test('protocolo diferente das URLs do env.js gera aviso', () => {
  const env = tempEnv();
  try {
    const result = new EnvUrlRegistry({ envFilePath: env.file }).analyze('http://outro.example.test');
    assert.strictEqual(result.status, 'new');
    assert.match(result.schemeWarning, /https/);
  } finally {
    env.cleanup();
  }
});

test('URLs com controles ou terminadores de linha sao rejeitadas antes de alterar o env.js', () => {
  const env = tempEnv();
  try {
    const registry = new EnvUrlRegistry({ envFilePath: env.file });
    const controls = [
      ...Array.from({ length: 32 }, (_, index) => String.fromCharCode(index)),
      ...Array.from({ length: 33 }, (_, index) => String.fromCharCode(0x7f + index)),
      '\u2028',
      '\u2029',
      '\r\n',
    ];
    for (const control of controls) {
      const urls = [
        `${control}https://nova.example.test/`,
        `https://nova.example.test/${control}`,
        `https://nova.example.test/${control}globalThis.__qaSecurityProbe = true;//`,
        `https://nova.example.test/?value=${control}globalThis.__qaSecurityProbe = true;//`,
        `https://nova.example.test/#${control}globalThis.__qaSecurityProbe = true;//`,
      ];
      for (const url of urls) {
        const expected = { name: 'TypeError', message: /URL invalida: caracteres de controle/ };
        assert.throws(() => registry.analyze(url), expected);
        assert.throws(() => registry.register(url), expected);
        assert.throws(() => registry.resolve(url, { register: true }), expected);
      }
    }
    assert.strictEqual(registry.loaded, false);
    assert.strictEqual(registry.byUrl.size, 0);
    assert.strictEqual(registry.changes.length, 0);
    assert.strictEqual(fs.readFileSync(env.file, 'utf8'), ENV_SOURCE);
  } finally {
    env.cleanup();
  }
});

test('controles percent-encoded continuam sendo dados e a URL do comentario e serializada', () => {
  const env = tempEnv();
  try {
    const url = 'https://nova.example.test/app/%0A?value=%0D%0A#%E2%80%A8';
    const result = new EnvUrlRegistry({ envFilePath: env.file }).register(url);
    assert.strictEqual(result.status, 'new');
    assert.strictEqual(result.written, true);
    const content = fs.readFileSync(env.file, 'utf8');
    assert.ok(content.includes(`a partir de ${JSON.stringify(url)}`));
    assert.strictEqual(loadEnv(env.file)[result.entry.accessor](), url);
  } finally {
    env.cleanup();
  }
});

test('metacaracteres de substituicao na URL permanecem literais no codigo e no marcador inicial', () => {
  const env = tempEnv();
  try {
    const route = "/literal/$&/$`/$'/$$";
    const url = `https://nova.example.test${route}`;
    const registry = new EnvUrlRegistry({ envFilePath: env.file });
    const result = registry.register(url);
    assert.strictEqual(result.status, 'new');
    assert.strictEqual(result.written, true);
    const content = fs.readFileSync(env.file, 'utf8');
    assert.ok(content.includes(`a partir de ${JSON.stringify(url)}`));
    assert.strictEqual(loadEnv(env.file)[result.entry.accessor](), url);
    assert.strictEqual(new EnvUrlRegistry({ envFilePath: env.file }).startUrls().current, url);

    const next = `https://nova.example.test/other${route}`;
    registry.register(next);
    assert.strictEqual(new EnvUrlRegistry({ envFilePath: env.file }).startUrls().current, next);
    assert.strictEqual(loadEnv(env.file)[result.entry.accessor](), url);
  } finally {
    env.cleanup();
  }
});

test('prompt do Copilot inclui a padronizacao de ambientes e exportedNames protege os exports', () => {
  const root = path.join(os.tmpdir(), 'proj');
  const prompt = new CopilotPromptBuilder().build({
    projectRoot: root,
    artifacts: {
      pageFile: path.join(root, 'tests/pages/APage.js'),
      pagesDir: path.join(root, 'tests/pages'),
      featureFile: path.join(root, 'tests/features/a.feature'),
      envFile: path.join(root, 'tests/support/env.js'),
      envChanges: [{ status: 'variant', url: 'https://front-hml.example.test', envToken: 'hml', constName: 'FRONTEND', accessor: 'getHomeUrl', needsGetterUpdate: true }],
    },
    analysis: { summary: {}, items: [], generatedPages: [], handwrittenPages: [], className: 'APage' },
    reportFile: path.join(root, 'r.md'),
  });
  assert.ok(prompt.includes('## URLs e ambientes (`tests/support/env.js`)'));
  assert.ok(prompt.includes('`getHomeUrl()` ainda **não** considera'));
  assert.ok(prompt.includes('e `tests/support/env.js`. A ferramenta desfaz'));
  assert.deepStrictEqual([...exportedNames(ENV_SOURCE)], ['getHomeUrl', 'getPwaUrl']);
});
