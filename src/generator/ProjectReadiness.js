'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { validatePathContainment } = require('../utils/path-validator');

const CUCUMBER_PACKAGE = '@cucumber/cucumber';
const CUCUMBER_VERSION = '^11.0.0';
const PLAYWRIGHT_PACKAGES = ['playwright', '@playwright/test', 'playwright-core'];
const PLAYWRIGHT_VERSION = '^1.59.1';
const CUCUMBER_CONFIG_FILES = [
  'cucumber.json', 'cucumber.js', 'cucumber.cjs', 'cucumber.mjs', 'cucumber.yaml', 'cucumber.yml',
];
const HOOKS_MARKER = 'Skill Recorder cucumber';

const toPosix = (value) => String(value).replace(/\\/g, '/');

/**
 * Verifica (e, se pedido, cria) o que o projeto de destino precisa para executar
 * os cenarios gerados: package.json, @cucumber/cucumber, Playwright, configuracao
 * do Cucumber e hooks que fornecem `this.page`.
 * Nunca sobrescreve arquivos existentes; em package.json apenas acrescenta o que falta.
 */
class ProjectReadiness {
  /**
   * @param {object} options
   * @param {string} options.projectRoot
   * @param {string} [options.supportDir] pasta dos hooks (relativa ao projeto)
   * @param {string} [options.featureDir]
   * @param {string} [options.stepsDir]
   * @param {object} [options.logger]
   */
  constructor({ projectRoot, supportDir = 'tests/support', featureDir = 'tests/features', stepsDir = 'tests/step_definitions', logger } = {}) {
    this.projectRoot = projectRoot;
    this.supportDir = toPosix(supportDir);
    this.featureDir = toPosix(featureDir);
    this.stepsDir = toPosix(stepsDir);
    this.logger = logger;
  }

