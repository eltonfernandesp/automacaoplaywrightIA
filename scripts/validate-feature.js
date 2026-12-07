'use strict';

// Valida a feature gerada com o parser real do Cucumber e com o matcher de expressoes.
// Garante que nenhum texto digitado pelo QA produza um parametro invalido.
const fs = require('fs');
const path = require('path');
const { GherkinValue } = require('../src/core/GherkinValue');

function resolveFromProject(moduleName, projectRoot) {
  return require(require.resolve(moduleName, { paths: [projectRoot] }));
}

function parseFeature(content, projectRoot) {
  const { AstBuilder, Parser, GherkinClassicTokenMatcher } = resolveFromProject(
    '@cucumber/gherkin',
    projectRoot
  );
  const { IdGenerator } = resolveFromProject('@cucumber/messages', projectRoot);
  const builder = new AstBuilder(IdGenerator.uuid());
  const parser = new Parser(builder, new GherkinClassicTokenMatcher());
  return parser.parse(content);
}

function buildMatchers(expressions, projectRoot) {
  const { CucumberExpression, ParameterTypeRegistry } = resolveFromProject(
    '@cucumber/cucumber-expressions',
    projectRoot
  );
  const registry = new ParameterTypeRegistry();
  return expressions.map((expression) => new CucumberExpression(expression, registry));
}

function main() {
  const featurePath = process.argv[2];
  const expressionsPath = process.argv[3];
  if (!featurePath || !expressionsPath || !process.argv[4]) {
    throw new Error('Uso: node scripts\\validate-feature.js <feature> <expressions.json> <projeto-de-destino>');
  }
  const projectRoot = path.resolve(process.argv[4]);

  const content = fs.readFileSync(featurePath, 'utf8');
  const document = parseFeature(content, projectRoot);

  const expressions = JSON.parse(fs.readFileSync(expressionsPath, 'utf8'));
  const matchers = buildMatchers(expressions, projectRoot);

  const steps = document.feature.children.flatMap((child) => child.scenario?.steps || []);
  let failures = 0;

  for (const step of steps) {
    const match = matchers.map((matcher) => matcher.match(step.text)).find(Boolean);
    const args = match ? match.map((arg) => arg.getValue(null)) : [];
    const table = step.dataTable ? step.dataTable.rows.length : 0;

    if (!match) {
      failures += 1;
      console.log(`  SEM STEP  ${step.keyword}${step.text}`);
      continue;
    }
    console.log(
      `  OK        ${step.keyword}${step.text}` +
        (args.length ? `\n              args=${JSON.stringify(args)}` : '') +
        (table ? `\n              tabela=${table} linha(s)` : '')
    );
  }

  const raw = content.match(/"((?:[^"\\]|\\.)*)"/g) || [];
  for (const token of raw) {
    const value = GherkinValue.unquote(token.slice(1, -1));
    if (value.includes('\n')) {
      failures += 1;
      console.log(`  QUEBRA DE LINHA no parametro: ${token}`);
    }
  }

  console.log(`\nSteps: ${steps.length} | Falhas: ${failures}`);
  process.exit(failures ? 1 : 0);
}

main();
