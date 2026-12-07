'use strict';

/**
 * Empacota a ferramenta em um unico executavel Windows e monta a pasta portatil.
 * Resultado: dist/qa-skill-recorder/ com o .exe e a configuracao (os cenarios vao para o projeto de destino).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const BUNDLE = path.join(DIST, 'qa-skill-recorder');
const EXE_NAME = 'qa-skill-recorder.exe';

function run(command, args) {
  execFileSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
}

function copyIfExists(from, to) {
  if (!fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return true;
}

function main() {
  fs.rmSync(BUNDLE, { recursive: true, force: true });
  fs.mkdirSync(BUNDLE, { recursive: true });

  console.log('> Empacotando com pkg...');
  run('npx', ['--yes', '@yao-pkg/pkg', '.', '--target', 'node20-win-x64', '--output', path.join(BUNDLE, EXE_NAME)]);

  copyIfExists(path.join(ROOT, 'qa-skill.config.json'), path.join(BUNDLE, 'qa-skill.config.json'));
  copyIfExists(path.join(ROOT, 'README.md'), path.join(BUNDLE, 'README.md'));

  fs.writeFileSync(
    path.join(BUNDLE, 'Iniciar Skill Recorder cucumber.cmd'),
    ['@echo off', `start "" "%~dp0${EXE_NAME}"`, ''].join('\r\n'),
    'utf8'
  );

  console.log(`\nPronto. Compartilhe a pasta: ${BUNDLE}`);
}

main();
