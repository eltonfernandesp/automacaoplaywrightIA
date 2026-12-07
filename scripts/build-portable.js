'use strict';

/**
 * Monta a pasta portatil do Skill Recorder cucumber (modo offline, sem npm).
 *
 * Uso: node scripts/build-portable.js [--node-win <node.exe>] [--node-mac <node>]
 *
 * Gera UMA pasta unica, dist/QA-Skill-Recorder/, que funciona em Windows e macOS:
 *   Skill Recorder cucumber.exe / Iniciar.cmd   <- Windows
 *   Iniciar.command                             <- macOS (duplo clique)
 *   runtime/node.exe e runtime/node             <- runtimes Node embarcados
 *   bin/, src/, node_modules/playwright-core
 *
 * O runtime do computador que gera o build e embarcado para o SO dele (no Mac,
 * so se for um binario autonomo; o Node do Homebrew nao e). Para o outro SO,
 * informe --node-win / --node-mac, ou deixe o runtime ja existente na pasta
 * (ele e preservado entre builds). Sem runtime do Mac, o launcher usa o Node
 * instalado na maquina. Basta zipar a pasta e compartilhar com qualquer QA.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function readOption(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const HOST = process.platform === 'win32' ? 'win' : 'mac';
const BUNDLE = path.join(ROOT, 'dist', 'QA-Skill-Recorder');
const EXE_NAME = 'Skill Recorder cucumber.exe';

/** true se o binario so depende de bibliotecas do sistema (/usr/lib, /System). */
function isSelfContained(binary) {
  try {
    const output = execFileSync('otool', ['-L', binary], { encoding: 'utf8' });
    return output.split('\n').slice(1).every((line) => {
      const lib = line.trim().split(' ')[0];
      return !lib || lib.startsWith('/usr/lib/') || lib.startsWith('/System/');
    });
  } catch {
    return true;
  }
}

function copyDir(from, to, filter) {
  if (!fs.existsSync(from)) return;
  fs.cpSync(from, to, { recursive: true, filter });
}

function findCsc() {
  const bases = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework'),
  ];
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    const versions = fs.readdirSync(base).filter((name) => name.startsWith('v4.')).sort().reverse();
    for (const version of versions) {
      const csc = path.join(base, version, 'csc.exe');
      if (fs.existsSync(csc)) return csc;
    }
  }
  return null;
}

function buildLauncher() {
  const csc = findCsc();
  const target = path.join(BUNDLE, EXE_NAME);
  if (!csc) {
    console.warn('! csc.exe nao encontrado: sera gerado apenas o atalho .cmd.');
    return false;
  }
  execFileSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      `/win32icon:${path.join(ROOT, 'assets', 'qa-skill-recorder.ico')}`,
      '/reference:System.Windows.Forms.dll',
      `/out:${target}`,
      path.join(__dirname, 'Launcher.cs'),
    ],
    { stdio: 'inherit' }
  );
  return true;
}

function ensurePlaywright() {
  const local = path.join(ROOT, 'node_modules', 'playwright-core');
  if (fs.existsSync(path.join(local, 'package.json'))) return local;
  console.log('> playwright-core ausente, executando vendor-playwright...');
  execFileSync(process.execPath, [path.join(__dirname, 'vendor-playwright.js')], { stdio: 'inherit' });
  return local;
}

/**
 * Cria um atalho .lnk na raiz da ferramenta apontando para o executavel do bundle.
 * Usa o COM WScript.Shell via PowerShell (disponivel nativamente no Windows).
 */
function createShortcut(targetExe) {
  const shortcut = path.join(ROOT, 'Skill Recorder cucumber.lnk');
  const script = [
    "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('" + shortcut + "')",
    "$s.TargetPath = '" + targetExe + "'",
    "$s.WorkingDirectory = '" + path.dirname(targetExe) + "'",
    "$s.IconLocation = '" + targetExe + ",0'",
    "$s.Description = 'Skill Recorder cucumber - grava o teste manual e gera Gherkin + Playwright'",
    '$s.Save()',
  ].join('; ');

  try {
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { stdio: 'inherit' }
    );
    return shortcut;
  } catch (error) {
    console.warn('! Nao foi possivel criar o atalho:', error.message);
    return null;
  }
}

