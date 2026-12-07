'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ReuseAnalyzer, normalizeSelector } = require('../src/review/ReuseAnalyzer');
const { CopilotPromptBuilder } = require('../src/review/CopilotPromptBuilder');
const { CopilotRunner, findExecutable, runProcess, quoteForCmd } = require('../src/review/CopilotRunner');
const { CopilotReviewService } = require('../src/review/CopilotReviewService');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');
const {
  appendTestFile,
  createTempDirectory,
  createTestDirectory,
  readTestFile,
  removeTempDirectory,
  safeTestPath,
  testPathExists,
  writeTestFile,
} = require('./helpers/sandbox');

const page = (className, entries) =>
  [
    "'use strict';",
    "// Arquivo gerado pelo QA Skill Recorder.",
    "const GeneratedPage = require('./base/GeneratedPage');",
    `class ${className} extends GeneratedPage {`,
    "  static url = '';",
    '  static selectors = {',
    ...entries.map(([label, selector, frames = []]) =>
      `    '${label}': { selector: '${selector}', frames: [${frames.map((f) => `'${f}'`).join(', ')}] },`
    ),
    '  };',
    '}',
    `module.exports = ${className};`,
    '',
  ].join('\n');

function makeProject() {
  const root = createTempDirectory();
  const pagesDir = safeTestPath(root, 'tests', 'pages');
  const supportDir = safeTestPath(root, 'tests', 'pages', 'base');
  const stepsDir = safeTestPath(root, 'tests', 'step_definitions', 'shared');
  const featureDir = safeTestPath(root, 'tests', 'features', 'generated');
  for (const dir of [supportDir, stepsDir, featureDir]) createTestDirectory(root, dir, { recursive: true });

  const generator = new PageObjectGenerator();
  writeTestFile(root, path.join(supportDir, 'GeneratedPage.js'), generator.generateBasePage().content);
  writeTestFile(root, path.join(supportDir, 'SelectorCatalog.js'), generator.generateSelectorCatalog({ pagesDirImport: '..' }).content);
  writeTestFile(
    root,
    path.join(root, 'tests', 'pages', 'LoginPage.js'),
    "class LoginPage { async go() { await this.page.click('//*[@id=\"idSIButton9\"]'); } }\nmodule.exports = LoginPage;\n"
  );
  writeTestFile(
    root,
    path.join(pagesDir, 'AExistingPage.js'),
    page('AExistingPage', [
      ['E-mail', 'input[name="loginfmt"]'],
      ['Entrar', '#idSIButton9'],
      ['Programacao', '#programmingSubMenu-id'],
    ])
  );
  const pageFile = path.join(pagesDir, 'NovoFluxoPage.js');
  writeTestFile(
    root,
    pageFile,
    page('NovoFluxoPage', [
      ['E-mail', 'input[name="loginfmt"]'],
      ['Avancar', '#idSIButton9'],
      ['Programacao', 'ul:nth-of-type(9) > li > a'],
      ['Pesquisar', '#btnSearch', ['#iFrameNewDEMO']],
    ])
  );
  const featureFile = path.join(featureDir, 'novo-fluxo.feature');
  writeTestFile(
    root,
    featureFile,
    [
      'Feature: Novo fluxo',
      '  Scenario: Novo fluxo',
      '    When I fill "E-mail" with "qa@example.test"',
      '    And I click on "Avancar"',
      '    And I click on "Programacao"',
      '    And I click on "Pesquisar"',
      '',
    ].join('\n')
  );
  return {
    root,
    cleanup: () => removeTempDirectory(root),
    slug: 'novo-fluxo',
    sessionsDir: path.join(root, 'reports', 'skill-recorder'),
    artifacts: { pageFile, featureFile, stepsFile: '', pagesDir, supportDir, stepsDir, featureDir },
  };
}

const kinds = (item) => item.findings.map((finding) => finding.kind);

test('CopilotReviewService rejeita slug com componentes de caminho', (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const service = new CopilotReviewService({ getConfig: () => ({}) });

  assert.throws(
    () => service.start({
      projectRoot: project.root,
      sessionsDir: project.sessionsDir,
      slug: '../outside',
      artifacts: project.artifacts,
    }),
    /Identificador de sessao invalido/
  );
});

test('normalizeSelector unifica xpath por id e css por id', () => {
  assert.strictEqual(normalizeSelector('//*[@id="btn"]'), '#btn');
  assert.strictEqual(normalizeSelector('xpath=//*[@id="btn"]'), '#btn');
  assert.strictEqual(normalizeSelector('[id="btn"]'), '#btn');
  assert.strictEqual(normalizeSelector('div>span'), 'div > span');
});

test('ReuseAnalyzer detecta duplicado, alias, conflito, page manual e seletor fragil', () => {
  const project = makeProject();
  const analysis = new ReuseAnalyzer({
    projectRoot: project.root,
    pagesDir: project.artifacts.pagesDir,
    scanPageDirs: ['tests/pages'],
  }).analyze({ pageFile: project.artifacts.pageFile });

  const byLabel = Object.fromEntries(analysis.items.map((item) => [item.label, item]));
  assert.deepStrictEqual(kinds(byLabel['E-mail']), ['duplicate']);
  assert.ok(kinds(byLabel.Avancar).includes('alias'));
  assert.ok(kinds(byLabel.Avancar).includes('handwritten'));
  assert.ok(kinds(byLabel.Programacao).includes('conflict'));
  assert.ok(kinds(byLabel.Programacao).includes('fragile'));
  assert.strictEqual(byLabel.Pesquisar.status, 'new');
  assert.strictEqual(analysis.summary.reusable, 2);
  assert.strictEqual(analysis.generatedPages.length, 1);
});

