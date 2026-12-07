'use strict';

// Verifica os steps do projeto de destino informado explicitamente.
const path = require('path');
const { StepRepository } = require('../src/generator/StepRepository');

if (!process.argv[2]) throw new Error('Uso: node scripts\\check-reuse.js <projeto-de-destino>');
const projectRoot = path.resolve(process.argv[2]);
const repository = new StepRepository({ projectRoot, scanDirs: ['tests/step_definitions'] });
repository.load();

console.log(`projectRoot: ${projectRoot}`);
console.log(`steps indexados: ${repository.entries.length}`);

const samples = [
  'I am authenticated "qa@example.test" "segredo"',
  'I access the "Home" page',
  'I click on "Salvar"',
  'I fill "Codigo" with "ABC"',
];

for (const text of samples) {
  const match = repository.findMatch(text);
  console.log(` ${match ? 'REUSA ' : 'GERAR '} | ${text}${match ? ` -> ${path.basename(match.file)}` : ''}`);
}
