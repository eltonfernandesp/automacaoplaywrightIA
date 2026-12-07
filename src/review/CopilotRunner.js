'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const IS_WINDOWS = process.platform === 'win32';
const UNSAFE_CMD_CHARS = /["%\r\n]/;
const AUTH_ERROR = /no authentication information|not authenticated|authenticate with github|\/login|unauthori[sz]ed|401|not logged in|login required|api key|GEMINI_API_KEY|please set an auth method/i;

/** IAs suportadas: CLI de cada uma e a extensao correspondente no VS Code. */
const PROVIDERS = Object.freeze({
  copilot: { label: 'Copilot', cli: 'copilot', extension: 'github.copilot-chat', login: 'execute "copilot" e use /login' },
  claude: { label: 'Claude', cli: 'claude', extension: 'anthropic.claude-code', login: 'execute "claude" e faca login' },
  gemini: { label: 'Gemini', cli: 'gemini', extension: 'google.geminicodeassist', login: 'execute "gemini" e conclua a autenticacao' },
});
const PROVIDER_ORDER = Object.freeze(['copilot', 'claude', 'gemini']);
const MAX_CAPTURE = 2 * 1024 * 1024;

/**
 * Localiza executaveis no PATH. No Windows prioriza binarios nativos (.exe/.com)
 * sobre wrappers (.cmd/.bat), que exigem cmd.exe e regras de escape proprias.
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string|null}
 */
function findExecutable(name, env = process.env) {
  if (!name) return null;
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    return fs.existsSync(name) ? path.resolve(name) : null;
  }
  const dirs = String(env.PATH || env.Path || '')
    .split(path.delimiter)
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  if (!IS_WINDOWS) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // continua procurando
      }
    }
    return null;
  }

  const pathExt = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean);
  const native = pathExt.filter((ext) => ext === '.exe' || ext === '.com');
  const wrappers = pathExt.filter((ext) => !native.includes(ext));

  for (const group of [native, wrappers]) {
    for (const dir of dirs) {
      for (const ext of group) {
        const candidate = path.join(dir, `${name}${ext}`);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function quoteForCmd(arg) {
  const value = String(arg);
  if (UNSAFE_CMD_CHARS.test(value)) {
    throw new Error(`Argumento com caractere nao suportado pelo cmd.exe: ${value}`);
  }
  return /[\s&|<>^()]/.test(value) || value === '' ? `"${value}"` : value;
}

/** Monta o comando de spawn, encapsulando .cmd/.bat via cmd.exe com escape seguro. */
function buildSpawnSpec(executable, args) {
  if (IS_WINDOWS && /\.(cmd|bat)$/i.test(executable)) {
    const commandLine = [executable, ...args].map(quoteForCmd).join(' ');
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${commandLine}"`],
      options: { windowsVerbatimArguments: true },
    };
  }
  return { file: executable, args, options: {} };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (IS_WINDOWS) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else child.kill('SIGKILL');
  } catch {
    // processo ja encerrado
  }
}

/**
 * Executa um processo capturando a saida, com timeout e encerramento da arvore de processos.
 * @returns {Promise<{code: number|null, output: string, timedOut: boolean, error?: Error}>}
 */
function runProcess(executable, args, { cwd, timeoutMs = 0, env = process.env, onOutput, signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: null, output: '', timedOut: false, error: signal.reason });
      return;
    }
    let spec;
    try {
      spec = buildSpawnSpec(executable, args);
    } catch (error) {
      resolve({ code: null, output: '', timedOut: false, error });
      return;
    }

    let output = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    const abort = () => killTree(child);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve({ output, timedOut, ...result });
    };

    let child;
    try {
      child = spawn(spec.file, spec.args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...spec.options,
      });
    } catch (error) {
      finish({ code: null, error });
      return;
    }

    const capture = (chunk) => {
      const text = chunk.toString('utf8');
      if (output.length < MAX_CAPTURE) output += text;
      try {
        onOutput?.(text);
      } catch {
        // callback de progresso nunca deve derrubar a execucao
      }
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.on('error', (error) => finish({ code: null, error }));
    child.on('close', (code) => finish({ code }));

    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killTree(child);
          }, timeoutMs)
        : null;
  });
}

/**
 * Integra com o GitHub Copilot por dois canais:
 *  - Copilot CLI (`copilot -p`): execucao autonoma e aguardada (edita e grava relatorio);
 *  - Copilot Chat do VS Code (`code chat -m agent`): abre a revisao no editor para o QA aprovar.
 */