test('CopilotPromptBuilder inclui achados, regras e caminho do relatorio', () => {
  const project = makeProject();
  const analysis = new ReuseAnalyzer({ projectRoot: project.root, pagesDir: project.artifacts.pagesDir, scanPageDirs: ['tests/pages'] }).analyze({
    pageFile: project.artifacts.pageFile,
  });
  const prompt = new CopilotPromptBuilder().build({
    projectRoot: project.root,
    artifacts: project.artifacts,
    analysis,
    reportFile: path.join(project.sessionsDir, 'copilot', 'x.review.md'),
  });
  assert.match(prompt, /\[CONFLITO\]/);
  assert.match(prompt, /\[DUPLICADO\] Mesmo label e seletor ja existem em AExistingPage\.js/);
  assert.match(prompt, /reports\/skill-recorder\/copilot\/x\.review\.md/);
  assert.match(prompt, /Não execute comandos de shell/);
  assert.match(prompt, /Engenheiro de QA Sênior/);
  assert.match(prompt, /Justificativa de Manutenção/);
  assert.match(prompt, /## Arquivos mantidos e justificativa/);
  assert.match(prompt, /tests\/pages\/base\/GeneratedPage\.js/);
  assert.match(prompt, /\*\*diretamente\*\* em `tests\/pages`/);
  assert.match(prompt, /And Tab/);
  assert.match(prompt, /I click\( on\) \{string\}/);
  assert.match(prompt, /Não substitua arquivos compartilhados/);
  assert.match(prompt, /Validar revisão/);
  assert.match(prompt, /Execucao somente pelo Cucumber/);
  assert.match(prompt, /mantenha os valores de preenchimento na feature; nao crie spec de apoio/);
});

test('analise do fluxo filtra entradas antigas mas preserva indice global e aliases locais', (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  fs.appendFileSync(project.artifacts.pageFile, '\n');
  const content = fs.readFileSync(project.artifacts.pageFile, 'utf8')
    .replace("    'Pesquisar':", "    'Alias antigo': { selector: '#btnSearch', frames: ['#iFrameNewDEMO'] },\n    'Pesquisar':");
  fs.writeFileSync(project.artifacts.pageFile, content);
  const analyzer = new ReuseAnalyzer({ projectRoot: project.root, pagesDir: project.artifacts.pagesDir, scanPageDirs: ['tests/pages'] });
  const result = analyzer.analyze({ pageFile: project.artifacts.pageFile, labels: ['Pesquisar', 'E-mail'] });
  assert.deepStrictEqual(result.items.map((item) => item.label), ['E-mail', 'Pesquisar']);
  assert.ok(kinds(result.items[0]).includes('duplicate'));
  assert.ok(result.items[1].findings.some((finding) => finding.kind === 'same-page-alias' && finding.detail.includes('Alias antigo')));
  assert.equal(analyzer.analyze({ pageFile: project.artifacts.pageFile }).items.length, 5);
  assert.equal(analyzer.analyze({ pageFile: project.artifacts.pageFile, labels: [] }).items.length, 0);
});

test('achados repetidos sao agrupados preservando labels, seletores e frames', (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const analysis = new ReuseAnalyzer({ pagesDir: project.artifacts.pagesDir }).analyze({ pageFile: project.artifacts.pageFile });
  const fragile = analysis.items.find((item) => item.label === 'Programacao');
  analysis.items.push({ ...fragile, label: 'Outro', frames: ['#frame'] });
  const prompt = new CopilotPromptBuilder().build({
    projectRoot: project.root, artifacts: project.artifacts, analysis,
    reportFile: path.join(project.root, 'review.md'),
  });
  assert.equal((prompt.match(/\[FRAGIL\]/g) || []).length, 1);
  assert.ok(prompt.includes(JSON.stringify(['Programacao', fragile.selector, []])));
  assert.ok(prompt.includes(JSON.stringify(['Outro', fragile.selector, ['#frame']])));
});

test('revisao delimita feature e candidatos pending sem dispensar cobertura', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const prefix = 'Feature: Existing\r\n  Scenario: Old\r\n    Given old\r\n';
  fs.writeFileSync(project.artifacts.featureFile, `${prefix}\r\n  Scenario: New\r\n    When new\r\n`);
  const featureStepsFile = path.join(project.artifacts.stepsDir, 'specific.js');
  fs.writeFileSync(featureStepsFile, "When('new', async function () {\r\n  return 'pending';\r\n});\r\n");
  const { runner, calls } = fakeRunner();
  const service = serviceFor(runner, { mode: 'analysis' });
  const artifacts = { ...project.artifacts, featureStepsFile, featureExisted: true, featurePrefix: prefix, reviewLabels: ['Pesquisar'] };
  const run = async () => {
    service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts });
    const job = await service.wait();
    assert.equal(job.status, 'done', JSON.stringify(job));
    return fs.readFileSync(job.promptFile, 'utf8');
  };
  const prompt = await run();
  assert.match(prompt, /linhas 4-7/);
  assert.match(prompt, /candidatos nas linhas 2/);
  assert.match(prompt, /Background/);
  assert.deepStrictEqual(service.status().summary.total, 1);
  fs.writeFileSync(featureStepsFile, "When('new', async function () {});\n");
  artifacts.featurePrefix = 'invalid prefix';
  const fallback = await run();
  assert.match(fallback, /linhas 1-7/);
  assert.match(fallback, /Nenhum stub literal/);
  assert.match(fallback, /não comprova implementação/);
  assert.equal(calls.length, 0);
});

test('prompt compacto limita texto fixo e preserva revisao sem achados', (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const prompt = new CopilotPromptBuilder().build({
    projectRoot: project.root,
    artifacts: {
      ...project.artifacts,
      featureStepsFile: path.join(project.root, 'tests', 'step_definitions', 'example_steps.js'),
      stepsFile: path.join(project.artifacts.stepsDir, 'ui-generic.en.steps.js'),
      scenarioName: 'Example',
    },
    analysis: {
      className: 'ExamplePage',
      items: [],
      summary: { total: 0, reusable: 0, duplicate: 0, alias: 0, conflict: 0, fragile: 0, genericLabel: 0 },
      generatedPages: [path.join(project.artifacts.pagesDir, 'UnrelatedPage.js')],
      handwrittenPages: [path.join(project.artifacts.pagesDir, 'OtherPage.js')],
    },
    reportFile: path.join(project.root, 'reports', 'example.review.md'),
    protectedFiles: ['SelectorCatalog.js', 'UrlCatalog.js'].map((file) => path.join(project.artifacts.supportDir, file)),
    editableDirs: ['tests/pages', 'tests/step_definitions', 'tests/utils'],
    dryRun: true,
  });
  assert.ok(prompt.length <= 6100, `Prompt fixo muito extenso: ${prompt.length} caracteres`);
  assert.doesNotMatch(prompt, /UnrelatedPage|OtherPage|\[DUPLICADO\]|\[ALIAS\]|\[CONFLITO\]|\[PAGE MANUAL\]/);
  assert.match(prompt, /Ausência de achados automáticos não dispensa/);
  assert.match(prompt, /return 'pending'/);
  assert.match(prompt, /BasePage, GeneratedPage, Utils, steps e outros Pages/);
  assert.match(prompt, /cucumber-js --dry-run/);
  assert.match(prompt, /flags de regex/);
  assert.match(prompt, /SelectorCatalog\.js.*regenerado/);
  assert.match(prompt, /UrlCatalog\.js.*regenerado/);
  assert.match(prompt, /Até 600 palavras/);
  assert.match(prompt, /Não omita problemas/);
});

