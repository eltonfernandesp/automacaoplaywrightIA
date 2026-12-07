'use strict';

/**
 * Copia o playwright-core para o node_modules local da ferramenta.
 * Necessario para empacotar o .exe em ambientes sem acesso ao registro npm.
 *
 * Uso: node scripts/vendor-playwright.js [caminho-do-node_modules-de-origem]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(ROOT, 'node_modules', 'playwright-core');

/** Usa a dependencia local ou uma origem informada explicitamente. */
function findSource(explicit) {
  if (explicit) return path.resolve(explicit, 'playwright-core');
  return fs.existsSync(path.join(TARGET, 'package.json')) ? TARGET : null;
}

function main() {
  const source = findSource(process.argv[2]);
  if (!source || !fs.existsSync(source)) {
    console.error(
      'playwright-core nao encontrado. Rode "npm install" ou informe o node_modules de origem:\n' +
        '  node scripts/vendor-playwright.js C:\\caminho\\do\\projeto\\node_modules'
    );
    process.exit(1);
  }
  if (path.resolve(source) === path.resolve(TARGET)) {
    console.log('playwright-core ja esta no node_modules local.');
    return;
  }

  fs.rmSync(TARGET, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(TARGET), { recursive: true });
  fs.cpSync(source, TARGET, { recursive: true });

  const version = JSON.parse(fs.readFileSync(path.join(TARGET, 'package.json'), 'utf8')).version;
  console.log(`playwright-core ${version} copiado de ${source}`);
}

main();