class CopilotRunner {
  /**
   * @param {object} [options]
   * @param {string} [options.cliPath] caminho/nome do Copilot CLI (padrao: "copilot")
   * @param {string} [options.codePath] caminho/nome do VS Code CLI (padrao: "code")
   * @param {string} [options.model]
   * @param {typeof runProcess} [options.run] injetavel para testes
   * @param {typeof findExecutable} [options.find] injetavel para testes
   */
  constructor({ cliPath = '', codePath = '', model = '', run = runProcess, find = findExecutable } = {}) {
    this.cliPath = cliPath;
    this.codePath = codePath;
    this.model = model;
    this.run = run;
    this.find = find;
  }

  detect() {
    return {
      cli: this.find(this.cliPath || 'copilot'),
      vscode: this.find(this.codePath || 'code'),
    };
  }

  /** Executavel da CLI de uma IA (Claude/Gemini) no PATH; o Copilot usa detect(). */
  findProviderCli(provider) {
    const meta = PROVIDERS[provider];
    return meta ? this.find(meta.cli) : null;
  }

  /** Extensoes instaladas no VS Code (ids em minusculas); vazio se nao for possivel listar. */
  async listExtensions(executable) {
    const result = await this.run(executable, ['--list-extensions'], { timeoutMs: 30000 });
    if (result.code !== 0) return new Set();
    return new Set(String(result.output).split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean));
  }

  /** Argumentos da CLI da IA: permite apenas leitura/escrita de arquivos (sem shell). */
  cliArgs({ prompt, extraDirs = [], shareFile = '', provider = 'copilot' }) {
    if (provider === 'claude') {
      const args = ['-p', prompt, '--permission-mode', 'acceptEdits', '--disallowedTools', 'Bash'];
      for (const dir of extraDirs) args.push('--add-dir', dir);
      if (this.model) args.push('--model', this.model);
      return args;
    }
    if (provider === 'gemini') {
      const args = ['-p', prompt, '--approval-mode', 'auto_edit'];
      for (const dir of extraDirs) args.push('--include-directories', dir);
      if (this.model) args.push('-m', this.model);
      return args;
    }
    const args = [
      '-p',
      prompt,
      '--allow-tool=write',
      '--deny-tool=shell',
      '--no-ask-user',
      '--no-color',
      '--no-auto-update',
      '--disable-builtin-mcps',
    ];
    for (const dir of extraDirs) args.push('--add-dir', dir);
    if (this.model) args.push('--model', this.model);
    if (shareFile) args.push(`--share=${shareFile}`);
    return args;
  }

  /**
   * @returns {Promise<{ok: boolean, code: number|null, output: string, timedOut: boolean, authError: boolean, error?: string}>}
   */
  async runCli({ executable, prompt, cwd, extraDirs, shareFile, timeoutMs, onOutput, signal, provider = 'copilot' }) {
    const result = await this.run(executable, this.cliArgs({ prompt, extraDirs, shareFile, provider }), {
      cwd,
      timeoutMs,
      onOutput,
      signal,
    });
    const authError = result.code !== 0 && AUTH_ERROR.test(result.output || '');
    return {
      ok: result.code === 0 && !result.timedOut && !result.error,
      code: result.code,
      output: result.output || '',
      timedOut: result.timedOut,
      authError,
      error: result.error?.message,
    };
  }

  /** Abre a revisao no Copilot Chat (modo agente) do VS Code, com os arquivos como contexto. */
  async openInVsCode({ executable, prompt, cwd, attachFiles = [], signal, provider = 'copilot' }) {
    if (provider === 'gemini') {
      return { ok: false, code: null, output: '', error: 'o Gemini nao tem integracao por linha de comando com o chat do VS Code; use o canal CLI' };
    }
    let args = ['chat', '-m', 'agent'];
    if (provider === 'claude') {
      args = ['--open-url', `vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(prompt)}`];
    } else {
      for (const file of attachFiles) {
        if (file && fs.existsSync(file)) args.push('-a', file);
      }
      args.push(prompt);
    }
    const result = await this.run(executable, args, { cwd, timeoutMs: 60000, signal });
    return {
      ok: result.code === 0 && !result.timedOut && !result.error,
      code: result.code,
      output: result.output || '',
      error: result.error?.message,
    };
  }
}

module.exports = { CopilotRunner, PROVIDERS, PROVIDER_ORDER, findExecutable, buildSpawnSpec, runProcess, quoteForCmd };
