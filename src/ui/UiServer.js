'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomBytes, timingSafeEqual } = require('crypto');
const { getAssetsDir, getToolDir } = require('../infra/ConfigLoader');
const { normalizeServerPort } = require('../infra/ServerPort');
const { pickFolder } = require('../infra/FolderPicker');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
});

/**
 * Servidor HTTP minimo (sem dependencias externas) que expoe a UI e a API.
 * Responsabilidade unica: transporte. Toda a regra vive em SkillApplication.
 */
class UiServer {
  /**
   * @param {object} deps
   * @param {import('../app/SkillApplication').SkillApplication} deps.app
   * @param {import('../core/ports').Logger} deps.logger
   */
  constructor({ app, logger }) {
    this.app = app;
    this.logger = logger;
    this.assetsDir = getAssetsDir();
    this.apiToken = randomBytes(32).toString('hex');
    this.newSession = null;
    this.activeMutations = 0;
    this.routes = this.#buildRoutes();
    this.server = http.createServer((req, res) => this.#handle(req, res));
  }

  /** @param {number} port */
  listen(port) {
    return new Promise((resolve, reject) => {
      port = normalizeServerPort(port);
      this.origin = `http://127.0.0.1:${port}`;
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${port}`));
    });
  }

  close() {
    return new Promise((resolve) => this.server.close(resolve));
  }

  #buildRoutes() {
    const app = this.app;
    return {
      'GET /api/instance': async () => ({ toolDir: getToolDir() }),
      'POST /api/pick-folder': async (body) => {
        try {
          return { path: await pickFolder(body?.initialPath) };
        } catch (error) {
          throw new Error(`Nao foi possivel abrir o seletor de pasta (${error.message}). Digite o caminho manualmente.`);
        }
      },
      'POST /api/session/new': async () => {
        if (this.newSession) throw new Error('Uma nova sessao ja esta sendo iniciada.');
        if (this.activeMutations) throw new Error('Aguarde a operacao em andamento antes de iniciar uma nova sessao.');
        this.newSession = app.startNewSession();
        try {
          await this.newSession;
          return { started: true };
        } finally {
          this.newSession = null;
        }
      },
      'GET /api/state': async () => ({
        recording: app.isRecording,
        config: app.config,
        outputRoot: app.outputRootInfo.path,
        outputRootError: app.outputRootInfo.error,
        actions: (await app.listActions()).map((action) => action.toJSON()),
      }),
      'POST /api/recording/start': async (body) => app.startRecording(body),
      'POST /api/recording/stop': async () => ({ actions: (await app.stopRecording()).length }),
      'POST /api/actions/remove': async (body) => ({ removed: await app.removeAction(body.id) }),
      'POST /api/actions/update': async (body) => ({
        action: (await app.updateActionValue(body.id, body.value)).toJSON(),
      }),
      'POST /api/actions/clear': async () => {
        const review = await app.clearActions();
        return { cleared: true, review };
      },
      'POST /api/actions/reorder': async (body) => {
        await app.reorderActions(body.order || []);
        return { ok: true };
      },
      'POST /api/preview': async (body) => app.preview(body),
      'GET /api/feature': async (query) => app.lookupFeature(query),
      'GET /api/features': async () => ({ features: app.listFeatures() }),
    'GET /api/url': async (query) => app.lookupUrl(query),
    'GET /api/start-urls': async () => app.startUrls(),
      'POST /api/generate': async (body) => app.generate(body),
      'GET /api/review': async () => app.reviewStatus(),
      'POST /api/review': async (body) => app.startReview(body),
      'POST /api/review/validate': async () => app.validateReview(),
      'POST /api/config': async (body) => ({ config: app.updateConfig(body) }),
    };
  }

  async #handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (!this.origin || req.headers.host !== new URL(this.origin).host ||
        (req.headers.origin !== undefined && req.headers.origin !== this.origin) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
      return sendJson(res, 403, { error: 'Origem nao autorizada.' });
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const key = `${req.method} ${url.pathname}`;

    if (url.pathname.startsWith('/api/')) {
      const token = req.headers['x-qa-skill-token'];
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
          !timingSafeEqual(Buffer.from(token), Buffer.from(this.apiToken))) {
        return sendJson(res, 403, { error: 'Token da sessao invalido.' });
      }
      if (req.method === 'POST' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return sendJson(res, 415, { error: 'Use Content-Type application/json.' });
      }
    }

    if (this.routes[key]) {
      const mutation = req.method === 'POST' && key !== 'POST /api/session/new' && key !== 'POST /api/review/validate';
      let trackedMutation = false;
      try {
        if (req.method === 'POST' && key !== 'POST /api/session/new' && this.newSession) {
          throw new Error('Aguarde a inicializacao da nova sessao.');
        }
        if (mutation) {
          this.activeMutations += 1;
          trackedMutation = true;
        }
        const body = req.method === 'POST' ? await readJsonBody(req) : Object.fromEntries(url.searchParams);
        const payload = await this.routes[key](body);
        return sendJson(res, 200, payload ?? { ok: true });
      } catch (error) {
        this.logger?.error(`${key} falhou:`, error.message);
        return sendJson(res, 400, { error: error.message });
      } finally {
        if (trackedMutation) this.activeMutations -= 1;
      }
    }

    if (req.method === 'GET') return this.#serveStatic(url.pathname, res);
    return sendJson(res, 404, { error: 'Rota nao encontrada.' });
  }

  #serveStatic(pathname, res) {
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.join(this.assetsDir, relative);
    if (!filePath.startsWith(this.assetsDir)) {
      return sendJson(res, 403, { error: 'Acesso negado.' });
    }
    fs.readFile(filePath, (error, content) => {
      if (error) return sendJson(res, 404, { error: 'Arquivo nao encontrado.' });
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(filePath)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      if (relative === 'index.html') {
        return res.end(content.toString('utf8').replace('</head>', `<meta name="qa-skill-token" content="${this.apiToken}">\n</head>`));
      }
      res.end(content);
    });
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) {
        reject(new Error('Payload muito grande.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error('JSON invalido no corpo da requisicao.'));
      }
    });
  });
}

module.exports = { UiServer };
