'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const { ReuseAnalyzer, parseGeneratedSelectors, INFRA_FILES } = require('./ReuseAnalyzer');
const { validatePathContainment } = require('../utils/path-validator');
const { CopilotPromptBuilder } = require('./CopilotPromptBuilder');
const { CopilotRunner, PROVIDERS, PROVIDER_ORDER } = require('./CopilotRunner');
const { CucumberDryRun } = require('./CucumberDryRun');
const { StepRepository } = require('../generator/StepRepository');
const { PageObjectGenerator } = require('../generator/PageObjectGenerator');
const { hasGeneratedMarker } = require('../core/generatedMarker');

const Mode = Object.freeze({ AUTO: 'auto', CLI: 'cli', VSCODE: 'vscode', ANALYSIS: 'analysis', OFF: 'off' });
const MAX_REPORT_CHARS = 20000;
const QUOTED = /"((?:\\.|[^"\\])*)"/g;
/** Regenerados pela ferramenta: o Copilot nao pode altera-los. */
const PROTECTED_INFRA = ['SelectorCatalog.js', 'UrlCatalog.js'];
const TRACKED_EXTENSIONS = ['.js', '.ts', '.mjs', '.cjs', '.feature', '.json'];
const DEFAULT_EDITABLE_DIRS = ['tests/pages', 'tests/step_definitions', 'tests/utils'];

