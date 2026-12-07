'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeServerPort } = require('./ServerPort');

const CONFIG_FILE_NAME = 'qa-skill.config.json';

const DEFAULT_CONFIG = Object.freeze({
  language: 'en',
  browserChannel: process.platform === 'win32' ? 'msedge' : 'chrome',
  browserExecutablePath: '',
  runner: 'auto',
  headless: false,
  output: {
    projectRoot: '',
    featureDir: 'tests/features',
    stepsDir: 'tests/step_definitions/shared',
    featureStepsDir: 'tests/step_definitions',
    pagesDir: 'tests/pages',
    pageSupportDir: 'tests/pages/base',
    specDir: 'tests/specs',
    sessionsDir: 'reports',
  },
  reuse: {
    scanStepDirs: ['tests/step_definitions'],
    scanPageDirs: ['tests/pages'],
    scanFeatureDirs: ['tests/features'],
    basePagePath: 'tests/pages/base/BasePage',
    uiActionsPath: 'tests/utils/ui-actions',
    envFilePath: 'tests/support/env.js',
    envVariable: 'QA_SKILL_TARGET_ENV',
    defaultEnv: 'dev',
    registerStartUrl: true,
  },
  copilotReview: {
    enabled: true,
    mode: 'auto',
    timeoutSeconds: 900,
    model: '',
    cliPath: '',
    codePath: '',
    allowEditExistingCode: true,
    editableDirs: ['tests/pages', 'tests/step_definitions', 'tests/utils'],
    dryRun: true,
    cucumberConfig: 'cucumber.json',
    dryRunPaths: ['tests/features/**/*.feature'],
    extraInstructions: '',
  },
  capture: {
    htmlSnippetMaxChars: 800,
    ignoreSelectors: ['#qa-skill-hud'],
  },
  server: {
    port: 7788,
    openBrowser: true,
  },
});

/** true quando rodando dentro do executavel empacotado (pkg). */
const isPackaged = Boolean(process.pkg);

/**
 * Diretorio "da ferramenta" do ponto de vista do usuario:
 * a pasta onde esta o .exe (portatil) ou a raiz do projeto da skill (dev).
 */
function getToolDir() {
  return isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '..', '..');
}

/** Diretorio de recursos embarcados (UI estatica) — funciona dentro do snapshot do pkg. */
function getAssetsDir() {
  return path.resolve(__dirname, '..', 'ui', 'public');
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return base;
  const result = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof result[key] === 'object') {
      result[key] = deepMerge(result[key], value);
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Carrega a configuracao aplicando a precedencia:
 * defaults -> qa-skill.config.json ao lado do executavel -> overrides em memoria.
 * @param {object} [overrides]
 */
function loadConfig(overrides = {}) {
  const configPath = path.join(getToolDir(), CONFIG_FILE_NAME);
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    fileConfig = {};
  }
  const merged = deepMerge(deepMerge(DEFAULT_CONFIG, withoutUrls(fileConfig)), overrides);
  if (process.env.QA_SKILL_BROWSER_PATH) merged.browserExecutablePath = process.env.QA_SKILL_BROWSER_PATH;
  merged.server = { ...merged.server, port: normalizeServerPort(merged.server?.port) };
  return { ...migrateLegacyConfig(merged), configPath, toolDir: getToolDir() };
}

/** Valores antigos que colocavam artefatos em pastas "generated" ou logs dentro do projeto. */
const LEGACY_OUTPUT = Object.freeze({
  specDir: ['tests/specs/recorded'],
  sessionsDir: ['reports/skill-recorder'],
  pagesDir: ['tests/pages/generated'],
  stepsDir: ['tests/step_definitions/generated'],
  featureDir: ['tests/features/generated'],
});

