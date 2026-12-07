'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CopilotRunner, PROVIDERS, PROVIDER_ORDER } = require('../src/review/CopilotRunner');

test('cada IA monta a propria linha de comando sem liberar shell', () => {
  const runner = new CopilotRunner({ model: 'm1' });
  const claude = runner.cliArgs({ provider: 'claude', prompt: 'p', extraDirs: ['/x'] });
  assert.deepEqual(claude, ['-p', 'p', '--permission-mode', 'acceptEdits', '--disallowedTools', 'Bash', '--add-dir', '/x', '--model', 'm1']);
  const gemini = runner.cliArgs({ provider: 'gemini', prompt: 'p', extraDirs: ['/x'] });
  assert.deepEqual(gemini, ['-p', 'p', '--approval-mode', 'auto_edit', '--include-directories', '/x', '-m', 'm1']);
  assert.ok(runner.cliArgs({ prompt: 'p' }).includes('--deny-tool=shell'));
  assert.deepEqual(PROVIDER_ORDER.slice().sort(), Object.keys(PROVIDERS).sort());
});

test('detecta CLIs e extensoes de IA do VS Code', async () => {
  const calls = [];
  const runner = new CopilotRunner({
    find: (name) => (name === 'claude' ? '/bin/claude' : null),
    run: async (exe, args) => {
      calls.push(args);
      return { code: 0, output: 'GitHub.copilot-chat\nanthropic.claude-code\n' };
    },
  });
  assert.equal(runner.findProviderCli('claude'), '/bin/claude');
  assert.equal(runner.findProviderCli('gemini'), null);
  const extensions = await runner.listExtensions('code');
  assert.ok(extensions.has('github.copilot-chat') && extensions.has('anthropic.claude-code'));
});

test('chat do VS Code: Copilot usa code chat, Claude usa URI e Gemini orienta usar CLI', async () => {
  const calls = [];
  const runner = new CopilotRunner({ run: async (exe, args) => { calls.push(args); return { code: 0, output: '' }; } });
  await runner.openInVsCode({ executable: 'code', prompt: 'oi', provider: 'copilot' });
  assert.deepEqual(calls[0].slice(0, 3), ['chat', '-m', 'agent']);
  await runner.openInVsCode({ executable: 'code', prompt: 'oi mundo', provider: 'claude' });
  assert.deepEqual(calls[1], ['--open-url', 'vscode://anthropic.claude-code/open?prompt=oi%20mundo']);
  const gemini = await runner.openInVsCode({ executable: 'code', prompt: 'oi', provider: 'gemini' });
  assert.equal(gemini.ok, false);
  assert.equal(calls.length, 2);
});

test('runner playwright-bdd: steps usam createBdd e a fixture { page }, sem this nem @cucumber/cucumber', () => {
  const { StepDefinitionGenerator } = require('../src/generator/StepDefinitionGenerator');
  const { FeatureStepsGenerator } = require('../src/generator/FeatureStepsGenerator');
  const repository = { findMatch: () => null, hasExpression: () => false };
  const generic = new StepDefinitionGenerator({
    stepRepository: repository, catalogImport: './c', generatedPageImport: './g', urlCatalogImport: './u', runner: 'playwright-bdd',
  }).generate([], 'en').content;
  assert.match(generic, /createBdd\(\)/);
  assert.match(generic, /async function \(\{ page \}, label\)/);
  assert.match(generic, /pageObject\(\{ page \}\)\.clickOn\(label\)/);
  assert.doesNotMatch(generic, /@cucumber\/cucumber|pageObject\(this\)/);

  const feature = new FeatureStepsGenerator().render({
    existingContent: null, runner: 'playwright-bdd', pageClass: 'DemoPage', pageImport: '../pages/DemoPage',
    definitions: [{ keyword: 'When', expression: 'eu faco {string}' }],
  }).content;
  assert.match(feature, /require\('playwright-bdd'\)/);
  assert.match(feature, /async function \(\{ page \}, arg1\)/);
  assert.match(feature, /throw new Error\('pending'\)/);
});

test('steps existentes de outro runner bloqueiam a geracao com orientacao clara', () => {
  const { StepDefinitionGenerator } = require('../src/generator/StepDefinitionGenerator');
  const repository = { findMatch: () => null, hasExpression: () => false };
  const old = "const { Given } = require('@cucumber/cucumber');\nfunction pageObject() {}\n";
  const generator = new StepDefinitionGenerator({ stepRepository: repository, catalogImport: './c', generatedPageImport: './g', runner: 'playwright-bdd' });
  assert.throws(() => generator.generate([], 'en', old), /gerado para o Cucumber.*playwright-bdd/);
  const cucumber = new StepDefinitionGenerator({ stepRepository: repository, catalogImport: './c', generatedPageImport: './g' });
  assert.throws(() => cucumber.generate([], 'en', "const { createBdd } = require('playwright-bdd');\nfunction pageObject() {}\n"), /gerado para o playwright-bdd/);
});
