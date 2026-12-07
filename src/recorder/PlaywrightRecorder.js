'use strict';

const { Recorder } = require('../core/ports');
const { RecordedAction } = require('../core/RecordedAction');
const { ActionType } = require('../core/ActionTypes');
const { installRecorder } = require('./injectedScript');
const { PASSWORD_REFERENCE } = require('../core/SecretReference');

const HUD_ID = 'qa-skill-hud';

/**
 * Carrega o Playwright de forma tolerante: primeiro o empacotado (playwright-core),
 * depois o instalado no projeto do QA. Mantem a ferramenta portatil.
 */
function resolvePlaywright() {
  const candidates = ['playwright-core', 'playwright'];
  const errors = [];
  for (const name of candidates) {
    try {
      return require(name);
    } catch (error) {
      errors.push(`${name}: ${error.message}`);
    }
  }
  throw new Error(`Playwright nao encontrado. Tentativas -> ${errors.join(' | ')}`);
}

const firstLine = (message) => String(message || '').split('\n')[0];

/** Chromium baixado pelo Playwright (mais novo primeiro), para quando Chrome/Edge nao abrem. */
function findCachedChromium() {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0'
    ? process.env.PLAYWRIGHT_BROWSERS_PATH
    : process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
        : path.join(os.homedir(), '.cache', 'ms-playwright');
  let dirs;
  try {
    dirs = fs.readdirSync(base).filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  } catch (_) {
    return [];
  }
  const relatives = process.platform === 'win32'
    ? [['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe']]
    : process.platform === 'darwin'
      ? ['mac-x64', 'mac-arm64'].map((d) => [`chrome-${d}`, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'])
      : [['chrome-linux64', 'chrome'], ['chrome-linux', 'chrome']];
  const found = [];
  for (const dir of dirs) {
    for (const rel of relatives) {
      const candidate = path.join(base, dir, ...rel);
      if (fs.existsSync(candidate)) found.push(candidate);
    }
  }
  return found;
}

/** Implementacao do port Recorder usando Playwright + script injetado. */
class PlaywrightRecorder extends Recorder {
  /**
   * @param {object} deps
   * @param {import('../core/ports').ActionStore} deps.store
   * @param {import('../core/ports').Logger} deps.logger
   * @param {object} deps.config
   */
  constructor({ store, logger, config }) {
    super();
    this.store = store;
    this.logger = logger;
    this.config = config;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.lastNavigationUrl = '';
    this.onAction = null;
    // Fila serial: bindings do browser chegam em paralelo e o enriquecimento de
    // frames e assincrono, entao a ordem cronologica so e garantida enfileirando.
    this.queue = Promise.resolve();
  }

  /** Enfileira um trabalho preservando a ordem de chegada. */
  #enqueue(job) {
    this.queue = this.queue.then(job).catch((error) => {
      this.logger?.error('Falha ao registrar acao:', error.message);
    });
    return this.queue;
  }

  get isRunning() {
    return Boolean(this.browser);
  }

  async clearActions() {
    this.queue = this.queue.then(async () => {
      await this.store.clear();
      this.lastNavigationUrl = '';
    });
    await this.queue;
  }

  /**
   * @param {object} options
   * @param {string} options.url
   * @param {string} [options.browserChannel]
   * @param {boolean} [options.headless]
   */
  async start({ url, browserChannel, headless } = {}) {
    if (this.isRunning) throw new Error('Ja existe uma gravacao em andamento.');

    const { chromium } = resolvePlaywright();
    const channel = browserChannel === undefined
      ? this.config.browserChannel || 'msedge'
      : browserChannel;
    const targetUrl = url || this.config.startUrl;
    if (!targetUrl) throw new Error('Informe a URL inicial da gravacao.');

    const launched = await this.#launch(chromium, channel, headless);
    this.browser = launched.browser;
    const actualChannel = launched.channel;
    this.context = await this.browser.newContext({ viewport: null, ignoreHTTPSErrors: true });
    const targetOrigin = new URL(targetUrl).origin;
    if (targetOrigin !== 'null') {
      await this.context.grantPermissions(['local-network-access'], { origin: targetOrigin });
    }

    await this.context.exposeBinding('__qaSkillEmit', (source, payload) =>
      this.#handlePayload(source, payload)
    );

    await this.context.addInitScript(installRecorder, {
      hudId: HUD_ID,
      ignoreSelectors: this.config.capture?.ignoreSelectors || [],
      htmlSnippetMaxChars: this.config.capture?.htmlSnippetMaxChars || 800,
      passwordReference: PASSWORD_REFERENCE,
    });

    this.page = await this.context.newPage();
    this.page.on('framenavigated', (frame) => {
      if (frame === this.page.mainFrame()) this.#recordNavigation(frame.url());
    });
    this.context.on('close', () => this.#cleanup());

    await this.page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    this.logger?.info(`Gravacao iniciada em ${targetUrl} (canal: ${actualChannel}).`);
    this.logger?.info('Etapas de senha sao gravadas como ${ENV:QA_SKILL_PASSWORD}; configure QA_SKILL_PASSWORD no projeto de destino. A senha real nao e capturada.');
    return { url: targetUrl, channel: actualChannel };
  }

  async #launch(chromium, channel, headless) {
    const isHeadless = headless === undefined ? this.config.headless : headless;
    const options = { headless: Boolean(isHeadless), args: ['--start-maximized'] };
    const executablePath = this.config.browserExecutablePath;
    if (executablePath) {
      const browser = await chromium.launch({ ...options, executablePath });
      return { browser, channel: 'custom' };
    }
    try {
      const browser = await chromium.launch(channel ? { ...options, channel } : options);
      return { browser, channel: channel || 'chromium' };
    } catch (error) {
      const failures = [`${channel || 'chromium'}: ${firstLine(error.message)}`];
      this.logger?.warn(`Canal "${channel || 'chromium'}" indisponivel (${firstLine(error.message)}). Tentando fallbacks.`);
      for (const fallback of ['chrome', 'msedge', undefined]) {
        if (fallback === channel) continue;
        try {
          const browser = await chromium.launch(fallback ? { ...options, channel: fallback } : options);
          return { browser, channel: fallback || 'chromium' };
        } catch (fallbackError) {
          failures.push(`${fallback || 'chromium'}: ${firstLine(fallbackError.message)}`);
        }
      }
      // Ultimo recurso: Chromium de teste ja baixado pelo Playwright (cache ms-playwright).
      for (const cached of findCachedChromium()) {
        try {
          const browser = await chromium.launch({ ...options, executablePath: cached });
          return { browser, channel: 'chromium-cache' };
        } catch (cacheError) {
          failures.push(`${cached}: ${firstLine(cacheError.message)}`);
        }
      }
      throw new Error(
        'Nao foi possivel abrir nenhum navegador. Instale o Google Chrome ou o Microsoft Edge, rode "npx playwright install chromium", ' +
          `ou defina QA_SKILL_BROWSER_PATH com o caminho do executavel. Detalhes: ${failures.join(' | ')}`
      );
    }
  }

  async stop() {
    await this.queue; // garante que nada fique pendente na fila
    const actions = await this.store.list();
    await this.#cleanup();
    this.logger?.info(`Gravacao encerrada com ${actions.length} acao(oes).`);
    return actions;
  }

  async #cleanup() {
    const browser = this.browser;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.lastNavigationUrl = '';
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        this.logger?.warn('Falha ao fechar o navegador:', error.message);
      }
    }
  }

  async #recordNavigation(url) {
    if (!url || url === 'about:blank' || url === this.lastNavigationUrl) return;
    this.lastNavigationUrl = url;
    await this.#enqueue(() =>
      this.#persist({ type: ActionType.NAVIGATE, value: url, url, label: url })
    );
  }

  #handlePayload(source, payload) {
    if (!payload || typeof payload !== 'object') return Promise.resolve();
    return this.#enqueue(async () => {
      const frameChain = await this.#buildFrameChain(source.frame);
      if (String(payload.inputType || '').toLowerCase() === 'password') {
        if (/\[\s*value\s*=/i.test(payload.selector || '')) {
          throw new Error('Seletor de senha baseado em valor recusado.');
        }
        await this.#persist({
          type: payload.type,
          selector: payload.selector,
          value: payload.type === ActionType.FILL ? PASSWORD_REFERENCE
            : payload.type === ActionType.PRESS && ['Enter', 'Escape'].includes(payload.value) ? payload.value : '',
          label: 'Senha',
          labelCandidates: ['Senha'],
          tagName: 'input',
          inputType: 'password',
          role: 'textbox',
          frameChain,
          timestamp: payload.timestamp,
        });
        return;
      }
      const value =
        payload.type === ActionType.SELECT && payload.optionText ? payload.optionText : payload.value;
      await this.#persist({ ...payload, value, frameChain });
    });
  }

  async #persist(raw) {
    const action = new RecordedAction(raw);
    await this.store.append(action);
    this.onAction?.(action);
    return action;
  }

  /**
   * Descobre a cadeia de seletores de iframes ate o frame de origem,
   * permitindo gerar codigo com frameLocator correto.
   * @param {import('playwright-core').Frame} frame
   */
  async #buildFrameChain(frame) {
    const chain = [];
    let current = frame;
    const main = this.page ? this.page.mainFrame() : null;
    let guard = 0;
    while (current && current !== main && guard < 5) {
      guard += 1;
      let handle = null;
      try {
        handle = await current.frameElement();
      } catch (_) {
        break;
      }
      if (!handle) break;
      const selector = await handle.evaluate(frameSelectorScript).catch(() => 'iframe');
      chain.unshift(selector || 'iframe');
      current = current.parentFrame();
    }
    return chain;
  }
}

/** Executado no browser sobre o <iframe> para derivar um seletor estavel. */
function frameSelectorScript(element) {
  const attrs = ['data-testid', 'id', 'name', 'title'];
  for (const attr of attrs) {
    const value = element.getAttribute(attr);
    if (!value) continue;
    const selector = attr === 'id' ? `#${value}` : `iframe[${attr}="${value}"]`;
    try {
      if (document.querySelectorAll(selector).length === 1) return selector;
    } catch (_) {
      /* seletor invalido: tenta o proximo */
    }
  }
  const all = Array.from(document.querySelectorAll('iframe'));
  const index = all.indexOf(element);
  return index > 0 ? `iframe >> nth=${index}` : 'iframe';
}

module.exports = { PlaywrightRecorder, resolvePlaywright };