function main() {
  // Preserva a configuracao do QA (projectRoot, idioma...) entre builds. URLs nunca: ficam no env.js do projeto.
  const previousConfigPath = path.join(BUNDLE, 'qa-skill.config.json');
  let previousConfig = null;
  try {
    previousConfig = JSON.parse(fs.readFileSync(previousConfigPath, 'utf8'));
  } catch {
    previousConfig = null;
  }
  const previousReports = path.join(BUNDLE, 'reports');
  const reportsBackup = path.join(ROOT, 'dist', '.reports-backup');
  if (fs.existsSync(previousReports)) {
    fs.rmSync(reportsBackup, { recursive: true, force: true });
    fs.renameSync(previousReports, reportsBackup);
  }

  // Limpa o pacote, preservando runtimes e launchers .exe de builds anteriores (ex.: feitos no outro SO).
  fs.mkdirSync(BUNDLE, { recursive: true });
  for (const entry of fs.readdirSync(BUNDLE)) {
    if (entry === 'runtime' || entry.endsWith('.exe')) continue;
    fs.rmSync(path.join(BUNDLE, entry), { recursive: true, force: true });
  }

  console.log('> Copiando aplicacao...');
  copyDir(path.join(ROOT, 'src'), path.join(BUNDLE, 'src'));
  copyDir(path.join(ROOT, 'bin'), path.join(BUNDLE, 'bin'));
  copyDir(path.join(ROOT, 'assets'), path.join(BUNDLE, 'assets'));
  for (const file of ['qa-skill.config.json', 'package.json', 'README.md']) {
    const from = path.join(ROOT, file);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(BUNDLE, file));
  }
  if (previousConfig) {
    const { deepMerge, withoutUrls } = require('../src/infra/ConfigLoader');
    const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, 'qa-skill.config.json'), 'utf8'));
    const merged = withoutUrls(deepMerge(withoutUrls(defaults), withoutUrls(previousConfig)));
    fs.writeFileSync(previousConfigPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    console.log('> Configuracao anterior do QA preservada.');
  }
  if (fs.existsSync(reportsBackup)) fs.renameSync(reportsBackup, previousReports);

  console.log('> Copiando playwright-core...');
  const playwright = ensurePlaywright();
  copyDir(playwright, path.join(BUNDLE, 'node_modules', 'playwright-core'));

  console.log('> Embarcando runtimes Node...');
  fs.mkdirSync(path.join(BUNDLE, 'runtime'), { recursive: true });
  const winRuntime = path.join(BUNDLE, 'runtime', 'node.exe');
  const macRuntime = path.join(BUNDLE, 'runtime', 'node');

  const nodeWin = readOption('--node-win') || (HOST === 'win' ? process.execPath : null);
  if (nodeWin) fs.copyFileSync(nodeWin, winRuntime);
  else if (!fs.existsSync(winRuntime)) console.warn('! Sem runtime do Windows (use --node-win <node.exe>): Iniciar.cmd exigira Node instalado.');

  const nodeMac = readOption('--node-mac') || (HOST === 'mac' ? process.execPath : null);
  if (nodeMac && (readOption('--node-mac') || process.platform !== 'darwin' || isSelfContained(nodeMac))) {
    fs.copyFileSync(nodeMac, macRuntime);
    fs.chmodSync(macRuntime, 0o755);
  } else if (!fs.existsSync(macRuntime)) {
    console.warn('! Sem runtime do Mac autonomo (o Node do Homebrew nao serve): o macOS usara o Node instalado.');
    console.warn('  Para embarcar, baixe o binario oficial de nodejs.org e use --node-mac <caminho>.');
  }

  const launcher = path.join(BUNDLE, 'Iniciar.command');
  fs.writeFileSync(
    launcher,
    [
      '#!/bin/bash',
      'cd "$(dirname "$0")"',
      'NODE=./runtime/node',
      '[ -x "$NODE" ] || NODE="$(command -v node)"',
      'if [ -z "$NODE" ]; then',
      '  osascript -e \'display alert "Node.js nao encontrado" message "Instale o Node.js 20+ em nodejs.org e abra novamente."\' >/dev/null 2>&1',
      '  echo "Node.js nao encontrado. Instale em https://nodejs.org" >&2',
      '  exit 1',
      'fi',
      'exec "$NODE" bin/qa-skill.js "$@"',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.chmodSync(launcher, 0o755);

  let hasExe = fs.existsSync(path.join(BUNDLE, EXE_NAME));
  if (HOST === 'win') {
    console.log('> Compilando launcher nativo...');
    hasExe = buildLauncher() || hasExe;
  } else if (!hasExe) {
    console.warn('! Launcher .exe so e gerado ao rodar o build no Windows: use Iniciar.cmd.');
  }

  fs.writeFileSync(
    path.join(BUNDLE, 'Iniciar.cmd'),
    ['@echo off', 'cd /d "%~dp0"', 'runtime\\node.exe bin\\qa-skill.js %*', ''].join('\r\n'),
    'utf8'
  );

  if (hasExe && HOST === 'win') {
    console.log('> Criando atalho na pasta da ferramenta...');
    createShortcut(path.join(BUNDLE, EXE_NAME));
  }

  console.log(`\nPasta portatil pronta (Windows + macOS): ${BUNDLE}`);
  console.log(`Windows: ${hasExe ? `"${EXE_NAME}"` : 'Iniciar.cmd'}  |  macOS: Iniciar.command (se bloquear: xattr -dr com.apple.quarantine "<pasta>")`);
}

main();