const toPosix = (value) => String(value || '').replace(/\\/g, '/');
const keyOf = (file) => path.resolve(file).toLowerCase();
const readSafe = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const listFiles = (dir, ext) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(ext))
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
};
const walkFiles = (dir, extensions) => {
  const result = [];
  const visit = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) visit(full);
      } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
        result.push(full);
      }
    }
  };
  visit(dir);
  return result;
};
const isInside = (root, target) => {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** Verifica se um arquivo CommonJS compila (sem executa-lo). */
function checkJsSyntax(content, fileName) {
  try {
    // eslint-disable-next-line no-new
    new vm.Script(`(function (exports, require, module, __filename, __dirname) {\n${content}\n})`, {
      filename: fileName,
    });
    return null;
  } catch (error) {
    return `${path.basename(fileName)}: ${error.message}`;
  }
}

/** Nomes exportados em `module.exports = { a, b: c }` e `module.exports.x = ...`. */
function exportedNames(source) {
  const names = new Set();
  const text = String(source || '');
  const block = /module\.exports\s*=\s*\{([\s\S]*?)\}\s*;?/.exec(text);
  if (block) {
    for (const item of block[1].split(',')) {
      const name = /^\s*(?:\/\/[^\n]*\n\s*)*([A-Za-z_$][\w$]*)/.exec(item);
      if (name) names.add(name[1]);
    }
  }
  for (const match of text.matchAll(/module\.exports\.([A-Za-z_$][\w$]*)\s*=/g)) names.add(match[1]);
  return names;
}

/** Strings entre aspas duplas nas linhas de step de uma feature (candidatas a label). */
function quotedStepValues(featureContent) {
  const values = new Set();
  for (const line of String(featureContent || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || /^(Feature|Funcionalidade|Scenario|Cenario|Cenário|@)/i.test(trimmed)) continue;
    for (const match of trimmed.matchAll(QUOTED)) values.add(match[1].replace(/\\(.)/g, '$1'));
    if (trimmed.startsWith('|')) {
      for (const cell of trimmed.split('|').map((item) => item.trim()).filter(Boolean)) values.add(cell);
    }
  }
  return values;
}

/** Metodos declarados no corpo de uma classe (indentacao de 2 espacos). */
function classMethodNames(content) {
  const names = new Set();
  const pattern = /^ {2}(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm;
  for (const match of String(content || '').matchAll(pattern)) {
    if (!['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(match[1])) names.add(match[1]);
  }
  return names;
}

/**
 * Orquestra a revisao pos-geracao com o GitHub Copilot:
 *   analise deterministica -> prompt (contexto QA Senior) -> Copilot (CLI ou Chat)
 *   -> validacao (sintaxe, labels, API, cucumber --dry-run) -> rollback ou limpeza.
 * Executa em segundo plano; o estado fica disponivel em `status()`.
 */
class CopilotReviewService {
  /**
   * @param {object} deps
   * @param {() => object} deps.getConfig retorna a configuracao atual
   * @param {import('../core/ports').Logger} [deps.logger]
   * @param {CopilotRunner} [deps.runner]
   * @param {{run: Function}} [deps.dryRunner] validador cucumber (injetavel em testes)
   */
  constructor({ getConfig, logger, runner, dryRunner } = {}) {
    this.getConfig = getConfig;
    this.logger = logger;
    this.runner = runner || null;
    this.dryRunner = dryRunner || new CucumberDryRun({ logger });
    this.job = null;
    this.promise = null;
    this.pendingValidation = null;
    this.controller = null;
    this.resetting = false;
  }

  get settings() {
    const config = this.getConfig?.() || {};
    return {
      enabled: true,
      mode: Mode.AUTO,
      ai: 'auto',
      timeoutSeconds: 900,
      model: '',
      cliPath: '',
      codePath: '',
      allowEditExistingCode: true,
      editableDirs: DEFAULT_EDITABLE_DIRS,
      dryRun: true,
      cucumberConfig: 'cucumber.json',
      dryRunPaths: ['tests/features/**/*.feature'],
      dryRunTimeoutSeconds: 300,
      extraInstructions: '',
      ...(config.copilotReview || {}),
      scanPageDirs: config.reuse?.scanPageDirs || ['tests/pages'],
      scanStepDirs: config.reuse?.scanStepDirs || ['tests/step_definitions'],
    };
  }

  #runner(settings) {
    return this.runner || new CopilotRunner({ cliPath: settings.cliPath, codePath: settings.codePath, model: settings.model });
  }

  get isRunning() {
    return this.resetting || this.job?.status === 'running';
  }

  get hasPendingValidation() {
    return Boolean(this.pendingValidation);
  }

  resumePending({ projectRoot, sessionsDir }) {
    if (this.resetting || this.job || this.pendingValidation) return;
    const checkpointDir = validatePathContainment(sessionsDir, path.join(sessionsDir, 'copilot'));
    const checkpoints = listFiles(checkpointDir, '.checkpoint.json').sort().reverse();
    for (const file of checkpoints) {
      const safeFile = validatePathContainment(checkpointDir, file);
      const saved = JSON.parse(fs.readFileSync(safeFile, 'utf8'));
      if (!saved.pending || keyOf(saved.context.projectRoot) !== keyOf(projectRoot)) continue;
      this.job = {
        ...saved.job,
        sessionsDir,
        status: 'dispatched',
        message: 'Revisao recuperada. Termine as edicoes e clique em Validar revisao.',
      };
      this.pendingValidation = {
        ...saved.context,
        snapshot: new Map(saved.context.snapshot),
        labelsBefore: new Set(saved.context.labelsBefore),
      };
      return;
    }
  }

  async validatePending() {
    if (this.isRunning) throw new Error('Aguarde a revisao em andamento.');
    if (!this.pendingValidation) throw new Error('Nenhuma revisao pendente para validar.');
    const context = this.pendingValidation;
    this.controller = new AbortController();
    this.job.status = 'running';
    this.job.message = 'Validando contratos legados e steps...';
    this.promise = this.#validatePending(context).catch((error) => {
      if (error === this.controller.signal.reason) return;
      if (this.controller.signal.aborted) throw error;
      this.#finish('validation_failed', `Falha na validacao: ${error.message}`, { errors: [error.message] });
    });
    await this.promise;
    return this.status();
  }

  async reset({ projectRoot, sessionsDir }) {
    if (this.resetting) throw new Error('A limpeza da revisao ja esta em andamento.');
    this.resetting = true;
    try {
      this.controller?.abort();
      if (this.promise) await this.promise;
      const directory = validatePathContainment(sessionsDir, path.join(sessionsDir, 'copilot'));
      let entries;
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        entries = [];
      }
      // Descarta todos os checkpoints pendentes do projeto, nao apenas o mais recente.
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.checkpoint.json')) continue;
        const file = validatePathContainment(directory, path.join(directory, entry.name));
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!saved.pending || keyOf(saved.context.projectRoot) !== keyOf(projectRoot)) continue;
        saved.pending = false;
        saved.job.status = 'discarded';
        saved.job.finishedAt = new Date().toISOString();
        saved.job.message = 'Revisao descartada ao limpar acoes.';
        fs.writeFileSync(file, `${JSON.stringify(saved)}\n`, 'utf8');
      }
      this.job = null;
      this.promise = null;
      this.pendingValidation = null;
      this.controller = null;
      this.logger?.info?.('Estado da revisao e checkpoints pendentes limpos.');
      return this.status();
    } finally {
      this.resetting = false;
    }
  }

  async #validatePending(context) {
    const errors = this.#validationErrors(context);
    if (!errors.length && context.settings.dryRun) {
      const after = await this.#dryRun(context.projectRoot, context.settings);
      errors.push(...(after.ok ? CucumberDryRun.compare(context.baseline, after)
        : [`cucumber --dry-run indisponivel ou falhou: ${after.error}`]));
    }
    if (errors.length) {
      this.job.errors = [];
      this.#finish('validation_failed', 'Validacao falhou. Corrija os problemas e valide novamente; novas geracoes continuam bloqueadas.', { errors });
      return;
    }
    const removedFiles = context.artifacts.keepPage ? [] : this.#removeEmptyPage(context.artifacts.pageFile, context.artifacts.pagesDir);
    const changedFiles = this.#changedFiles(context.projectRoot, context.snapshot, context.editableDirs, context.artifacts)
      .filter((file) => !removedFiles.includes(file));
    this.job.errors = [];
    this.#finish('done', 'Revisao validada: contratos legados preservados.', { changedFiles, removedFiles });
  }

  async #prepareValidation({ projectRoot, artifacts, settings }) {
    const editableDirs = this.#editableDirs(projectRoot, artifacts, settings);
    const snapshot = this.#snapshot(projectRoot, editableDirs, artifacts);
    const runtimeBefore = this.#runtimeLabels(projectRoot, artifacts);
    const context = {
      projectRoot, artifacts, settings, editableDirs, snapshot,
      featureBefore: readSafe(validatePathContainment(projectRoot, artifacts.featureFile)) || '',
      labelsBefore: runtimeBefore || this.#fileLabels(artifacts.pagesDir),
      runtimeLabels: Boolean(runtimeBefore),
      baseline: null,
    };
    if (settings.dryRun) {
      this.job.message = 'Validando linha de base (cucumber --dry-run)...';
      context.baseline = await this.#dryRun(projectRoot, settings);
      if (!context.baseline.ok) this.job.warnings.push(`Linha de base cucumber indisponivel: ${context.baseline.error}`);
    }
    this.pendingValidation = context;
    this.#saveCheckpoint(true);
    return context;
  }

  #validationErrors(context) {
    const labelsOf = context.runtimeLabels
      ? () => this.#runtimeLabels(context.projectRoot, context.artifacts) || new Set()
      : () => this.#fileLabels(context.artifacts.pagesDir);
    return this.#validate({ ...context, labelsOf });
  }

  #saveCheckpoint(pending) {
    if (!this.pendingValidation || !this.job?.checkpointFile || !this.job.sessionsDir) return;
    const context = this.pendingValidation;
    const saved = {
      pending, job: this.job,
      context: { ...context, snapshot: [...context.snapshot], labelsBefore: [...context.labelsBefore] },
    };
    try {
      const checkpointDir = path.dirname(this.job.checkpointFile);
      const safeDir = validatePathContainment(this.job.sessionsDir, checkpointDir);
      const safeFile = validatePathContainment(this.job.sessionsDir, this.job.checkpointFile);
      fs.mkdirSync(safeDir, { recursive: true });
      fs.writeFileSync(safeFile, `${JSON.stringify(saved)}\n`, 'utf8');
    } catch (error) {
      this.logger?.error?.(`Failed to save checkpoint: ${error.message}`);
    }
  }

  status() {
    return this.job ? { ...this.job } : { status: 'idle' };
  }

  /** Aguarda a revisao corrente (usado em testes/CLI). */
  async wait() {
    if (this.promise) await this.promise;
    return this.status();
  }

  /**
   * Inicia a revisao em segundo plano.
   * @param {object} params
   * @param {string} params.projectRoot
   * @param {string} params.sessionsDir
   * @param {string} params.slug
   * @param {{pageFile: string, featureFile: string, stepsFile?: string, pagesDir: string, supportDir?: string, stepsDir: string, featureDir: string}} params.artifacts
   * @param {string} [params.mode] sobrescreve o modo configurado
   * @param {string} [params.ai] auto | copilot | claude | gemini
   */
  start({ projectRoot, sessionsDir, slug, artifacts, mode, ai }) {
    this.resumePending({ projectRoot, sessionsDir });
    if (this.hasPendingValidation) throw new Error('Valide a revisao pendente antes de iniciar outra revisao.');
    if (this.isRunning) throw new Error('Ja existe uma revisao do Copilot em andamento. Aguarde a conclusao.');
    if (!artifacts?.pageFile) {
      throw new Error('Page Object gerado nao encontrado para revisao. Gere os artefatos novamente.');
    }
    const safeArtifacts = {
      ...artifacts,
      pageFile: validatePathContainment(projectRoot, artifacts.pageFile),
    };
    if (!fs.existsSync(safeArtifacts.pageFile)) {
      throw new Error('Page Object gerado nao encontrado para revisao. Gere os artefatos novamente.');
    }

    if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new Error('Identificador de sessao invalido para revisao.');
    }

    const settings = { ...this.settings };
    if (artifacts?.runner === 'playwright-bdd') {
      // Sem cucumber-js: a validacao equivalente e o proprio `npx bddgen`.
      settings.dryRun = false;
      settings.extraInstructions = [
        settings.extraInstructions,
        'O projeto usa playwright-bdd (nao @cucumber/cucumber): steps com createBdd() de "playwright-bdd", fixtures ({ page }) em vez de this, sem hooks do Cucumber.',
      ].filter(Boolean).join('\n');
    }
    const normalized = { ...safeArtifacts, supportDir: safeArtifacts.supportDir || safeArtifacts.pagesDir };
    this.#editableDirs(projectRoot, normalized, settings);
    const effectiveMode = String(mode || settings.mode || Mode.AUTO).toLowerCase();
    const effectiveAi = String(ai || settings.ai || 'auto').toLowerCase();
    if (effectiveAi !== 'auto' && !PROVIDERS[effectiveAi]) throw new Error(`IA desconhecida: ${effectiveAi}.`);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const baseName = validatePathContainment(
      sessionsDir,
      path.join(sessionsDir, 'copilot', `${slug}-${stamp}`)
    );

    this.job = {
      id: `${slug}-${stamp}`,
      sessionsDir,
      status: 'running',
      mode: effectiveMode,
      ai: effectiveAi,
      provider: null,
      channel: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      message: 'Analisando reaproveitamento...',
      promptFile: `${baseName}.prompt.md`,
      analysisFile: `${baseName}.analysis.json`,
      reportFile: `${baseName}.review.md`,
      logFile: validatePathContainment(sessionsDir, 'copilot/review.log'),
      checkpointFile: `${baseName}.checkpoint.json`,
      summary: null,
      changedFiles: [],
      removedFiles: [],
      revertedOutside: [],
      warnings: [],
      errors: [],
      report: '',
    };
    this.controller = new AbortController();
    this.controller = new AbortController();
    this.promise = this.#execute({ projectRoot, artifacts: normalized, settings, mode: effectiveMode, ai: effectiveAi }).catch((error) => {
      if (error === this.controller.signal.reason) return;
      if (this.controller.signal.aborted) throw error;
      this.logger?.error?.('Revisao do Copilot falhou:', error.message);
      this.#finish('failed', `Falha inesperada: ${error.message}`, { errors: [error.message] });
    });
    return this.status();
  }

  async #execute({ projectRoot, artifacts, settings, mode, ai = 'auto' }) {
    const job = this.job;
    const promptFile = validatePathContainment(job.sessionsDir, job.promptFile);
    const analysisFile = validatePathContainment(job.sessionsDir, job.analysisFile);
    const reportFile = validatePathContainment(job.sessionsDir, job.reportFile);
    await fs.promises.mkdir(path.dirname(promptFile), { recursive: true });
    this.controller.signal.throwIfAborted();

    // 1) Analise deterministica (sempre executa, mesmo sem Copilot disponivel)
    const analysis = new ReuseAnalyzer({
      projectRoot,
      pagesDir: artifacts.pagesDir,
      scanPageDirs: settings.scanPageDirs,
      logger: this.logger,
    }).analyze({ pageFile: artifacts.pageFile, labels: artifacts.reviewLabels });
    job.summary = analysis.summary;
    await fs.promises.writeFile(analysisFile, `${JSON.stringify(analysis, null, 2)}\n`, 'utf8');
    this.controller.signal.throwIfAborted();

    // 2) Prompt em arquivo (auditavel e sem limite de linha de comando)
    const prompt = new CopilotPromptBuilder().build({
      projectRoot,
      artifacts,
      analysis,
      reportFile,
      protectedFiles: PROTECTED_INFRA.map((name) => path.join(artifacts.supportDir, name)),
      allowEditExistingCode: settings.allowEditExistingCode !== false,
      editableDirs: this.#editableDirs(projectRoot, artifacts, settings).map((dir) => toPosix(path.relative(projectRoot, dir)) || '.'),
      dryRun: Boolean(settings.dryRun),
      extraInstructions: settings.extraInstructions,
      reviewContext: this.#reviewContext(projectRoot, artifacts),
    });
    await fs.promises.writeFile(promptFile, prompt, 'utf8');
    this.controller.signal.throwIfAborted();

    if (mode === Mode.OFF || mode === Mode.ANALYSIS) {
      return this.#finish('done', `Analise concluida (${analysis.summary.reusable} seletor(es) reaproveitavel(is)). Copilot nao acionado.`, {
        channel: 'analysis',
      });
    }

    const runner = this.#runner(settings);
    const available = runner.detect();
    const promptRef = isInside(projectRoot, promptFile) ? toPosix(path.relative(projectRoot, promptFile)) : toPosix(promptFile);
    const shortPrompt = `Leia o arquivo ${promptRef} e execute integralmente as instrucoes dele.`;

    const tryCli = mode === Mode.CLI || mode === Mode.AUTO;
    const tryVsCode = mode === Mode.VSCODE || mode === Mode.AUTO;
    const providers = ai === 'auto' ? PROVIDER_ORDER : [ai];
    const names = providers.map((provider) => PROVIDERS[provider].label).join('/');

    if (tryCli) {
      for (const provider of providers) {
        const executable = provider === 'copilot' ? available.cli : runner.findProviderCli?.(provider);
        if (!executable) continue;
        job.channel = 'cli';
        job.provider = provider;
        const outcome = await this.#runCli({ runner, executable, projectRoot, artifacts, prompt: shortPrompt, settings, provider });
        if (outcome !== 'fallback') return undefined;
      }
      if (mode === Mode.CLI) {
        return this.#finish('unavailable', `CLI de ${names} nao encontrada no PATH (ou nao autenticada). Instale/autentique a CLI ou use o modo VS Code.`, {
          channel: 'cli',
        });
      }
    }

    if (tryVsCode && available.vscode) {
      const provider = await this.#vscodeProvider(runner, available.vscode, providers);
      const label = PROVIDERS[provider].label;
      await this.#prepareValidation({ projectRoot, artifacts, settings });
      job.channel = 'vscode';
      job.provider = provider;
      job.message = `Abrindo revisao no ${label} do VS Code...`;
      const result = await runner.openInVsCode({
        signal: this.controller.signal,
        executable: available.vscode,
        provider,
        // Caminho absoluto: a janela do VS Code pode nao estar com o projeto aberto.
        prompt: `Leia o arquivo ${toPosix(promptFile)} e execute integralmente as instrucoes dele no projeto ${toPosix(projectRoot)}.`,
        cwd: projectRoot,
        attachFiles: [promptFile],
      });
      this.controller.signal.throwIfAborted();
      await this.#appendLog(`[vscode:${provider}] exit=${result.code}\n${result.output}`);
      if (!result.ok) {
        this.#saveCheckpoint(false);
        this.pendingValidation = null;
        return this.#finish('failed', `Nao foi possivel abrir ${provider === 'copilot' ? 'o Copilot Chat' : `o ${label}`} no VS Code: ${result.error || `codigo ${result.code}`}.`, {
          errors: [result.error || result.output].filter(Boolean),
        });
      }
      return this.#finish(
        'dispatched',
        `Revisao enviada ao ${label} no VS Code. Ao terminar as edicoes, clique em Validar revisao; novas geracoes ficam bloqueadas ate a validacao.`
      );
    }

    const previous = job.errors.length ? ` (${job.errors.join(' | ')})` : '';
    return this.#finish(
      'unavailable',
      `Nenhuma IA disponivel (${names}: CLI ou VS Code "code" no PATH)${previous}. Analise e prompt gravados para uso manual.`
    );
  }

  /** Escolhe a IA do VS Code: a primeira da lista com extensao instalada (Gemini nao tem integracao de chat via CLI). */
  async #vscodeProvider(runner, executable, providers) {
    if (providers.length === 1) return providers[0];
    const extensions = typeof runner.listExtensions === 'function' ? await runner.listExtensions(executable) : new Set();
    const installed = providers.find((provider) => provider !== 'gemini' && extensions.has(PROVIDERS[provider].extension));
    return installed || (providers.includes('copilot') ? 'copilot' : providers[0]);
  }

  #reviewContext(projectRoot, artifacts) {
    const featureFile = validatePathContainment(projectRoot, artifacts.featureFile);
    const feature = fs.readFileSync(featureFile, 'utf8');
    const prefix = artifacts.featurePrefix;
    const start = artifacts.featureExisted && typeof prefix === 'string' && feature.startsWith(prefix)
      ? prefix.length : 0;
    const featureStartLine = feature.slice(0, start).split('\n').length;
    const pendingLines = artifacts.featureStepsFile
      ? fs.readFileSync(validatePathContainment(projectRoot, artifacts.featureStepsFile), 'utf8').split(/\r?\n/)
        .flatMap((line, index) => /^\s*(?:return\s+(['"])pending\1|throw\s+new\s+Error\(\s*(['"])pending\2\s*\))\s*;?\s*$/.test(line) ? [index + 1] : [])
      : null;
    return { featureStartLine, featureEndLine: feature.split('\n').length, pendingLines };
  }

  /** @returns {Promise<'done'|'fallback'>} */
  async #runCli({ runner, executable, projectRoot, artifacts, prompt, settings, provider = 'copilot' }) {
    const meta = PROVIDERS[provider];
    const job = this.job;
    const promptFile = validatePathContainment(job.sessionsDir, job.promptFile);
    const context = await this.#prepareValidation({ projectRoot, artifacts, settings });
    const { editableDirs, snapshot, baseline } = context;
    const gitBefore = this.#gitState(projectRoot);

    job.message = `${meta.label} CLI integrando e revisando o codigo...`;
    const extraDirs = [path.dirname(promptFile)].filter((dir) => !isInside(projectRoot, dir));
    const result = await runner.runCli({
      signal: this.controller.signal,
      provider,
      executable,
      prompt,
      cwd: projectRoot,
      extraDirs,
      timeoutMs: Math.max(60, Number(settings.timeoutSeconds) || 900) * 1000,
      onOutput: (text) => this.#appendLog(text),
    });

    job.revertedOutside = this.#revertOutside(gitBefore, editableDirs, artifacts);
    if (job.revertedOutside.length) {
      job.warnings.push(`Alteracoes fora das pastas permitidas foram desfeitas: ${job.revertedOutside.map((file) => toPosix(path.relative(projectRoot, file))).join(', ')}`);
    }

    if (this.controller.signal.aborted) {
      this.#restore(snapshot, editableDirs, artifacts, projectRoot);
      this.controller.signal.throwIfAborted();
    }

    if (!result.ok) {
      const restored = this.#restore(snapshot, editableDirs, artifacts, projectRoot);
      const reason = result.timedOut
        ? `tempo limite de ${settings.timeoutSeconds}s excedido`
        : result.authError
          ? `${meta.label} CLI nao autenticada (${meta.login})`
          : result.error || `codigo de saida ${result.code}`;
      job.errors.push(`${meta.label} CLI: ${reason}`);
      if (result.authError && job.mode === Mode.AUTO) {
        this.#saveCheckpoint(false);
        this.pendingValidation = null;
        this.logger?.warn?.(`${meta.label} CLI indisponivel (${reason}). Tentando a proxima opcao.`);
        return 'fallback';
      }
      this.#finish('failed', `${meta.label} CLI falhou: ${reason}.${restored ? ' Arquivos restaurados.' : ''}`);
      return 'done';
    }

    job.message = `Validando alteracoes do ${meta.label}...`;
    const validationErrors = this.#validationErrors(context);
    const removedFiles = validationErrors.length || artifacts.keepPage ? [] : this.#removeEmptyPage(artifacts.pageFile, artifacts.pagesDir);

    if (!validationErrors.length && baseline) {
      job.message = 'Validando steps (cucumber --dry-run)...';
      let after;
      try {
        after = await this.#dryRun(projectRoot, settings);
      } catch (error) {
        if (this.controller.signal.aborted) this.#restore(snapshot, editableDirs, artifacts, projectRoot);
        throw error;
      }
      validationErrors.push(...(after.ok ? CucumberDryRun.compare(baseline, after)
        : [`cucumber --dry-run indisponivel ou falhou: ${after.error}`]));
    }

    if (validationErrors.length) {
      this.#restore(snapshot, editableDirs, artifacts, projectRoot);
      this.#finish('reverted', `Alteracoes do ${meta.label} desfeitas: a validacao encontrou problemas.`, { errors: validationErrors });
      return 'done';
    }

    const changedFiles = this.#changedFiles(projectRoot, snapshot, editableDirs, artifacts)
      .filter((file) => !removedFiles.includes(file));
    this.#finish('done', `Revisao concluida: ${changedFiles.length} arquivo(s) ajustado(s), ${removedFiles.length} Page redundante(s) removido(s).`, {
      changedFiles,
      removedFiles,
    });
    return 'done';
  }

  // ------------------------------------------------------------ seguranca
  /** Pastas que o Copilot pode alterar (sempre inclui as pastas de saida da ferramenta). */
  #editableDirs(projectRoot, artifacts, settings) {
    const configured = Array.isArray(settings.editableDirs) ? settings.editableDirs : DEFAULT_EDITABLE_DIRS;
    const dirs = [
      ...configured.filter(Boolean).map((dir) => validatePathContainment(projectRoot, dir)),
      artifacts.pagesDir,
      artifacts.supportDir,
      artifacts.stepsDir,
      ...settings.scanStepDirs.map((dir) => validatePathContainment(projectRoot, dir)),
    ].filter(Boolean);
    const safeDirs = dirs.map((dir) => validatePathContainment(projectRoot, dir));
    return [...new Map(safeDirs.map((dir) => [keyOf(dir), dir])).values()];
  }

  #trackedFiles(projectRoot, editableDirs, artifacts) {
    const files = new Map();
    for (const dir of editableDirs) {
      const safeDir = validatePathContainment(projectRoot, dir);
      for (const file of walkFiles(safeDir, TRACKED_EXTENSIONS)) {
        const safeFile = validatePathContainment(safeDir, file);
        files.set(keyOf(safeFile), safeFile);
      }
    }
    for (const file of this.#explicitFiles(artifacts)) {
      const safeFile = validatePathContainment(projectRoot, file);
      files.set(keyOf(safeFile), safeFile);
    }
    return [...files.values()];
  }

  /** Arquivos fora das pastas editaveis que o Copilot pode alterar nesta revisao. */
  #explicitFiles(artifacts) {
    const envFile = artifacts.envChanges?.length ? artifacts.envFile : null;
    return [artifacts.featureFile, artifacts.featureStepsFile, artifacts.specFile, envFile].filter(Boolean);
  }

  #snapshot(projectRoot, editableDirs, artifacts) {
    const snapshot = new Map();
    for (const file of this.#trackedFiles(projectRoot, editableDirs, artifacts)) {
      snapshot.set(keyOf(file), { file, content: readSafe(file) });
    }
    return snapshot;
  }

  #changedFiles(projectRoot, snapshot, editableDirs, artifacts) {
    const current = this.#trackedFiles(projectRoot, editableDirs, artifacts);
    const currentKeys = new Set(current.map(keyOf));
    const deleted = [...snapshot.values()].filter(({ file, content }) => content !== null && !currentKeys.has(keyOf(file))).map(({ file }) => file);
    const changed = current.filter((file) => snapshot.get(keyOf(file))?.content !== readSafe(file));
    return [...changed, ...deleted];
  }

  /** Garante que o arquivo esta numa pasta editavel ou entre os arquivos explicitos da revisao. */
  #assertTrackedPath(file, editableDirs, artifacts, projectRoot) {
    if (this.#explicitFiles(artifacts).some((candidate) => keyOf(candidate) === keyOf(file))) {
      return validatePathContainment(projectRoot, file);
    }
    for (const dir of editableDirs) {
      try {
        return validatePathContainment(dir, file);
      } catch {
        continue;
      }
    }
    throw new Error(`Path outside editable directories: ${file}`);
  }

  /** Restaura o estado anterior (inclusive removendo arquivos criados). */
  #restore(snapshot, editableDirs, artifacts, projectRoot) {
    let restored = false;
    for (const file of this.#trackedFiles(projectRoot, editableDirs, artifacts)) {
      if (!snapshot.has(keyOf(file))) {
        try {
          const safeFile = this.#assertTrackedPath(file, editableDirs, artifacts, projectRoot);
          fs.rmSync(safeFile, { force: true });
          restored = true;
        } catch (error) {
          this.logger?.warn?.(`Path validation failed for file deletion: ${error.message}`);
        }
      }
    }
    for (const { file, content } of snapshot.values()) {
      if (content === null) continue;
      try {
        const safeFile = this.#assertTrackedPath(file, editableDirs, artifacts, projectRoot);
        if (readSafe(safeFile) !== content) {
          fs.mkdirSync(path.dirname(safeFile), { recursive: true });
          fs.writeFileSync(safeFile, content, 'utf8');
          restored = true;
        }
      } catch (error) {
        this.logger?.warn?.(`Path validation failed for file restore: ${error.message}`);
      }
    }
    return restored;
  }

  #git(args, cwd) {
    try {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      return result.status === 0 ? result.stdout : null;
    } catch {
      return null;
    }
  }

  /** Estado do git (arquivos modificados/nao rastreados) para detectar alteracoes fora das pastas permitidas. */
  #gitState(projectRoot) {
    const top = this.#git(['rev-parse', '--show-toplevel'], projectRoot)?.trim();
    if (!top) return null;
    const output = this.#git(['status', '--porcelain=v1', '-uall', '-z'], top);
    if (output === null) return null;
    const entries = new Map();
    const tokens = output.split('\0');
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.length < 4) continue;
      const status = token.slice(0, 2);
      let file;
      try {
        file = validatePathContainment(top, token.slice(3));
      } catch (error) {
        this.logger?.warn?.(`Ignoring git path outside the project: ${error.message}`);
        if (/[RC]/.test(status)) index += 1;
        continue;
      }
      entries.set(keyOf(file), { file, status });
      if (/[RC]/.test(status)) index += 1;
    }
    const contents = new Map([...entries.values()].map(({ file }) => [keyOf(file), readSafe(file)]));
    return { top, entries, contents };
  }

  /** Desfaz alteracoes feitas fora das pastas editaveis (arquivos novos, modificados ou removidos). */
  #revertOutside(before, editableDirs, artifacts) {
    if (!before) return [];
    const after = this.#gitState(before.top);
    if (!after) return [];
    const explicit = new Set(this.#explicitFiles(artifacts).map(keyOf));
    const allowed = (file) => editableDirs.some((dir) => {
      try {
        validatePathContainment(dir, file);
        return true;
      } catch {
        return false;
      }
    }) || explicit.has(keyOf(file));
    const reverted = [];
    for (const [key, { file, status }] of after.entries) {
      if (allowed(file)) continue;
      let safeFile;
      try {
        safeFile = validatePathContainment(before.top, file);
      } catch (error) {
        this.logger?.warn?.(`Path validation failed for git revert: ${error.message}`);
        continue;
      }
      if (before.entries.has(key)) {
        const original = before.contents.get(key);
        if (original !== null && original !== undefined && readSafe(safeFile) !== original) {
          fs.writeFileSync(safeFile, original, 'utf8');
          reverted.push(safeFile);
        }
        continue;
      }
      if (status === '??') {
        fs.rmSync(safeFile, { force: true });
      } else if (this.#git(['checkout', '--', path.relative(before.top, safeFile)], before.top) === null) {
        continue;
      }
      reverted.push(safeFile);
    }
    return reverted;
  }

  #fileLabels(pagesDir) {
    const labels = new Set();
    for (const file of listFiles(pagesDir, '.js')) {
      if (INFRA_FILES.has(path.basename(file))) continue;
      for (const entry of parseGeneratedSelectors(readSafe(file))) labels.add(entry.label);
    }
    return labels;
  }

  /** Labels realmente carregados pelo SelectorCatalog do projeto (processo isolado). */
  #runtimeLabels(projectRoot, artifacts) {
    let catalog;
    try {
      catalog = validatePathContainment(
        artifacts.supportDir,
        path.join(artifacts.supportDir, 'SelectorCatalog.js')
      );
    } catch (error) {
      this.logger?.warn?.(`Path validation failed for SelectorCatalog: ${error.message}`);
      return null;
    }
    if (!fs.existsSync(catalog)) return null;
    const script = `process.stdout.write('@@' + JSON.stringify([...require(${JSON.stringify(catalog)}).entries.keys()]) + '@@')`;
    try {
      const result = spawnSync(process.execPath, ['-e', script], { cwd: projectRoot, encoding: 'utf8', windowsHide: true, timeout: 60000 });
      const match = String(result.stdout || '').match(/@@(.*)@@/s);
      return match ? new Set(JSON.parse(match[1])) : null;
    } catch {
      return null;
    }
  }

  async #dryRun(projectRoot, settings) {
    try {
      const result = await this.dryRunner.run({
        signal: this.controller.signal,
        projectRoot,
        cucumberConfig: settings.cucumberConfig || 'cucumber.json',
        paths: settings.dryRunPaths || [],
        timeoutMs: Math.max(30, Number(settings.dryRunTimeoutSeconds) || 300) * 1000,
      });
      this.controller.signal.throwIfAborted();
      return result;
    } catch (error) {
      if (this.controller.signal.aborted) throw error;
      return { ok: false, skipped: true, error: error.message, scenarios: 0, problems: [] };
    }
  }

  #validate({ projectRoot, artifacts, snapshot, editableDirs, featureBefore, labelsBefore, labelsOf, settings }) {
    const errors = [];
    const changed = this.#changedFiles(projectRoot, snapshot, editableDirs, artifacts);
    const rel = (file) => toPosix(path.relative(projectRoot, file));

    for (const file of changed) {
      let safeFile;
      try {
        safeFile = validatePathContainment(projectRoot, file);
      } catch (error) {
        errors.push(`Caminho alterado fora da raiz do projeto: ${error.message}`);
        continue;
      }
      if (!safeFile.endsWith('.js')) continue;
      const content = readSafe(safeFile);
      if (content === null) continue;
      const error = checkJsSyntax(content, safeFile);
      if (error) errors.push(`Erro de sintaxe em ${error}`);
    }

    const stepDirs = settings.scanStepDirs.map((dir) => validatePathContainment(projectRoot, dir));
    const isStepFile = (file) => file.endsWith('.js') && stepDirs.some((dir) => isInside(dir, file));
    for (const file of changed.filter(isStepFile)) {
      const previous = snapshot.get(keyOf(file))?.content;
      const current = readSafe(file);
      errors.push(...StepRepository.preservationErrors(previous, current, rel(file)));
      const lostExports = [...exportedNames(previous)].filter((name) => !exportedNames(current).has(name));
      if (lostExports.length) errors.push(`${rel(file)} perdeu exports: ${lostExports.join(', ')}.`);
    }

    for (const name of PROTECTED_INFRA) {
      const file = path.join(artifacts.supportDir, name);
      const original = snapshot.get(keyOf(file));
      const current = readSafe(file);
      const officialCatalog = name === 'SelectorCatalog.js'
        ? new PageObjectGenerator().generateSelectorCatalog({
          pagesDirImport: PageObjectGenerator.relativeImport(artifacts.supportDir, artifacts.pagesDir),
        }).content : null;
      if (original && original.content !== current && (officialCatalog === null || current !== officialCatalog)) {
        errors.push(`Arquivo protegido alterado: ${name}.`);
      }
    }

    const generatedPage = path.join(artifacts.supportDir, 'GeneratedPage.js');
    const generatedBefore = snapshot.get(keyOf(generatedPage))?.content;
    const generatedAfter = readSafe(generatedPage);
    if (generatedBefore && generatedBefore !== generatedAfter) {
      const missing = [...classMethodNames(generatedBefore)].filter((name) => !classMethodNames(generatedAfter).has(name));
      if (generatedAfter === null) errors.push('GeneratedPage.js foi removido.');
      else if (missing.length) errors.push(`GeneratedPage.js perdeu metodos publicos: ${missing.join(', ')}.`);
    }

    if (settings.allowEditExistingCode === false) {
      for (const file of changed) {
        const original = snapshot.get(keyOf(file))?.content;
        const isExistingManual = original !== null && original !== undefined && !hasGeneratedMarker(original);
        if (isExistingManual && keyOf(file) !== keyOf(artifacts.featureFile)) {
          errors.push(`Codigo existente alterado sem permissao (copilotReview.allowEditExistingCode=false): ${rel(file)}.`);
        }
      }
    }

    for (const file of [artifacts.featureStepsFile, artifacts.keepPage ? artifacts.pageFile : null, artifacts.featurePageFile, artifacts.specFile]) {
      if (file && snapshot.get(keyOf(file))?.content && readSafe(file) === null) errors.push(`Arquivo da feature removido: ${rel(file)}.`);
    }

    const envBefore = artifacts.envFile ? snapshot.get(keyOf(artifacts.envFile))?.content : null;
    if (envBefore) {
      const envAfter = readSafe(artifacts.envFile);
      const lost = envAfter === null ? ['(arquivo removido)'] : [...exportedNames(envBefore)].filter((name) => !exportedNames(envAfter).has(name));
      if (lost.length) errors.push(`${rel(artifacts.envFile)} perdeu exports usados pelo projeto: ${lost.join(', ')}.`);
    }

    const featureAfter = readSafe(artifacts.featureFile);
    if (featureAfter === null) {
      errors.push('A feature gerada foi removida.');
      return errors;
    }
    const normalizeEol = (value) => String(value || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (artifacts.featurePrefix && !normalizeEol(featureAfter).startsWith(normalizeEol(artifacts.featurePrefix))) {
      errors.push('Os cenarios ja existentes da feature foram alterados; apenas o cenario novo pode ser revisado.');
    }
    const labelsAfter = labelsOf();
    if (artifacts.specFile) {
      const spec = readSafe(artifacts.specFile) || '';
      const calls = /\bui\.(?:clickOn|fillIn|selectOption|setChecked|pressKey|expectVisible)\(\s*'((?:\\.|[^'\\])*)'/g;
      for (const match of spec.matchAll(calls)) {
        const label = match[1].replace(/\\(.)/g, '$1');
        if (!labelsAfter.has(label)) errors.push(`O spec usa o label "${label}", ausente no SelectorCatalog.`);
      }
    }
    const knownLabels = new Set([...labelsBefore, ...labelsAfter]);
    for (const value of quotedStepValues(featureAfter)) {
      if (knownLabels.has(value) && !labelsAfter.has(value)) {
        errors.push(`A feature usa o label "${value}", que nao e mais encontrado pelo SelectorCatalog.`);
      }
    }
    const beforeSteps = featureBefore.split(/\r?\n/).filter((line) => line.trim()).length;
    const afterSteps = featureAfter.split(/\r?\n/).filter((line) => line.trim()).length;
    if (afterSteps < beforeSteps) errors.push('A feature perdeu linhas/steps durante a revisao.');
    return errors;
  }

  /** Remove o Page novo quando o Copilot moveu/reaproveitou todas as entradas. */
  #removeEmptyPage(pageFile, pagesDir) {
    let safePageFile;
    try {
      safePageFile = validatePathContainment(pagesDir, pageFile);
      const pageName = path.basename(safePageFile);
      if (!/^[A-Za-z0-9]+Page\.js$/.test(pageName)) {
        throw new Error('Nome do Page gerado invalido.');
      }
      const expectedPageFile = path.join(path.resolve(pagesDir), pageName);
      if (safePageFile !== expectedPageFile) {
        throw new Error('O Page nao esta diretamente dentro da pasta de Pages.');
      }
    } catch (error) {
      this.logger?.warn?.(`Path validation failed for empty page removal: ${error.message}`);
      return [];
    }
    const content = readSafe(safePageFile);
    if (content === null || !hasGeneratedMarker(content)) return [];
    const source = content.replace(/^\s*\/\/[^\r\n]*/gm, '').trim();
    const emptyPage = /^'use strict';\s*const GeneratedPage = require\('[^'\r\n]+'\);\s*class ([A-Za-z_$][\w$]*) extends GeneratedPage \{\s*static url = '';\s*static selectors = \{\s*\};\s*\}\s*module\.exports = \1;\s*$/;
    if (!emptyPage.test(source)) return [];
    const name = path.basename(safePageFile, '.js');
    const testsDir = path.dirname(path.dirname(safePageFile));
    const referenced = walkFiles(testsDir, ['.js', '.ts', '.mjs', '.cjs'])
      .some((file) => keyOf(file) !== keyOf(safePageFile) && (readSafe(file) || '').includes(name));
    if (referenced) return [];
    try {
      fs.rmSync(safePageFile, { force: true });
    } catch (error) {
      this.logger?.warn?.(`Path validation failed for empty page removal: ${error.message}`);
      return [];
    }
    this.logger?.info?.(`Page Object redundante removido: ${safePageFile}`);
    return [safePageFile];
  }

  // ------------------------------------------------------------ utilitarios
  #appendLog(text) {
    try {
      const logFile = validatePathContainment(
        this.job.sessionsDir,
        'copilot/review.log'
      );
      fs.appendFileSync(logFile, `[${this.job.id}] ${text}`, 'utf8');
    } catch (error) {
      this.logger?.warn?.(`Failed to append Copilot review log: ${error.message}`);
    }
  }

  #finish(status, message, extra = {}) {
    const job = this.job;
    if (!job) return;
    const reportFile = validatePathContainment(job.sessionsDir, job.reportFile);
    const report = readSafe(reportFile);
    Object.assign(job, extra, {
      status,
      message,
      finishedAt: status === 'dispatched' || status === 'validation_failed' ? null : new Date().toISOString(),
      report: report ? report.slice(0, MAX_REPORT_CHARS) : '',
      errors: [...new Set([...(job.errors || []), ...(extra.errors || [])])],
      warnings: [...new Set(job.warnings || [])],
    });
    const pending = status === 'dispatched' || status === 'validation_failed';
    this.#saveCheckpoint(pending);
    if (!pending) this.pendingValidation = null;
    this.logger?.info?.(`Revisao Copilot [${status}]: ${message}`);
  }
}

module.exports = { CopilotReviewService, Mode, checkJsSyntax, quotedStepValues, classMethodNames, exportedNames };