test('prompt preserva escopo, fallback, ambientes e instrucoes extras sem listar Pages alheios', (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const analysis = new ReuseAnalyzer({
    projectRoot: project.root, pagesDir: project.artifacts.pagesDir, scanPageDirs: ['tests/pages'],
  }).analyze({ pageFile: project.artifacts.pageFile });
  analysis.generatedPages.push(path.join(project.artifacts.pagesDir, 'UnrelatedPage.js'));
  const prompt = new CopilotPromptBuilder().build({
    projectRoot: project.root,
    artifacts: {
      ...project.artifacts,
      featurePageFile: path.join(project.artifacts.pagesDir, 'FeaturePage.js'),
      featureExisted: true,
      scenarioName: 'Novo fluxo',
      specFile: path.join(project.root, 'tests', 'specs', 'flow.spec.js'),
      envFile: path.join(project.root, 'tests', 'support', 'env.js'),
      envVariable: 'CUSTOM_ENV',
      envChanges: [{ status: 'variant', url: 'https://qa.example.test', envToken: 'qa', constName: 'HOME', accessor: 'getHomeUrl', needsGetterUpdate: true }],
    },
    analysis,
    reportFile: path.join(project.sessionsDir, 'copilot', 'x.review.md'),
    allowEditExistingCode: false,
    extraInstructions: 'Use os helpers do time.',
  });
  assert.match(prompt, /tests\/pages\/AExistingPage\.js/);
  assert.match(prompt, /tests\/pages\/LoginPage\.js/);
  assert.doesNotMatch(prompt, /UnrelatedPage/);
  assert.match(prompt, /Mesmo elemento e frames/);
  assert.match(prompt, /não invente seletores/);
  assert.match(prompt, /static selectors = \{\};/);
  assert.match(prompt, /não crie Pages por cenário ou arquivos FlowPage alternativos/);
  assert.match(prompt, /altere somente o cenário `Novo fluxo`/);
  assert.match(prompt, /preserve testes anteriores/);
  assert.match(prompt, /Não.*altere.*código escrito manualmente/);
  assert.match(prompt, /CUSTOM_ENV/);
  assert.match(prompt, /resolveEnvUrl\(source, route, recordedEnv\)/);
  assert.match(prompt, /URLs existentes, defaults ou exports/);
  assert.match(prompt, /Use os helpers do time/);
});

test('findExecutable prioriza .exe sobre .cmd e quoteForCmd rejeita aspas', { skip: process.platform !== 'win32' }, () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-bin-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-bin-b-'));
  fs.writeFileSync(path.join(dirA, 'fakecp.cmd'), '@echo off');
  fs.writeFileSync(path.join(dirB, 'fakecp.exe'), '');
  const env = { PATH: [dirA, dirB].join(path.delimiter), PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.strictEqual(findExecutable('fakecp', env), path.join(dirB, 'fakecp.exe'));
  assert.strictEqual(findExecutable('naoexiste', env), null);
  assert.throws(() => quoteForCmd('a "b"'));
});

test('runProcess executa wrapper .cmd preservando argumentos com espacos e parenteses', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa bin '));
  const script = path.join(dir, 'echo-args.js');
  fs.writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2)));');
  const wrapper = path.join(dir, 'echoargs.cmd');
  fs.writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);

  const args = ['-p', 'Leia o arquivo reports/a b (1).md & execute', '--allow-tool=write'];
  const result = await runProcess(wrapper, args, { timeoutMs: 30000 });
  assert.strictEqual(result.code, 0, result.output);
  assert.deepStrictEqual(JSON.parse(result.output.trim()), args);
});

/** Runner falso: simula o Copilot aplicando alteracoes nos arquivos. */
function fakeRunner({ cli = 'copilot.exe', vscode = 'code.cmd', onCli, cliResult = { code: 0, output: 'ok' }, vscodeResult = { code: 0 } } = {}) {
  const calls = [];
  const runner = new CopilotRunner({
    find: (name) => (name === 'copilot' ? cli : name === 'code' ? vscode : null),
    run: async (executable, args, options) => {
      calls.push({ executable, args, options });
      if (args[0] === 'chat') return { output: '', timedOut: false, ...vscodeResult };
      onCli?.(options);
      return { output: '', timedOut: false, ...cliResult };
    },
  });
  return { runner, calls };
}

const serviceFor = (runner, copilotReview = {}, dryRunner) =>
  new CopilotReviewService({
    getConfig: () => ({ copilotReview: { mode: 'auto', dryRun: false, ...copilotReview }, reuse: { scanPageDirs: ['tests/pages'] } }),
    runner,
    dryRunner,
  });

