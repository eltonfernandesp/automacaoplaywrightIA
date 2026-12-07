'use strict';

const { execFile } = require('child_process');

const TIMEOUT_MS = 5 * 60 * 1000;

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: TIMEOUT_MS, windowsHide: false, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      // Codigo 1 = dialogo cancelado pelo usuario (osascript/zenity).
      if (error && error.code !== 1) return reject(error);
      resolve(String(stdout || '').trim());
    });
  });
}

/**
 * Abre o seletor de pasta nativo do sistema operacional.
 * @param {string} [initialPath] pasta inicial sugerida
 * @returns {Promise<string>} caminho escolhido ou '' se cancelado
 */
async function pickFolder(initialPath = '') {
  const start = typeof initialPath === 'string' ? initialPath.replace(/["\r\n]/g, '') : '';
  if (process.platform === 'darwin') {
    // System Events + activate traz o dialogo para a frente do navegador.
    const script = [
      'tell application "System Events"',
      'activate',
      'set f to choose folder with prompt "Selecione o Projeto Playwright de destino"',
      'return POSIX path of f',
      'end tell',
    ];
    const out = await run('osascript', script.flatMap((line) => ['-e', line]));
    return out.replace(/\/$/, '') || out;
  }
  if (process.platform === 'win32') {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
      '$d.Description = "Selecione o Projeto Playwright de destino";',
      `if ("${start}" -ne "" -and (Test-Path -LiteralPath "${start}")) { $d.SelectedPath = "${start}" }`,
      'if ($d.ShowDialog() -eq "OK") { [Console]::Out.Write($d.SelectedPath) }',
    ].join(' ');
    return run('powershell.exe', ['-NoProfile', '-STA', '-Command', ps]);
  }
  return run('zenity', ['--file-selection', '--directory', '--title=Selecione o Projeto Playwright de destino']);
}

module.exports = { pickFolder };
