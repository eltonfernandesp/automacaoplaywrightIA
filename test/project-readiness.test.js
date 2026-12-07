'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { ProjectReadiness } = require('../src/generator/ProjectReadiness');
const { createTempDirectory, removeTempDirectory } = require('./helpers/sandbox');

function project(t, files = {}) {
  const root = createTempDirectory();
  t.after(() => removeTempDirectory(root));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

const status = (result, id) => result.checks.find((item) => item.id === id)?.status;

test('projeto vazio: aponta o que falta e cria package.json, cucumber.json e hooks', (t) => {
  const root = project(t);
  const readiness = new ProjectReadiness({ projectRoot: root });
  const before = readiness.check();
  assert.equal(before.ready, false);
  for (const id of ['package', 'cucumber', 'playwright', 'config', 'hooks']) assert.equal(status(before, id), 'missing', id);

  const result = readiness.ensure();
  assert.deepEqual(result.created.sort(), ['cucumber.json', 'package.json', 'tests/support/hooks.js']);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.devDependencies['@cucumber/cucumber'] && pkg.devDependencies.playwright);
  assert.equal(pkg.scripts.test, 'cucumber-js');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'cucumber.json'), 'utf8'));
  assert.deepEqual(config.default.require, ['tests/support/hooks.js', 'tests/step_definitions/**/*.js']);
  assert.equal(result.installCommand, 'npm install');
  assert.equal(readiness.check().ready, true);
  // hooks validos: compila como modulo CommonJS
  new vm.Script(Module.wrap(fs.readFileSync(path.join(root, 'tests/support/hooks.js'), 'utf8')));
});

test('projeto existente: acrescenta so o que falta e preserva o restante', (t) => {
  const original = '{\r\n    "name": "meu-app",\r\n    "scripts": { "start": "node ." },\r\n    "devDependencies": { "@playwright/test": "^1.50.0" }\r\n}\r\n';
  const root = project(t, {
    'package.json': original,
    'tests/support/hooks.js': "const { Before } = require('@cucumber/cucumber'); Before(async function () { this.page = null; });",
    'cucumber.js': 'module.exports = {};',
  });
  const result = new ProjectReadiness({ projectRoot: root }).ensure();
  assert.deepEqual(result.created, []);
  assert.deepEqual(result.modified, ['package.json']);
  const raw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  const pkg = JSON.parse(raw);
  assert.equal(pkg.name, 'meu-app');
  assert.equal(pkg.scripts.start, 'node .');
  assert.equal(pkg.devDependencies['@playwright/test'], '^1.50.0');
  assert.equal(pkg.devDependencies.playwright, undefined);
  assert.ok(pkg.devDependencies['@cucumber/cucumber']);
  assert.ok(raw.includes('\r\n') && raw.includes('    "name"'));
  assert.equal(fs.existsSync(path.join(root, 'cucumber.json')), false);
});

test('nao sobrescreve hooks existentes sem this.page, package.json invalido nem avisa playwright-bdd em silencio', (t) => {
  const root = project(t, {
    'package.json': '{ invalido',
    'tests/support/hooks.js': '// meu arquivo',
  });
  const result = new ProjectReadiness({ projectRoot: root }).ensure();
  assert.equal(fs.readFileSync(path.join(root, 'tests/support/hooks.js'), 'utf8'), '// meu arquivo');
  assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), '{ invalido');
  assert.ok(result.warnings.some((text) => /package\.json invalido/.test(text)));
  assert.ok(result.warnings.some((text) => /hooks\.js ja existe/.test(text)));

  const bdd = project(t, { 'package.json': JSON.stringify({ devDependencies: { 'playwright-bdd': '^8.0.0' } }) });
  const checks = new ProjectReadiness({ projectRoot: bdd }).check();
  assert.equal(status(checks, 'bdd'), 'warn');
});

test('runner playwright-bdd: cria package.json, playwright.config.js e nao exige hooks', (t) => {
  const root = project(t);
  const readiness = new ProjectReadiness({ projectRoot: root, runner: 'playwright-bdd' });
  const before = readiness.check();
  assert.equal(status(before, 'bdd'), 'missing');
  assert.equal(status(before, 'hooks'), undefined);

  const result = readiness.ensure();
  assert.deepEqual(result.created.sort(), ['package.json', 'playwright.config.js']);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'bddgen && playwright test');
  assert.ok(pkg.devDependencies['playwright-bdd'] && pkg.devDependencies['@playwright/test']);
  const config = fs.readFileSync(path.join(root, 'playwright.config.js'), 'utf8');
  assert.match(config, /defineBddConfig/);
  new vm.Script(Module.wrap(config));
  assert.equal(fs.existsSync(path.join(root, 'tests/support/hooks.js')), false);
  assert.equal(readiness.check().ready, true);
});

test('playwright.config existente sem defineBddConfig nao e sobrescrito', (t) => {
  const root = project(t, { 'playwright.config.ts': 'export default {};' });
  const result = new ProjectReadiness({ projectRoot: root, runner: 'playwright-bdd' }).ensure();
  assert.equal(fs.readFileSync(path.join(root, 'playwright.config.ts'), 'utf8'), 'export default {};');
  assert.equal(fs.existsSync(path.join(root, 'playwright.config.js')), false);
  assert.ok(result.warnings.some((text) => /defineBddConfig/.test(text)));
});

test('detectRunner: respeita a escolha e detecta playwright-bdd pelo projeto', (t) => {
  assert.equal(ProjectReadiness.detectRunner('/nao/existe', 'playwright-bdd'), 'playwright-bdd');
  assert.equal(ProjectReadiness.detectRunner('/nao/existe', 'auto'), 'cucumber');
  const bdd = project(t, { 'package.json': JSON.stringify({ devDependencies: { 'playwright-bdd': '^9.0.0' } }) });
  assert.equal(ProjectReadiness.detectRunner(bdd, 'auto'), 'playwright-bdd');
  const viaConfig = project(t, { 'playwright.config.ts': 'defineBddConfig({})' });
  assert.equal(ProjectReadiness.detectRunner(viaConfig, 'auto'), 'playwright-bdd');
  const cucumber = project(t, { 'package.json': JSON.stringify({ devDependencies: { '@cucumber/cucumber': '^11.0.0' } }) });
  assert.equal(ProjectReadiness.detectRunner(cucumber, 'auto'), 'cucumber');
});