test('modo CLI: reaproveitamento aplicado, Page vazio removido e relatorio lido', async () => {
  const project = makeProject();
  const { runner, calls } = fakeRunner({
    onCli: () => {
      // Copilot move as entradas novas para o Page existente e renomeia labels na feature
      fs.writeFileSync(
        path.join(project.artifacts.pagesDir, 'AExistingPage.js'),
        page('AExistingPage', [
          ['E-mail', 'input[name="loginfmt"]'],
          ['Entrar', '#idSIButton9'],
          ['Programacao', '#programmingSubMenu-id'],
          ['Pesquisar', '#btnSearch', ['#iFrameNewDEMO']],
        ])
      );
      fs.writeFileSync(project.artifacts.pageFile, page('NovoFluxoPage', []));
      const feature = fs.readFileSync(project.artifacts.featureFile, 'utf8').replace('"Avancar"', '"Entrar"');
      fs.writeFileSync(project.artifacts.featureFile, feature);
      const report = fs.readdirSync(path.join(project.sessionsDir, 'copilot')).find((f) => f.endsWith('.prompt.md'));
      fs.writeFileSync(path.join(project.sessionsDir, 'copilot', report.replace('.prompt.md', '.review.md')), '## Resumo\nOK');
    },
  });
  const service = serviceFor(runner);
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'done', JSON.stringify(job));
  assert.strictEqual(job.channel, 'cli');
  assert.ok(!fs.existsSync(project.artifacts.pageFile), 'Page redundante deveria ser removido');
  assert.deepStrictEqual(job.removedFiles, [project.artifacts.pageFile]);
  assert.ok(job.changedFiles.some((file) => file.endsWith('AExistingPage.js')));
  assert.match(job.report, /## Resumo/);
  assert.ok(fs.existsSync(job.promptFile) && fs.existsSync(job.analysisFile));

  const cliArgs = calls[0].args;
  assert.ok(cliArgs.includes('--deny-tool=shell') && cliArgs.includes('--allow-tool=write'));
  assert.strictEqual(calls[0].options.cwd, project.root);
});

test('modo CLI: sintaxe quebrada pelo Copilot e desfeita', async () => {
  const project = makeProject();
  const original = fs.readFileSync(project.artifacts.pageFile, 'utf8');
  const { runner } = fakeRunner({ onCli: () => fs.writeFileSync(project.artifacts.pageFile, 'class X { static selectors = {') });
  const service = serviceFor(runner, { mode: 'cli' });
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'reverted');
  assert.ok(job.errors.some((error) => /sintaxe/i.test(error)));
  assert.strictEqual(fs.readFileSync(project.artifacts.pageFile, 'utf8'), original);
});

test('modo CLI: remover label ainda usado na feature e desfeito (inclusive arquivos novos)', async () => {
  const project = makeProject();
  const extra = path.join(project.artifacts.pagesDir, 'ZExtraPage.js');
  const { runner } = fakeRunner({
    onCli: () => {
      fs.writeFileSync(project.artifacts.pageFile, page('NovoFluxoPage', [['E-mail', 'input[name="loginfmt"]']]));
      fs.writeFileSync(extra, page('ZExtraPage', [['Outro', '#outro']]));
    },
  });
  const service = serviceFor(runner, { mode: 'cli' });
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'reverted');
  assert.ok(job.errors.some((error) => error.includes('"Pesquisar"')));
  assert.ok(!fs.existsSync(extra));
  assert.match(fs.readFileSync(project.artifacts.pageFile, 'utf8'), /'Pesquisar'/);
});

test('modo auto: CLI sem autenticacao cai para o Copilot Chat do VS Code', async () => {
  const project = makeProject();
  const { runner, calls } = fakeRunner({ cliResult: { code: 1, output: 'Error: No authentication information found.' } });
  const service = serviceFor(runner);
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'dispatched', JSON.stringify(job));
  assert.strictEqual(job.channel, 'vscode');
  const chat = calls.find((call) => call.args[0] === 'chat');
  assert.deepStrictEqual(chat.args.slice(0, 3), ['chat', '-m', 'agent']);
  assert.deepStrictEqual(chat.args.slice(3, -1), ['-a', job.promptFile]);
  const prompt = fs.readFileSync(job.promptFile, 'utf8');
  assert.ok(prompt.includes(path.relative(project.root, project.artifacts.pageFile).replace(/\\/g, '/')));
  assert.ok(prompt.includes(path.relative(project.root, project.artifacts.featureFile).replace(/\\/g, '/')));
});

test('sem Copilot disponivel: analise e prompt gravados, status unavailable', async () => {
  const project = makeProject();
  const { runner } = fakeRunner({ cli: null, vscode: null });
  const service = serviceFor(runner);
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'unavailable');
  assert.ok(fs.existsSync(job.promptFile));
  assert.strictEqual(job.summary.conflict, 1);
});

test('modo analysis nao aciona o Copilot', async () => {
  const project = makeProject();
  const { runner, calls } = fakeRunner();
  const service = serviceFor(runner, { mode: 'analysis' });
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'done');
  assert.strictEqual(calls.length, 0);
});

test('sessoes/revisoes ficam na pasta da ferramenta, fora do projeto de destino', () => {
  const { SkillApplication } = require('../src/app/SkillApplication');
  const { loadConfig, getToolDir } = require('../src/infra/ConfigLoader');
  const project = makeProject();
  const app = new SkillApplication({ config: loadConfig({ output: { projectRoot: project.root } }) });

  assert.strictEqual(app.outputRoot, path.resolve(project.root));
  assert.strictEqual(app.sessionsDir, path.resolve(getToolDir(), 'reports'));
  assert.ok(!app.sessionsDir.startsWith(path.resolve(project.root)));
});

test('prompt/relatorio fora do projeto: CLI recebe --add-dir e prompt usa caminho absoluto', async () => {
  const project = makeProject();
  const toolReports = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-tool-reports-'));
  const { runner, calls } = fakeRunner();
  const service = serviceFor(runner, { mode: 'cli' });
  service.start({ projectRoot: project.root, sessionsDir: toolReports, slug: project.slug, artifacts: project.artifacts });
  const job = await service.wait();

  assert.strictEqual(job.status, 'done', JSON.stringify(job));
  const args = calls[0].args;
  assert.strictEqual(args[args.indexOf('--add-dir') + 1], path.join(toolReports, 'copilot'));
  assert.ok(args[1].includes(job.promptFile.replace(/\\/g, '/')));
  const prompt = fs.readFileSync(job.promptFile, 'utf8');
  assert.ok(prompt.includes(job.reportFile.replace(/\\/g, '/')));
  assert.ok(!fs.existsSync(path.join(project.root, 'reports')), 'nada deve ser gravado em reports/ do projeto');
});

// ---------------------------------------------------------------- integracao junto do codigo existente
const { CucumberDryRun, parseCucumberJson } = require('../src/review/CucumberDryRun');
const { spawnSync } = require('child_process');