function migrateLegacyConfig(config) {
  const output = { ...config.output };
  for (const [key, legacyValues] of Object.entries(LEGACY_OUTPUT)) {
    const normalized = String(output[key] || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (legacyValues.includes(normalized)) output[key] = DEFAULT_CONFIG.output[key];
  }
  const { allowEditHandwrittenPages: _legacy, ...copilotReview } = config.copilotReview || {};
  return { ...config, output, copilotReview };
}

/**
 * URLs da aplicacao nunca ficam na pasta da ferramenta: a fonte unica e o env.js do projeto.
 * `startUrl` so existe em memoria (ex.: `--url` na linha de comando).
 */
function withoutUrls(config) {
  if (!config || typeof config !== 'object') return {};
  const { startUrl: _startUrl, ...rest } = config;
  return rest;
}

/** Persiste a configuracao atual ao lado do executavel (usado pela tela de Ajustes). */
function saveConfig(config) {
  const configPath = path.join(getToolDir(), CONFIG_FILE_NAME);
  const { configPath: _ignored, toolDir: _ignored2, ...persistable } = withoutUrls(config);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(persistable, null, 2)}\n`, 'utf8');
  return configPath;
}

/** Arquivos que identificam um projeto Playwright + Cucumber de destino. */
const PROJECT_MARKERS = Object.freeze(['cucumber.json', 'cucumber.js', 'cucumber.cjs', 'playwright.config.js', 'playwright.config.ts']);

const isInside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** Pastas que pertencem a ferramenta (fonte e portatil): nunca recebem codigo de cenario. */
function getToolDirs() {
  const dirs = [getToolDir(), path.resolve(__dirname, '..', '..')];
  let current = getToolDir();
  for (let depth = 0; depth < 4; depth += 1) {
    if (fs.existsSync(path.join(current, 'bin', 'qa-skill.js')) && fs.existsSync(path.join(current, 'src', 'app', 'SkillApplication.js'))) dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return [...new Set(dirs.map((dir) => path.resolve(dir)))];
}

function isToolPath(target) {
  return getToolDirs().some((dir) => isInside(dir, target));
}

/** Primeiro diretorio acima da ferramenta que tem cara de projeto Playwright/Cucumber (ex.: C:\Repos\demo-e2e). */
function detectProjectRoot(start = getToolDir()) {
  let current = path.resolve(start);
  for (;;) {
    if (!isToolPath(current) && PROJECT_MARKERS.some((marker) => fs.existsSync(path.join(current, marker)))) return current;
    const parent = path.dirname(current);
    if (parent === current) return '';
    current = parent;
  }
}

/** Mensagem de erro quando a pasta nao pode receber os artefatos (vazio = ok). */
function validateProjectRoot(root) {
  if (!root) {
    return 'Projeto Playwright de destino nao encontrado. Informe a pasta do projeto no campo "Projeto de destino".';
  }
  if (isToolPath(root)) {
    return `A pasta ${root} pertence ao Skill Recorder cucumber. Os cenarios devem ser gravados somente no Projeto Playwright de destino.`;
  }
  if (!fs.existsSync(root)) return `Projeto de destino nao encontrado: ${root}.`;
  return '';
}

/**
 * Resolve a raiz do Projeto Playwright de destino, onde todo codigo de cenario e gravado.
 * Sem projectRoot configurado, detecta o projeto acima da pasta da ferramenta.
 * Nunca devolve uma pasta da propria ferramenta.
 */
function resolveOutputRoot(config) {
  const configured = (config.output?.projectRoot || '').trim();
  const root = configured ? path.resolve(configured) : detectProjectRoot();
  const error = validateProjectRoot(root);
  if (error) throw new Error(error);
  return root;
}

module.exports = {
  CONFIG_FILE_NAME,
  DEFAULT_CONFIG,
  isPackaged,
  getToolDir,
  getAssetsDir,
  loadConfig,
  saveConfig,
  withoutUrls,
  resolveOutputRoot,
  detectProjectRoot,
  validateProjectRoot,
  isToolPath,
  deepMerge,
};