  #file(relative) {
    return validatePathContainment(this.projectRoot, relative);
  }

  #readPackage() {
    const file = this.#file('package.json');
    if (!fs.existsSync(file)) return { exists: false };
    const raw = fs.readFileSync(file, 'utf8');
    try {
      return { exists: true, raw, json: JSON.parse(raw), file };
    } catch (error) {
      return { exists: true, raw, error: error.message, file };
    }
  }

  static #dependencies(json) {
    return { ...(json?.dependencies || {}), ...(json?.devDependencies || {}) };
  }

  #hooksFiles() {
    const dirs = [this.supportDir, 'tests/hooks', 'features/support'];
    const found = [];
    for (const dir of dirs) {
      let entries = [];
      try {
        entries = fs.readdirSync(this.#file(dir), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(?:c|m)?js$/.test(entry.name)) continue;
        const relative = `${dir}/${entry.name}`;
        try {
          const content = fs.readFileSync(this.#file(relative), 'utf8');
          if (/\b(?:Before|BeforeAll)\s*\(/.test(content) && /\bpage\b/.test(content)) found.push(relative);
        } catch {
          // arquivo ilegivel: ignora
        }
      }
    }
    return found;
  }

  /** Pastas onde o Playwright guarda os navegadores baixados. */
  static #browserDirs() {
    return [
      process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0' ? process.env.PLAYWRIGHT_BROWSERS_PATH : '',
      process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'ms-playwright') : '',
      process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright') : '',
      path.join(os.homedir(), '.cache', 'ms-playwright'),
    ].filter(Boolean);
  }

  /** O Chromium da versao exata do Playwright instalado no projeto esta baixado? */
  #browsersInstalled() {
    let names = [];
    for (const pkg of PLAYWRIGHT_PACKAGES) {
      try {
        const browsers = JSON.parse(fs.readFileSync(this.#file(`node_modules/${pkg}/browsers.json`), 'utf8')).browsers || [];
        names = browsers
          .filter((browser) => browser.name === 'chromium' || browser.name === 'chromium-headless-shell')
          .map((browser) => `${browser.name.replace('-headless-shell', '_headless_shell')}-${browser.revision}`);
        if (names.length) break;
      } catch {
        // pacote ainda nao instalado: aceita qualquer Chromium baixado
      }
    }
    return ProjectReadiness.#browserDirs().some((dir) => {
      try {
        const installed = fs.readdirSync(dir);
        return names.length ? names.every((name) => installed.includes(name)) : installed.some((name) => /^chromium/.test(name));
      } catch {
        return false;
      }
    });
  }

  /**
   * Verificacao somente leitura.
   * @returns {{ready: boolean, checks: Array<{id: string, label: string, status: 'ok'|'missing'|'warn', detail: string}>}}
   */
  check() {
    const checks = [];
    const add = (id, label, status, detail = '') => checks.push({ id, label, status, detail });
    const pkg = this.#readPackage();

    if (!pkg.exists) add('package', 'package.json', 'missing', 'sera criado');
    else if (pkg.error) add('package', 'package.json', 'warn', `JSON invalido (${pkg.error}); nao sera alterado`);
    else add('package', 'package.json', 'ok');

    const deps = ProjectReadiness.#dependencies(pkg.json);
    add('cucumber', CUCUMBER_PACKAGE, deps[CUCUMBER_PACKAGE] ? 'ok' : 'missing', deps[CUCUMBER_PACKAGE] ? deps[CUCUMBER_PACKAGE] : 'sera adicionado ao package.json');
    const playwright = PLAYWRIGHT_PACKAGES.find((name) => deps[name]);
    add('playwright', 'Playwright', playwright ? 'ok' : 'missing', playwright || 'sera adicionado ao package.json');

    const config = CUCUMBER_CONFIG_FILES.find((name) => fs.existsSync(this.#file(name)));
    add('config', 'Configuracao do Cucumber', config ? 'ok' : 'missing', config || 'cucumber.json sera criado');

    const hooks = this.#hooksFiles();
    add('hooks', 'Hooks com this.page', hooks.length ? 'ok' : 'missing', hooks[0] || `${this.supportDir}/hooks.js sera criado`);

    if (deps['playwright-bdd']) {
      add('bdd', 'playwright-bdd', 'warn', 'os steps gerados usam @cucumber/cucumber; rode com cucumber-js, nao com bddgen');
    }

    const needsInstall = !fs.existsSync(this.#file('node_modules/@cucumber/cucumber/package.json'))
      || !PLAYWRIGHT_PACKAGES.some((name) => fs.existsSync(this.#file(`node_modules/${name}/package.json`)));
    if (needsInstall) add('install', 'Dependencias instaladas', 'warn', 'rode "npm install" no projeto');
    else add('install', 'Dependencias instaladas', 'ok');

    if (!this.#browsersInstalled()) {
      add('browsers', 'Navegador do Playwright', 'warn', 'rode "npx playwright install chromium" ou use BROWSER_CHANNEL=chrome/msedge');
    } else {
      add('browsers', 'Navegador do Playwright', 'ok');
    }

    return { ready: checks.every((item) => item.status !== 'missing'), checks };
  }

  /**
   * Cria o que falta. Nunca instala pacotes: informa o comando em `installCommand`.
   * @returns {{created: string[], modified: string[], warnings: string[], checks: object[], installCommand: string}}
   */
  ensure() {
    const created = [];
    const modified = [];
    const warnings = [];
    const before = this.check();
    const missing = new Set(before.checks.filter((item) => item.status === 'missing').map((item) => item.id));

    // package.json: cria ou acrescenta apenas dependencias/script ausentes.
    const pkg = this.#readPackage();
    if (pkg.error) {
      warnings.push(`package.json invalido (${pkg.error}): adicione manualmente ${CUCUMBER_PACKAGE} e playwright.`);
    } else if (!pkg.exists) {
      const json = {
        name: ProjectReadiness.#packageName(this.projectRoot),
        version: '1.0.0',
        private: true,
        scripts: { test: 'cucumber-js' },
        devDependencies: { [CUCUMBER_PACKAGE]: CUCUMBER_VERSION, playwright: PLAYWRIGHT_VERSION },
      };
      fs.writeFileSync(this.#file('package.json'), `${JSON.stringify(json, null, 2)}\n`, 'utf8');
      created.push('package.json');
    } else {
      const json = pkg.json;
      let changed = false;
      if (missing.has('cucumber')) {
        json.devDependencies = { ...(json.devDependencies || {}), [CUCUMBER_PACKAGE]: CUCUMBER_VERSION };
        changed = true;
      }
      if (missing.has('playwright')) {
        json.devDependencies = { ...(json.devDependencies || {}), playwright: PLAYWRIGHT_VERSION };
        changed = true;
      }
      if (!json.scripts?.['test:cucumber']) {
        json.scripts = { ...(json.scripts || {}), 'test:cucumber': 'cucumber-js' };
        changed = true;
      }
      if (changed) {
        const indent = /^\{\r?\n(\s+)"/.exec(pkg.raw)?.[1] || '  ';
        const eol = pkg.raw.includes('\r\n') ? '\r\n' : '\n';
        const text = `${JSON.stringify(json, null, indent)}\n`.replace(/\n/g, eol);
        fs.writeFileSync(pkg.file, pkg.raw.endsWith('\n') ? text : text.replace(/\r?\n$/, ''), 'utf8');
        modified.push('package.json');
      }
    }

    if (missing.has('config')) {
      const config = {
        default: {
          paths: [`${this.featureDir}/**/*.feature`],
          require: [`${this.supportDir}/hooks.js`, `${this.stepsDir}/**/*.js`],
          format: ['progress-bar'],
        },
      };
      fs.writeFileSync(this.#file('cucumber.json'), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
      created.push('cucumber.json');
    }

    if (missing.has('hooks')) {
      const hooksPath = `${this.supportDir}/hooks.js`;
      const target = this.#file(hooksPath);
      if (fs.existsSync(target)) {
        warnings.push(`${hooksPath} ja existe sem hooks com this.page: ajuste-o manualmente (nao foi sobrescrito).`);
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, ProjectReadiness.hooksTemplate(), 'utf8');
        created.push(hooksPath);
      }
    }

    const after = this.check();
    for (const item of after.checks) {
      if (item.status === 'warn') warnings.push(`${item.label}: ${item.detail}.`);
    }
    const needsInstall = after.checks.some((item) => item.id === 'install' && item.status === 'warn');
    if (created.length || modified.length) {
      this.logger?.info?.(`Projeto preparado para executar: ${[...created, ...modified].join(', ')}.`);
    }
    return {
      created,
      modified,
      warnings: [...new Set(warnings)],
      checks: after.checks,
      installCommand: needsInstall ? 'npm install' : '',
    };
  }

  static #packageName(projectRoot) {
    const base = path.basename(projectRoot).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '');
    return base || 'automacao-playwright';
  }

  /** Hooks minimos: abre o navegador e expoe `this.page` no World do Cucumber. */
  static hooksTemplate() {
    return `'use strict';

// Arquivo gerado pelo ${HOOKS_MARKER}.
// Abre o navegador do Playwright e expoe this.page/this.context nos steps.
// Variaveis: HEADED=1 (janela visivel), BROWSER_CHANNEL=chrome|msedge (navegador instalado).
const fs = require('fs');
const path = require('path');
const { Before, After, BeforeAll, AfterAll, Status, setDefaultTimeout } = require('@cucumber/cucumber');

function loadChromium() {
  for (const name of ['playwright', '@playwright/test', 'playwright-core']) {
    try {
      return require(name).chromium;
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('Playwright nao instalado: execute "npm install" no projeto.');
}

setDefaultTimeout(60 * 1000);

let browser;

BeforeAll(async function () {
  const options = { headless: !process.env.HEADED };
  if (process.env.BROWSER_CHANNEL) options.channel = process.env.BROWSER_CHANNEL;
  browser = await loadChromium().launch(options);
});

Before(async function () {
  this.context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 768 } });
  this.page = await this.context.newPage();
});

After(async function (scenario) {
  if (scenario.result?.status === Status.FAILED && this.page) {
    const dir = path.join(process.cwd(), 'test-results');
    fs.mkdirSync(dir, { recursive: true });
    const name = scenario.pickle.name.replace(/[^a-z0-9]+/gi, '_').slice(0, 80);
    const screenshot = await this.page.screenshot({ path: path.join(dir, \`\${name}.png\`) }).catch(() => null);
    if (screenshot) this.attach(screenshot, 'image/png');
  }
  await this.context?.close();
});

AfterAll(async function () {
  await browser?.close();
});
`;
  }
}

module.exports = { ProjectReadiness };