const startAndWait = async (service, project, extra = {}) => {
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts, ...extra });
  return service.wait();
};

test('limpar revisao descarta todos os checkpoints do projeto sem apagar artefatos ou historico', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const service = serviceFor(fakeRunner().runner, { mode: 'vscode' });
  const job = await startAndWait(service, project);
  const original = readTestFile(project.root, project.artifacts.pageFile, 'utf8');
  const saved = JSON.parse(readTestFile(project.root, job.checkpointFile, 'utf8'));
  const sessionRelativePath = path.relative(project.root, path.dirname(job.checkpointFile));
  const older = safeTestPath(project.root, sessionRelativePath, 'older.checkpoint.json');
  writeTestFile(project.root, older, JSON.stringify(saved));
  const otherProject = safeTestPath(project.root, sessionRelativePath, 'other.checkpoint.json');
  writeTestFile(project.root, otherProject, JSON.stringify({
    ...saved, context: { ...saved.context, projectRoot: path.join(project.root, 'other') },
  }));

  await service.reset({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  assert.deepEqual(service.status(), { status: 'idle' });
  assert.equal(service.hasPendingValidation, false);
  assert.equal(service.isRunning, false);
  for (const file of [older, job.checkpointFile]) {
    const checkpoint = JSON.parse(readTestFile(project.root, file, 'utf8'));
    assert.equal(checkpoint.pending, false);
    assert.equal(checkpoint.job.status, 'discarded');
  }
  assert.equal(JSON.parse(readTestFile(project.root, otherProject, 'utf8')).pending, true);
  assert.equal(readTestFile(project.root, project.artifacts.pageFile, 'utf8'), original);
  assert.ok(testPathExists(project.root, job.promptFile));
  const restarted = serviceFor(fakeRunner().runner);
  restarted.resumePending({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  assert.deepEqual(restarted.status(), { status: 'idle' });
  assert.equal((await startAndWait(restarted, project, { mode: 'analysis' })).status, 'done');
});

test('limpar revisao cancela CLI ativo, restaura edicoes incompletas e aguarda o encerramento', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const original = fs.readFileSync(project.artifacts.pageFile, 'utf8');
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let aborted = false;
  const runner = new CopilotRunner({
    find: () => 'copilot.exe',
    run: async (file, args, { signal }) => {
      fs.writeFileSync(project.artifacts.pageFile, 'class Incomplete {');
      entered();
      await new Promise((resolve) => signal.addEventListener('abort', () => {
        aborted = true;
        resolve();
      }, { once: true }));
      return { code: 1, output: 'cancelled', timedOut: false };
    },
  });
  const service = serviceFor(runner, { mode: 'cli' });
  service.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts });
  await started;
  await service.reset({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  assert.equal(aborted, true);
  assert.equal(fs.readFileSync(project.artifacts.pageFile, 'utf8'), original);
  assert.deepEqual(service.status(), { status: 'idle' });
  const restarted = serviceFor(fakeRunner().runner);
  restarted.resumePending({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  assert.equal(restarted.hasPendingValidation, false);
});

test('limpar revisao cancela validacao em andamento sem restaurar edicoes manuais', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let runs = 0;
  const dryRunner = { run: async ({ signal }) => {
    if (++runs === 1) return { ok: true, scenarios: 1, problems: [] };
    entered();
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    signal.throwIfAborted();
  } };
  const service = serviceFor(fakeRunner().runner, { mode: 'vscode', dryRun: true }, dryRunner);
  await startAndWait(service, project);
  const manual = `${fs.readFileSync(project.artifacts.pageFile, 'utf8')}\n// Edicao manual preservada.\n`;
  fs.writeFileSync(project.artifacts.pageFile, manual);
  const validation = service.validatePending();
  await started;
  await service.reset({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  await validation;
  assert.deepEqual(service.status(), { status: 'idle' });
  assert.equal(fs.readFileSync(project.artifacts.pageFile, 'utf8'), manual);
  assert.equal(service.hasPendingValidation, false);
});

test('runProcess aceita cancelamento antes de iniciar e encerra processo ativo', async () => {
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const skipped = await runProcess(process.execPath, ['-e', 'process.exit(99)'], { signal: alreadyAborted.signal });
  assert.equal(skipped.code, null);
  assert.equal(skipped.error.name, 'AbortError');
  const controller = new AbortController();
  const result = await runProcess(process.execPath, ['-e', "console.log('ready'); setInterval(() => {}, 1000);"], {
    signal: controller.signal,
    timeoutMs: 5000,
    onOutput: () => controller.abort(),
  });
  assert.match(result.output, /ready/);
  assert.equal(result.timedOut, false);
});

test('perder Tab ou restringir alias existente desfaz revisao mesmo sem dry-run', async () => {
  for (const expression of ['Tab', 'I click( on) {string}']) {
    const project = makeProject();
    const stepsFile = path.join(project.artifacts.stepsDir, 'ui-generic.en.steps.js');
    const original = `const { When } = require('@cucumber/cucumber');\nWhen('${expression}', async function () {});\n`;
    fs.writeFileSync(stepsFile, original);
    const { runner } = fakeRunner({
      onCli: () => fs.writeFileSync(stepsFile,
        expression === 'Tab' ? '' : original.replace('I click( on)', 'I click on')),
    });
    const job = await startAndWait(serviceFor(runner, { mode: 'cli', dryRun: false }), project);
    assert.strictEqual(job.status, 'reverted', JSON.stringify(job));
    assert.ok(job.errors.some((error) => error.includes(expression)));
    assert.strictEqual(fs.readFileSync(stepsFile, 'utf8'), original);
  }
});

test('VS Code persiste contratos, bloqueia outra revisao e permite validar novamente apos corrigir', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const stepsFile = path.join(project.artifacts.stepsDir, 'ui-generic.en.steps.js');
  const original = "When('Tab', async function () {});\nWhen('I click( on) {string}', async function () {});\n";
  fs.writeFileSync(stepsFile, original);
  const service = serviceFor(fakeRunner().runner, { mode: 'vscode', dryRun: false });
  const dispatched = await startAndWait(service, project);
  assert.equal(dispatched.status, 'dispatched');
  assert.ok(fs.existsSync(dispatched.checkpointFile));
  assert.ok(service.hasPendingValidation);
  assert.throws(() => service.start({
    projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: project.artifacts,
  }), /Valide a revisao pendente/);

  const resumed = serviceFor(fakeRunner().runner);
  resumed.resumePending({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  assert.ok(resumed.hasPendingValidation);
  writeTestFile(project.root, stepsFile, "When('I click on {string}', async function () {});");
  const failed = await resumed.validatePending();
  assert.equal(failed.status, 'validation_failed');
  assert.ok(failed.errors.some((error) => error.includes('Tab')));
  assert.ok(failed.errors.some((error) => error.includes('I click( on)')));
  assert.ok(!readTestFile(project.root, stepsFile, 'utf8').includes('Tab'), 'VS Code nao desfaz edicoes do QA');
  assert.ok(resumed.hasPendingValidation);
  writeTestFile(project.root, stepsFile, original);
  const passed = await resumed.validatePending();
  assert.equal(passed.status, 'done', JSON.stringify(passed));
  assert.equal(resumed.hasPendingValidation, false);
  assert.deepEqual(passed.errors, []);
  const again = serviceFor(fakeRunner().runner);
  again.resumePending({ projectRoot: project.root, sessionsDir: project.sessionsDir });
  assert.equal(again.hasPendingValidation, false);
});

test('VS Code executa dry-run antes/depois e nao aprova validador indisponivel', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  let runs = 0;
  const dryRunner = { run: async () => {
    runs += 1;
    return runs === 2
      ? { ok: false, skipped: true, error: 'Cucumber indisponivel' }
      : { ok: true, scenarios: 2, problems: [] };
  } };
  const service = serviceFor(fakeRunner().runner, { mode: 'vscode', dryRun: true }, dryRunner);
  await startAndWait(service, project);
  assert.equal(runs, 1);
  const failed = await service.validatePending();
  assert.equal(failed.status, 'validation_failed');
  assert.match(failed.errors.join('\n'), /Cucumber indisponivel/);
  assert.ok(service.hasPendingValidation);
  assert.equal((await service.validatePending()).status, 'done');
  assert.equal(runs, 3);
});

test('VS Code remove somente o Page provisorio vazio e sem referencias apos validar', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const service = serviceFor(fakeRunner().runner, { mode: 'vscode', dryRun: false });
  await startAndWait(service, project);
  writeTestFile(project.root, project.artifacts.pageFile, page('NovoFluxoPage', []));
  writeTestFile(project.root, project.artifacts.featureFile, 'Feature: Novo fluxo\n  Scenario: Novo fluxo\n    When I click on "Entrar"\n    And I click on "Entrar"\n    And I click on "Entrar"\n    And I click on "Entrar"\n');
  const passed = await service.validatePending();
  assert.equal(passed.status, 'done', JSON.stringify(passed));
  assert.deepEqual(passed.removedFiles, [project.artifacts.pageFile]);
  assert.equal(testPathExists(project.root, project.artifacts.pageFile), false);
});

test('limpeza preserva Page sem seletores quando possui metodo ou ainda e importado', async (t) => {
  for (const kind of ['method', 'import']) {
    const project = makeProject();
    t.after(project.cleanup);
    const service = serviceFor(fakeRunner().runner, { mode: 'vscode', dryRun: false });
    await startAndWait(service, project);
    let source = page('NovoFluxoPage', []);
    if (kind === 'method') source = source.replace("  static url = '';", "  static url = '';\n  async open() {}");
    else writeTestFile(project.root, path.join(project.artifacts.stepsDir, 'reference.js'), "const Page = require('../../pages/NovoFluxoPage');\n");
    writeTestFile(project.root, project.artifacts.pageFile, source);
    writeTestFile(project.root, project.artifacts.featureFile, 'Feature: Novo fluxo\n  Scenario: Novo fluxo\n    When I click on "Entrar"\n    And I click on "Entrar"\n    And I click on "Entrar"\n    And I click on "Entrar"\n');
    const passed = await service.validatePending();
    assert.equal(passed.status, 'done', JSON.stringify(passed));
    assert.deepEqual(passed.removedFiles, []);
    assert.equal(testPathExists(project.root, project.artifacts.pageFile), true);
  }
});

test('spec gerado participa da revisao e labels removidos bloqueiam a validacao', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const specDir = safeTestPath(project.root, 'tests', 'specs');
  createTestDirectory(project.root, specDir);
  project.artifacts.specFile = safeTestPath(project.root, 'tests', 'specs', 'novo-fluxo.spec.js');
  writeTestFile(project.root, project.artifacts.specFile, "async function flow(ui) { await ui.clickOn('Entrar'); }\n");
  const untouched = safeTestPath(project.root, 'tests', 'specs', 'manual.spec.js');
  writeTestFile(project.root, untouched, '// manual\n');
  const service = serviceFor(fakeRunner().runner, { mode: 'vscode', dryRun: false });
  await startAndWait(service, project);
  writeTestFile(project.root, project.artifacts.specFile, "async function flow(ui) { await ui.clickOn('Label inexistente'); }\n");
  const failed = await service.validatePending();
  assert.equal(failed.status, 'validation_failed');
  assert.match(failed.errors.join('\n'), /spec usa o label "Label inexistente"/);
  writeTestFile(project.root, project.artifacts.specFile, "async function flow(ui) { await ui.clickOn('Entrar'); }\n");
  const passed = await service.validatePending();
  assert.equal(passed.status, 'done', JSON.stringify(passed));
  assert.equal(readTestFile(project.root, untouched, 'utf8'), '// manual\n');
});

test('CLI detecta perda de flags de regex sem dry-run', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const file = path.join(project.artifacts.stepsDir, 'keys.js');
  const original = "When(/^tab$/i, async function () {});";
  writeTestFile(project.root, file, original);
  const { runner } = fakeRunner({ onCli: () => writeTestFile(project.root, file, original.replace('/i', '/')) });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli', dryRun: false }), project);
  assert.equal(job.status, 'reverted');
  assert.equal(readTestFile(project.root, file, 'utf8'), original);
});

test('CLI preserva exports dos helpers compartilhados', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const file = path.join(project.artifacts.stepsDir, 'ui-generic.en.steps.js');
  const original = "function pageObject(world) { return world.page; }\nmodule.exports = { pageObject };\n";
  writeTestFile(project.root, file, original);
  const { runner } = fakeRunner({ onCli: () => writeTestFile(project.root, file, original.replace('{ pageObject }', '{}')) });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli', dryRun: false }), project);
  assert.equal(job.status, 'reverted');
  assert.ok(job.errors.some((error) => error.includes('perdeu exports: pageObject')));
  assert.equal(readTestFile(project.root, file, 'utf8'), original);
});

test('Copilot integra seletores em Page manual existente (static selectors) e o Page novo e removido', async () => {
  const project = makeProject();
  const login = path.join(project.artifacts.pagesDir, 'LoginPage.js');
  const { runner } = fakeRunner({
    onCli: () => {
      writeTestFile(
        project.root,
        login,
        [
          "const GeneratedPage = require('./base/GeneratedPage');",
          'class LoginPage extends GeneratedPage {',
          '  static selectors = {',
          `    'E-mail': { selector: 'input[name="loginfmt"]', frames: [] },`,
          "    'Avancar': { selector: '#idSIButton9', frames: [] },",
          "    'Programacao': { selector: 'ul:nth-of-type(9) > li > a', frames: [] },",
          "    'Pesquisar': { selector: '#btnSearch', frames: ['#iFrameNewDEMO'] },",
          '  };',
          "  async go() { await this.page.click('//*[@id=\"idSIButton9\"]'); }",
          '}',
          'module.exports = LoginPage;',
          '',
        ].join('\n')
      );
      writeTestFile(project.root, project.artifacts.pageFile, page('NovoFluxoPage', []));
    },
  });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli' }), project);

  assert.strictEqual(job.status, 'done', JSON.stringify(job));
  assert.deepStrictEqual(job.removedFiles, [project.artifacts.pageFile]);
  assert.ok(job.changedFiles.includes(login));
});

test('label movido para Page que o SelectorCatalog nao consegue carregar e desfeito (validacao em runtime)', async () => {
  const project = makeProject();
  const login = path.join(project.artifacts.pagesDir, 'LoginPage.js');
  const original = readTestFile(project.root, login, 'utf8');
  const { runner } = fakeRunner({
    onCli: () => {
      writeTestFile(
        project.root,
        login,
        "class LoginPage { static selectors = {\n    'Pesquisar': { selector: '#btnSearch', frames: [] },\n  };\n}\nmodule.exports = new LoginPage();\n"
      );
      writeTestFile(project.root, project.artifacts.pageFile, page('NovoFluxoPage', [['E-mail', 'input[name="loginfmt"]'], ['Avancar', '#idSIButton9'], ['Programacao', 'x']]));
    },
  });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli' }), project);

  assert.strictEqual(job.status, 'reverted', JSON.stringify(job));
  assert.ok(job.errors.some((error) => error.includes('"Pesquisar"')));
  assert.strictEqual(readTestFile(project.root, login, 'utf8'), original);
});

test('GeneratedPage pode ser refatorado, mas perder metodo publico desfaz a revisao', async () => {
  const project = makeProject();
  const generatedPage = path.join(project.artifacts.supportDir, 'GeneratedPage.js');
  const original = readTestFile(project.root, generatedPage, 'utf8');
  const { runner } = fakeRunner({ onCli: () => writeTestFile(project.root, generatedPage, original.replace(/\n  async fillIn\(/, '\n  async preencher(')) });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli' }), project);

  assert.strictEqual(job.status, 'reverted', JSON.stringify(job));
  assert.ok(job.errors.some((error) => /fillIn/.test(error)));
  assert.strictEqual(readTestFile(project.root, generatedPage, 'utf8'), original);
});

test('SelectorCatalog e protegido', async () => {
  const project = makeProject();
  const catalog = path.join(project.artifacts.supportDir, 'SelectorCatalog.js');
  const { runner } = fakeRunner({ onCli: () => appendTestFile(project.root, catalog, '\n// x\n') });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli' }), project);
  assert.strictEqual(job.status, 'reverted');
  assert.ok(job.errors.some((error) => error.includes('SelectorCatalog.js')));
});

test('SelectorCatalog antigo pode ser atualizado somente com o conteudo oficial do gerador', async (t) => {
  const project = makeProject();
  t.after(project.cleanup);
  const catalog = path.join(project.artifacts.supportDir, 'SelectorCatalog.js');
  const official = new PageObjectGenerator().generateSelectorCatalog({ pagesDirImport: '..' }).content;
  writeTestFile(project.root, catalog, official.replace("'use strict';", "'use strict';\n// versao antiga"));
  const { runner } = fakeRunner({ onCli: () => writeTestFile(project.root, catalog, official) });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli' }), project);
  assert.strictEqual(job.status, 'done', JSON.stringify(job));
  assert.strictEqual(readTestFile(project.root, catalog, 'utf8'), official);
});

test('allowEditExistingCode=false bloqueia refatoracao de codigo manual', async () => {
  const project = makeProject();
  const login = path.join(project.artifacts.pagesDir, 'LoginPage.js');
  const { runner } = fakeRunner({ onCli: () => appendTestFile(project.root, login, 'const x = 1;\n') });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli', allowEditExistingCode: false }), project);
  assert.strictEqual(job.status, 'reverted');
  assert.ok(job.errors.some((error) => error.includes('LoginPage.js')));
});

test('cucumber --dry-run: step indefinido novo desfaz; problemas ja existentes na linha de base sao tolerados', async () => {
  const known = { status: 'undefined', key: 'undefined|a.feature|Given antigo', detail: 'antigo' };
  const fresh = { status: 'ambiguous', key: 'ambiguous|b.feature|When novo', detail: 'Step ambiguo em b.feature:3: When novo' };
  const runs = [];
  const dryRunner = { run: async () => (runs.push(1), runs.length === 1 ? { ok: true, scenarios: 2, problems: [known] } : { ok: true, scenarios: 2, problems: [known, fresh] }) };

  const project = makeProject();
  const original = readTestFile(project.root, project.artifacts.pageFile, 'utf8');
  const { runner } = fakeRunner({ onCli: () => appendTestFile(project.root, project.artifacts.pageFile, '\n') });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli', dryRun: true }, dryRunner), project);

  assert.strictEqual(runs.length, 2);
  assert.strictEqual(job.status, 'reverted', JSON.stringify(job));
  assert.deepStrictEqual(job.errors, [fresh.detail]);
  assert.strictEqual(readTestFile(project.root, project.artifacts.pageFile, 'utf8'), original);

  const okProject = makeProject();
  const okRuns = [];
  const okRunner = { run: async () => (okRuns.push(1), { ok: true, scenarios: 2, problems: [known] }) };
  const okJob = await startAndWait(serviceFor(fakeRunner({ onCli: () => {} }).runner, { mode: 'cli', dryRun: true }, okRunner), okProject);
  assert.strictEqual(okJob.status, 'done', JSON.stringify(okJob));
  assert.strictEqual(okRuns.length, 2);
});

test('CucumberDryRun.compare e parseCucumberJson', () => {
  const json = JSON.stringify([
    {
      uri: 'tests/features/a.feature',
      elements: [
        { type: 'background', steps: [{ keyword: 'Given ', name: 'bg', line: 2, result: { status: 'skipped' } }] },
        { type: 'scenario', steps: [{ keyword: 'When ', name: 'x', line: 4, result: { status: 'undefined' } }] },
        { type: 'scenario', steps: [{ keyword: 'Then ', name: 'y', line: 7, result: { status: 'ambiguous' } }] },
      ],
    },
  ]);
  const parsed = parseCucumberJson(json);
  assert.strictEqual(parsed.scenarios, 2);
  assert.deepStrictEqual(parsed.problems.map((p) => p.status), ['undefined', 'ambiguous']);

  const baseline = { ok: true, scenarios: 3, problems: [] };
  assert.strictEqual(CucumberDryRun.compare(baseline, { ok: true, ...parsed }).length, 3);
  assert.deepStrictEqual(CucumberDryRun.compare(baseline, { ok: false, error: 'boom' }), ['cucumber --dry-run falhou apos a revisao: boom']);
  assert.deepStrictEqual(CucumberDryRun.compare({ ok: false }, { ok: false, error: 'boom' }), []);
});

const hasGit = spawnSync('git', ['--version']).status === 0;

test('alteracoes do Copilot fora das pastas permitidas sao desfeitas (git)', { skip: !hasGit }, async () => {
  const project = makeProject();
  const git = (...args) => spawnSync('git', args, { cwd: project.root, encoding: 'utf8' });
  const pkg = safeTestPath(project.root, 'package.json');
  writeTestFile(project.root, pkg, '{"name":"x"}\n');
  writeTestFile(project.root, safeTestPath(project.root, '.gitignore'), 'reports/\n');
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.email=qa@test', '-c', 'user.name=qa', 'commit', '-q', '-m', 'init');

  const stray = path.join(project.root, 'scripts', 'novo.js');
  const { runner } = fakeRunner({
    onCli: () => {
      writeTestFile(project.root, pkg, '{"name":"alterado"}\n');
      createTestDirectory(project.root, path.dirname(stray), { recursive: true });
      writeTestFile(project.root, stray, 'x');
      appendTestFile(project.root, project.artifacts.pageFile, '\n');
    },
  });
  const job = await startAndWait(serviceFor(runner, { mode: 'cli' }), project);

  assert.strictEqual(job.status, 'done', JSON.stringify(job));
  assert.strictEqual(readTestFile(project.root, pkg, 'utf8').replace(/\r\n/g, '\n'), '{"name":"x"}\n');
  assert.ok(!testPathExists(project.root, stray));
  assert.strictEqual(job.revertedOutside.length, 2);
  assert.ok(job.warnings.some((warning) => warning.includes('package.json')));
  assert.ok(job.changedFiles.includes(project.artifacts.pageFile));
});

test('feature existente: Copilot nao pode alterar cenarios antigos e o Page da feature nunca e removido', async () => {
  const project = makeProject();
  const original = readTestFile(project.root, project.artifacts.featureFile, 'utf8');
  const prefix = 'Feature: Novo fluxo\n  Scenario: Antigo\n    Given algo antigo\n';
  writeTestFile(project.root, project.artifacts.featureFile, `${prefix}\n${original.replace('Feature: Novo fluxo\n', '')}`);
  const artifacts = { ...project.artifacts, featurePrefix: prefix, featureExisted: true, keepPage: true, scenarioName: 'Novo fluxo' };

  const tampered = fakeRunner({
    onCli: () => writeTestFile(
      project.root,
      artifacts.featureFile,
      readTestFile(project.root, artifacts.featureFile, 'utf8').replace('Given algo antigo', 'Given algo alterado')
    ),
  });
  const first = serviceFor(tampered.runner);
  first.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts });
  const rejected = await first.wait();
  assert.strictEqual(rejected.status, 'reverted', JSON.stringify(rejected));
  assert.ok(rejected.errors.some((error) => error.includes('cenarios ja existentes')));
  assert.match(readTestFile(project.root, artifacts.featureFile, 'utf8'), /Given algo antigo/);

  const emptied = fakeRunner({
    onCli: () => {
      writeTestFile(
        project.root,
        path.join(project.artifacts.pagesDir, 'AExistingPage.js'),
        page('AExistingPage', [
          ['E-mail', 'input[name="loginfmt"]'],
          ['Entrar', '#idSIButton9'],
          ['Avancar', '#idSIButton9'],
          ['Programacao', '#programmingSubMenu-id'],
          ['Pesquisar', '#btnSearch', ['#iFrameNewDEMO']],
        ])
      );
      writeTestFile(project.root, artifacts.pageFile, page('NovoFluxoPage', []));
    },
  });
  const second = serviceFor(emptied.runner);
  second.start({ projectRoot: project.root, sessionsDir: project.sessionsDir, slug: project.slug, artifacts: { ...artifacts } });
  const job = await second.wait();
  assert.strictEqual(job.status, 'done', JSON.stringify(job));
  assert.ok(testPathExists(project.root, artifacts.pageFile));
  assert.deepStrictEqual(job.removedFiles, []);
});
