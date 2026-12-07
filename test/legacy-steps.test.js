'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { StepRepository } = require('../src/generator/StepRepository');
const { expressionToRegExp } = require('../src/generator/StepExpression');
const { LegacyLayoutMigrator } = require('../src/generator/LegacyLayoutMigrator');
const { StepDefinitionGenerator } = require('../src/generator/StepDefinitionGenerator');
const { PageObjectGenerator } = require('../src/generator/PageObjectGenerator');

test('steps gerados executam teclas e cliques usando a base gerada', async () => {
  const baseModule = { exports: {} };
  vm.runInNewContext(new PageObjectGenerator().generateBasePage().content, { module: baseModule });
  const source = new StepDefinitionGenerator({
    stepRepository: { findMatch: () => null },
    catalogImport: './SelectorCatalog',
    generatedPageImport: './GeneratedPage',
  }).generate().content;
  const definitions = [];
  const register = (expression, callback) => definitions.push({ matcher: expressionToRegExp(expression), callback });
  const calls = [];
  vm.runInNewContext(source, {
    module: { exports: {} },
    require: (name) => {
      if (name === '@cucumber/cucumber') return { Given: register, When: register, Then: register };
      if (name === './GeneratedPage') return baseModule.exports;
      if (name === './SelectorCatalog') return { resolve: label => ({ selector: `#${label}`, frames: [] }) };
      throw new Error(`Import inesperado: ${name}`);
    },
  });
  const world = { page: {
    keyboard: { press: async key => calls.push(['press', key]) },
    locator: selector => {
      const locator = { first: () => locator, waitFor: async () => {}, click: async () => calls.push(['click', selector]) };
      return locator;
    },
  } };
  for (const text of ['I press "Tab"', 'I click on "Open"', 'I click on "Save"', 'I click on "Save"']) {
    const matches = definitions.filter(({ matcher }) => matcher.test(text));
    assert.equal(matches.length, 1, text);
    const args = matches[0].matcher.exec(text).slice(1);
    await matches[0].callback.call(world, ...args);
  }
  assert.deepEqual(calls, [
    ['press', 'Tab'], ['click', '#Open'], ['click', '#Save'], ['click', '#Save'],
  ]);
});

test('contratos incluem flags de regex e steps em pastas generated nao sao ignorados', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-legacy-contracts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'tests', 'step_definitions', 'generated');
  fs.mkdirSync(dir, { recursive: true });
  const content = "When(/^tab$/ig, async function () {});";
  fs.writeFileSync(path.join(dir, 'keys.js'), content);
  const repository = new StepRepository({ projectRoot: root, scanDirs: ['tests/step_definitions'] });
  assert.ok(repository.findMatch('TAB'));
  assert.ok(repository.findMatch('TAB'));
  assert.equal(StepRepository.preservationErrors(content, content.replace('/ig', '/g'), 'keys.js').length, 1);
});

test('migracao com steps legados ativos falha antes de apagar qualquer arquivo', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-legacy-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pages = path.join(root, 'tests', 'pages');
  const legacy = path.join(pages, 'generated');
  const steps = path.join(root, 'tests', 'step_definitions', 'generated');
  fs.mkdirSync(legacy, { recursive: true });
  fs.mkdirSync(steps, { recursive: true });
  const page = path.join(legacy, 'OldPage.js');
  const step = path.join(steps, 'old.js');
  fs.writeFileSync(page, '// QA Skill Recorder\nmodule.exports = {};');
  const content = "// QA Skill Recorder\nWhen('Tab', async function () {});";
  fs.writeFileSync(step, content);
  const migrator = new LegacyLayoutMigrator({
    projectRoot: root, pagesDir: pages, supportDir: path.join(pages, 'base'),
    stepsDir: path.join(root, 'tests', 'step_definitions', 'shared'),
  });
  assert.throws(() => migrator.migrate(), /Migracao bloqueada/);
  assert.equal(fs.readFileSync(step, 'utf8'), content);
  assert.ok(fs.existsSync(page));
});
