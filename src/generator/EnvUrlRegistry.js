'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { toPascalCase, toKebabCase, escapeSingleQuotes, escapeRegExp } = require('../core/naming');

const URL_LITERAL = /['"`](https?:\/\/[^'"`\s]+)['"`]/g;
const GROUP_BLOCK = /const\s+([A-Z][A-Z0-9_]*)\s*=\s*\{([\s\S]*?)\n\}\s*;/g;
const SCALAR_CONST = /const\s+([A-Z][A-Z0-9_]*)\s*=\s*['"`](https?:\/\/[^'"`\s]+)['"`]\s*;/g;
const FUNCTION_BLOCK = /function\s+(get[A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{([\s\S]*?)\n\}/g;
const GROUP_KEY_BEFORE = /([A-Za-z_$][\w$]*|'[^']*'|"[^"]*")\s*:\s*$/;
const ENV_CONST = /\bconst\s+ENV\s*=/;

const MANAGED_BEGIN = '// >>> Skill Recorder cucumber: URLs registradas automaticamente';
const MANAGED_END = '// <<< Skill Recorder cucumber';
const LEGACY_MANAGED_BEGIN = '// >>> QA Skill Recorder: URLs registradas automaticamente';
const LEGACY_MANAGED_END = '// <<< QA Skill Recorder';
const ENV_PLACEHOLDER = '{env}';
const HELPER = 'resolveEnvUrl';
const MANAGED_ENV_CONST = 'QA_SKILL_ENV';
const ENV_SET_CONST = 'ENV_FROM_VARIABLE';
const START_MARKER = '// Skill Recorder cucumber - URL inicial da ultima gravacao: ';
const START_MARKER_LINE = /^\/\/ (?:QA Skill Recorder|Skill Recorder cucumber) - URL inicial da ultima gravacao: (get[A-Za-z0-9_]*)\((?:'((?:[^'\\]|\\.)*)')?\)[ \t]*$/m;
const HOST_PREFIXES = ['www', 'app', 'web', 'portal', 'api'];
const DEFAULT_ENV_TOKENS = [
  'dev', 'develop', 'qa', 'hml', 'homolog', 'homologacao', 'stg', 'stage', 'staging',
  'uat', 'sit', 'tst', 'test', 'preprod', 'prd', 'prod',
];

const isIdentifier = (value) => /^[A-Za-z_$][\w$]*$/.test(value);
const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();
const startsWithPath = (full, base) => !base || samePath(full, base) || full.toLowerCase().startsWith(`${base.toLowerCase()}/`);

function syntaxError(source) {
  try {
    // eslint-disable-next-line no-new
    new vm.Script(`(function (exports, require, module, __filename, __dirname) {\n${source}\n})`);
    return '';
  } catch (error) {
    return error.message;
  }
}

/**
 * Le e mantem o arquivo de ambiente do projeto (ex.: tests/support/env.js).
 *
 * Objetivo: manter URLs http(s) FORA dos arquivos .feature e padronizadas por ambiente.
 * - URL ja existente (mesma URL, mesma origem ou mesmo padrao de ambiente) -> reutiliza o getter atual.
 * - Mesma aplicacao em outro ambiente de um mapa existente -> acrescenta o ambiente ao mapa.
 * - URL desconhecida -> registra um getter novo em um bloco gerenciado, com o ambiente parametrizado:
 *     host com token de ambiente (wwwqa, app-hml...) -> template 'https://www{env}.dominio' ({env} = QA_SKILL_TARGET_ENV);
 *     host com ids por ambiente (Cloud Run etc.)      -> mapa { qa: 'https://...' } por ambiente;
 *     host sem ambiente                               -> origem fixa.
 */
class EnvUrlRegistry {
  /**
   * @param {object} deps
   * @param {string} deps.envFilePath caminho absoluto do env.js (pode nao existir)
   * @param {import('../core/ports').Logger} [deps.logger]
   * @param {string} [deps.envVariable] variavel de ambiente que escolhe o ambiente (QA_SKILL_TARGET_ENV)
   * @param {string} [deps.defaultEnv] ambiente padrao quando a variavel nao estiver definida
   * @param {string[]} [deps.envTokens] nomes de ambiente reconhecidos no host
   */
  constructor({ envFilePath, logger, envVariable = 'QA_SKILL_TARGET_ENV', defaultEnv = 'dev', envTokens = DEFAULT_ENV_TOKENS }) {
    this.envFilePath = envFilePath;
    this.logger = logger;
    this.envVariable = /^[A-Z_][A-Z0-9_]*$/i.test(envVariable || '') ? envVariable : 'QA_SKILL_TARGET_ENV';
    this.defaultEnv = String(defaultEnv || 'dev').toLowerCase();
    this.envTokens = (envTokens?.length ? envTokens : DEFAULT_ENV_TOKENS).map((token) => String(token).toLowerCase());
    /** @type {Map<string, object>} */
    this.byUrl = new Map();
    this.aliases = [];
    this.bases = [];
    this.groupKeys = new Map();
    this.changes = [];
    this.source = '';
    this.eol = '\n';
    this.loaded = false;
  }

  get exists() {
    return Boolean(this.envFilePath) && fs.existsSync(this.envFilePath);
  }

  #read() {
    try {
      const raw = fs.readFileSync(this.envFilePath, 'utf8');
      this.eol = raw.includes('\r\n') ? '\r\n' : '\n';
      return raw.replace(/\r\n/g, '\n');
    } catch (error) {
      throw new Error(`Nao foi possivel ler env.js em ${this.envFilePath}: ${error.message}`, { cause: error });
    }
  }

  /** Indexa URLs e getters ja presentes no arquivo de ambiente. */
  load() {
    this.byUrl = new Map();
    this.aliases = [];
    this.bases = [];
    this.groupKeys = new Map();
    this.loaded = true;
    if (!this.exists) {
      this.logger?.info?.(`env.js nao encontrado em ${this.envFilePath}: sera criado ao cadastrar uma URL.`);
      return this;
    }

    this.source = this.#read();
    const groups = this.#parseGroups(this.source);
    const getters = this.#parseGetters(this.source);

    for (const [groupName, { items, isMap }] of groups) {
      const getter = getters.find((candidate) => candidate.references.includes(groupName));
      if (!getter) continue;
      const name = EnvUrlRegistry.friendlyName(groupName);
      if (isMap) this.groupKeys.set(groupName, new Set(items.map((item) => item.key).filter(Boolean)));
      for (const { key, url } of items) {
        const entry = {
          name,
          accessor: getter ? getter.name : '',
          args: getter ? getter.args : [],
          isNew: false,
          group: isMap ? groupName : '',
          constName: groupName,
          envKey: key,
          managed: Boolean(getter?.body.includes(`${HELPER}(`)),
          recordedEnv: getter ? EnvUrlRegistry.#pinnedEnv(getter.body, groupName) : '',
          defaultRoute: getter ? EnvUrlRegistry.#defaultRoute(getter.args) : '',
        };
        this.#index(url, entry);
        this.aliases.push({ ...entry, url });
      }
    }
    return this;
  }

  static #pinnedEnv(body, constName) {
    const match = new RegExp(`${HELPER}\\(\\s*${constName}\\s*,\\s*route\\s*,\\s*'([^']*)'`).exec(body);
    return match ? match[1].toLowerCase() : '';
  }

  static #defaultRoute(args) {
    const match = /^route\s*=\s*'((?:[^'\\]|\\.)*)'$/.exec(String(args?.[0] || ''));
    return match ? match[1].replace(/\\'/g, "'") : '';
  }

  /** URL concreta de um getter no ambiente informado (template {env} ou chave do mapa) + rota. */
  urlOf(accessor, route = null, env = '') {
    if (!this.loaded) this.load();
    const candidates = [...this.byUrl.values()].filter((entry) => entry.accessor === accessor && !entry.isNew);
    if (!candidates.length) return '';
    const target = String(env || candidates[0].recordedEnv || this.defaultEnv).toLowerCase();
    const entry = candidates.find((item) => item.envKey === target) || candidates.find((item) => item.envKey === this.defaultEnv) || candidates[0];
    const base = String(entry.url).replace(/\{env\}/g, target).replace(/\/+$/, '');
    const path = route === null ? entry.defaultRoute || '' : route;
    if (!path) return base;
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
  }

  /**
   * URLs do env.js para a tela "1. Gravar" (o env.js e a unica fonte; nada e salvo na pasta da ferramenta).
   * `current` = URL inicial da ultima gravacao (marcador no bloco gerenciado).
   */
  startUrls() {
    if (!this.loaded) this.load();
    const marker = START_MARKER_LINE.exec(this.source || '');
    const current = marker ? this.urlOf(marker[1], marker[2] === undefined ? '' : marker[2].replace(/\\'/g, "'")) : '';
    const seen = new Set();
    const urls = [];
    for (const entry of this.byUrl.values()) {
      if (!entry.accessor || entry.isNew) continue;
      const url = entry.url.includes(ENV_PLACEHOLDER) ? this.urlOf(entry.accessor, '') : String(entry.url).replace(/\/+$/, '');
      if (url && !seen.has(url)) {
        seen.add(url);
        urls.push({ url, accessor: entry.accessor, name: entry.name });
      }
    }
    return { current, urls };
  }

  /** Grava no bloco gerenciado qual getter abriu a ultima gravacao (sem URL literal). */
  #markStartUrl(analysis) {
    const { entry } = analysis;
    if (!this.exists || !entry?.accessor) return false;
    const original = this.#read();
    if (!original) return false;
    const startRoute = entry.managed
      ? String(analysis.url).trim().replace(/^https?:\/\/[^/?#]+/i, '')
      : analysis.route;
    const route = startRoute ? `'${escapeSingleQuotes(startRoute)}'` : '';
    const line = `${START_MARKER}${entry.accessor}(${route})`;
    let source = this.#ensureManagedBlock(original);
    source = START_MARKER_LINE.test(source)
      ? source.replace(START_MARKER_LINE, () => line)
      : source.replace(MANAGED_END, () => `${line}\n${MANAGED_END}`);
    if (source === original) return false;
    return this.#write(source, `URL inicial -> ${entry.accessor}(${route})`);
  }

  /** const GRUPO = { dev: 'url', ... }  e  const X_URL = 'url'; */
  #parseGroups(source) {
    const groups = new Map();
    const declarations = new Map();
    for (const match of source.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*([^;\n]+);?/g)) {
      if (!match[2].trim().startsWith('{')) declarations.set(match[1], match[2].trim());
    }
    const blocks = [...source.matchAll(new RegExp(GROUP_BLOCK.source, 'g'))];
    const values = new Map();
    const resolve = (expression) => {
      const text = expression.trim();
      const literal = /^(['"])([^'"\\]*)\1$/.exec(text);
      if (literal) return literal[2];
      if (values.has(text)) return values.get(text);
      if (/^`[^`\\]*`$/.test(text)) {
        let complete = true;
        const value = text.slice(1, -1).replace(/\$\{([A-Z][A-Z0-9_]*(?:\.[\w$]+)?)\}/g, (_match, reference) => {
          if (!values.has(reference)) complete = false;
          return values.get(reference) || '';
        });
        return complete && !value.includes('${') ? value : null;
      }
      return null;
    };
    // Resolve apenas valores estaticos; nunca executa o env.js do projeto.
    for (let pass = 0; pass <= declarations.size + blocks.length; pass += 1) {
      let changed = false;
      for (const [name, expression] of declarations) {
        if (values.has(name)) continue;
        const value = resolve(expression);
        if (value !== null) { values.set(name, value); changed = true; }
      }
      for (const [, name, body] of blocks) {
        for (const match of body.matchAll(/^\s*([\w$]+|'[^']*'|"[^"]*")\s*:\s*(.+?)(?:,\s*)?$/gm)) {
          const key = match[1].replace(/^['"]|['"]$/g, '');
          const reference = `${name}.${key}`;
          if (values.has(reference)) continue;
          const value = resolve(match[2]);
          if (value !== null) { values.set(reference, value); changed = true; }
        }
      }
      if (!changed) break;
    }

    GROUP_BLOCK.lastIndex = 0;
    let match;
    while ((match = GROUP_BLOCK.exec(source)) !== null) {
      const [, groupName, body] = match;
      const items = [];
      URL_LITERAL.lastIndex = 0;
      let urlMatch;
      while ((urlMatch = URL_LITERAL.exec(body)) !== null) {
        const keyMatch = GROUP_KEY_BEFORE.exec(body.slice(0, urlMatch.index));
        items.push({ key: keyMatch ? keyMatch[1].replace(/^['"]|['"]$/g, '') : '', url: urlMatch[1] });
      }
      for (const [reference, url] of values) {
        if (!reference.startsWith(`${groupName}.`) || !/^https?:\/\//.test(url)) continue;
        const key = reference.slice(groupName.length + 1);
        if (!items.some((item) => item.key === key)) items.push({ key, url });
      }
      if (items.length) groups.set(groupName, { items, isMap: true });
    }

    SCALAR_CONST.lastIndex = 0;
    while ((match = SCALAR_CONST.exec(source)) !== null) {
      const [, constName, url] = match;
      if (!groups.has(constName)) groups.set(constName, { items: [{ key: '', url }], isMap: false });
    }
    for (const [name, url] of values) {
      if (!name.includes('.') && /^https?:\/\//.test(url) && !groups.has(name)) {
        groups.set(name, { items: [{ key: '', url }], isMap: false });
      }
    }
    this.constantDependencies = new Map([...declarations].map(([name, expression]) =>
      [name, [...expression.matchAll(/\b[A-Z][A-Z0-9_]*\b/g)].map((item) => item[0])]));
    for (const [, name, body] of blocks) {
      this.constantDependencies.set(name, [...body.matchAll(/\b[A-Z][A-Z0-9_]*\b/g)].map((item) => item[0]));
    }
    return groups;
  }

  /** function getX() { ... } -> quais constantes de URL a funcao referencia. */
  #parseGetters(source) {
    const getters = [];
    FUNCTION_BLOCK.lastIndex = 0;
    let match;
    while ((match = FUNCTION_BLOCK.exec(source)) !== null) {
      const [, name, rawArgs, body] = match;
      const references = [...new Set((body.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) || []))];
      const args = rawArgs
        .split(',')
        .map((arg) => arg.trim())
        .filter(Boolean);
      getters.push({ name, args, references, body });
    }
    for (const getter of getters) {
      const seen = new Set(getter.references);
      const visit = (reference) => {
        for (const dependency of this.constantDependencies.get(reference) || []) {
          if (seen.has(dependency)) continue;
          seen.add(dependency);
          visit(dependency);
        }
      };
      getter.references.forEach(visit);
      getter.references = [...seen];
    }
    // Getters sem argumentos obrigatorios sao preferidos (chamada direta).
    return getters.sort((a, b) => a.args.length - b.args.length);
  }

  #index(url, entry) {
    const key = EnvUrlRegistry.normalize(url);
    const stored = { ...entry, url };
    if (!this.byUrl.has(key)) this.byUrl.set(key, stored);
    this.#addBase(url, stored);
  }

  /** Origem (ou template) reutilizavel por outras URLs: so faz sentido quando existe um getter. */
  #addBase(url, entry) {
    const parts = EnvUrlRegistry.split(url);
    if (!parts || !entry.accessor) return;
    const template = parts.host.includes(ENV_PLACEHOLDER);
    const hostPattern = template
      ? new RegExp(`^${escapeRegExp(parts.host).replace(escapeRegExp(ENV_PLACEHOLDER), '([a-z0-9]+)')}$`, 'i')
      : null;
    this.bases.push({ entry, ...parts, template, hostPattern });
  }

  /** Compara URLs ignorando barra final, querystring e hash de rota. */
  static normalize(url) {
    return String(url || '')
      .trim()
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }

  /** https://Host:8080/app/#/x -> { scheme: 'https', host: 'host:8080', path: '/app' } */
  static split(url) {
    const match = /^(https?):\/\/([^/?#\s]+)([^?#\s]*)/i.exec(String(url || '').trim());
    if (!match) return null;
    return { scheme: match[1].toLowerCase(), host: match[2].toLowerCase(), path: match[3].replace(/\/+$/, '') };
  }

  /**
   * Token de ambiente no host: "wwwqa.demo.example.com" -> { token: 'qa', siteHost: 'www{env}.demo.example.com' };
   * "app-hml.example.test" -> { token: 'hml', siteHost: 'app-{env}.example.test' }. O TLD nunca e considerado.
   */
  static envTokenOf(host, tokens = DEFAULT_ENV_TOKENS) {
    const labels = String(host || '').toLowerCase().split('.');
    const known = new Set(tokens);
    const prefixed = new RegExp(`^(${HOST_PREFIXES.join('|')})(${[...known].map(escapeRegExp).join('|')})$`);
    for (let index = 0; index < labels.length - 1; index += 1) {
      const rebuild = (label) => [...labels.slice(0, index), label, ...labels.slice(index + 1)].join('.');
      const parts = labels[index].split('-');
      const position = parts.findIndex((part) => known.has(part));
      if (position !== -1) {
        const token = parts[position];
        parts[position] = ENV_PLACEHOLDER;
        return { token, siteHost: rebuild(parts.join('-')) };
      }
      const match = prefixed.exec(labels[index]);
      if (match) return { token: match[2], siteHost: rebuild(`${match[1]}${ENV_PLACEHOLDER}`) };
    }
    return null;
  }

  /** Hosts com ids por ambiente (ex.: numero do projeto no Cloud Run) nao viram template. */
  static isOpaqueHost(host) {
    return String(host || '')
      .split(/[.:-]+/)
      .some((part) => /^\d{6,}$/.test(part) || /^[0-9a-f]{12,}$/i.test(part));
  }

  /** DEMO -> "Demo"; MUSTANG_ORDER -> "Mustang Order"; FRONTEND -> "Frontend". */
  static friendlyName(constName) {
    return String(constName)
      .replace(/_?(BASE_)?URLS?$/i, '')
      .split('_')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(' ')
      .trim();
  }

  /** Deriva um nome de pagina a partir do host quando a URL e nova. */
  static nameFromUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') {
        const file = decodeURIComponent(parsed.pathname).split('/').filter(Boolean).pop() || '';
        return EnvUrlRegistry.#toName(file.replace(/\.[a-z0-9]+$/i, ''));
      }
      const host = parsed.hostname.replace(/^www\./i, '').split('.').filter(Boolean);
      const hostName = EnvUrlRegistry.#isGenericHostPart(host[0]) ? host.slice(0, 2) : [host[0]];
      return EnvUrlRegistry.#toName([...hostName, ...EnvUrlRegistry.#pathWords(parsed.pathname, 1)].join(' ')) || 'Aplicacao';
    } catch {
      return 'Aplicacao';
    }
  }

  /** Nome a partir do host sem o ambiente: "www{env}.demo.example.com" -> "Demo Example". */
  static nameFromSite(siteHost, urlPath = '') {
    const labels = String(siteHost)
      .replace(/:\d+$/, '')
      .split('.')
      .map((label) => label.replace(ENV_PLACEHOLDER, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, ''))
      .filter((label) => label && label.toLowerCase() !== 'www');
    if (labels.length > 1) labels.pop();
    const hostWords = labels.slice(0, labels[0]?.includes('-') ? 1 : 2);
    return EnvUrlRegistry.#toName([...hostWords, ...EnvUrlRegistry.#pathWords(urlPath, 1)].join(' ')) || 'Aplicacao';
  }

  static #pathWords(urlPath, limit) {
    return decodeURIComponent(String(urlPath || ''))
      .split('/')
      .filter((part) => part && !EnvUrlRegistry.#isOpaqueToken(part))
      .slice(0, limit);
  }

  /** Hosts genericos precisam do dominio seguinte para virar um nome util. */
  static #isGenericHostPart(part) {
    return ['login', 'auth', 'sso', 'app', 'web', 'portal', 'api'].includes(String(part).toLowerCase());
  }

  /** GUIDs, hashes e ids numericos nunca devem aparecer no nome da pagina. */
  static #isOpaqueToken(part) {
    return (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part) ||
      /^[0-9a-f]{16,}$/i.test(part) ||
      /^\d+$/.test(part) ||
      part.length > 24
    );
  }

  static #toName(raw) {
    const words = String(raw || '')
      .replace(/---/g, ' ')
      .replace(/[^a-zA-Z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((word) => word && !EnvUrlRegistry.#isOpaqueToken(word));
    return words
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  }

  // ------------------------------------------------------------------ analise
  /**
   * Classifica a URL em relacao ao env.js, sem alterar nada.
   * status: exists | origin | template | variant | new | unsupported
   */
  analyze(url) {
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(String(url || ''))) {
      throw new TypeError('URL invalida: caracteres de controle e quebras de linha nao sao permitidos.');
    }
    if (!this.loaded) this.load();
    const parts = EnvUrlRegistry.split(url);
    if (!parts) return { status: 'unsupported', url, entry: null };

    const exact = this.byUrl.get(EnvUrlRegistry.normalize(url));
    if (exact) {
      const basePath = EnvUrlRegistry.split(exact.value || exact.url)?.path || '';
      const route = exact.managed ? this.#navigationRoute(url, basePath, exact.defaultRoute) : '';
      const entry = route ? this.#routeEntry(exact, route, url) : exact;
      return this.#result('exists', url, parts, entry, { route });
    }

    const base = this.#matchBase(parts);
    if (base) {
      const route = this.#navigationRoute(url, base.path, base.entry.defaultRoute);
      const entry = route ? this.#routeEntry(base.entry, route, url) : base.entry;
      const envToken = base.template ? (base.hostPattern.exec(parts.host) || [])[1] || '' : '';
      return this.#result(base.template ? 'template' : 'origin', url, parts, entry, { base, route, envToken });
    }

    const env = EnvUrlRegistry.envTokenOf(parts.host, this.envTokens);
    const variant = env && this.#variantOf(env, parts);
    if (variant) {
      const route = this.#navigationRoute(url, variant.path, variant.entry.defaultRoute);
      const entry = route ? this.#routeEntry(variant.entry, route, url) : variant.entry;
      return this.#result('variant', url, parts, entry, { base: variant, route, envToken: env.token });
    }

    return this.#result('new', url, parts, this.#buildNewEntry(url, parts, env), { envToken: env?.token || '' });
  }

  #navigationRoute(url, basePath, defaultRoute = '') {
    const path = String(url).trim().replace(/^https?:\/\/[^/?#]+/i, '').slice(basePath.length);
    if (path === defaultRoute) return '';
    return path || (defaultRoute ? '/' : '');
  }

  #result(status, url, parts, entry, { base = null, route = '', envToken = '' } = {}) {
    const schemes = new Set(this.bases.filter((item) => !item.entry.isNew || item.entry.persisted).map((item) => item.scheme));
    const schemeStandardized = base && base.scheme !== parts.scheme ? { from: parts.scheme, to: base.scheme } : null;
    const schemeWarning =
      status === 'new' && schemes.size && !schemes.has(parts.scheme)
        ? `As URLs do env.js usam ${[...schemes].join('/')}; a URL informada usa ${parts.scheme}. Confirme o protocolo.`
        : '';
    return {
      status,
      url,
      entry,
      route,
      envToken,
      scheme: parts.scheme,
      schemeStandardized,
      schemeWarning,
      group: base?.entry.group || '',
      origin: `${parts.scheme}://${parts.host}`,
      needsGetterUpdate: status === 'variant' && !base.entry.managed,
    };
  }

  #matchBase(parts) {
    let best = null;
    for (const base of this.bases) {
      const hostMatches = base.template ? base.hostPattern.test(parts.host) : base.host === parts.host;
      if (!hostMatches || !startsWithPath(parts.path, base.path)) continue;
      if (!best || base.path.length > best.path.length || (best.template && !base.template)) best = base;
    }
    return best;
  }

  /** Mesma aplicacao (host igual exceto o ambiente) cadastrada em um mapa por ambiente. */
  #variantOf(env, parts) {
    for (const base of this.bases) {
      if (base.template || !base.entry.group || !base.entry.envKey) continue;
      if (this.groupKeys.get(base.entry.group)?.has(env.token)) continue;
      const other = EnvUrlRegistry.envTokenOf(base.host, this.envTokens);
      if (!other || other.siteHost !== env.siteHost || other.token === env.token) continue;
      if (!startsWithPath(parts.path, base.path)) continue;
      return base;
    }
    return null;
  }

  #takenNames() {
    return new Set([...this.byUrl.values()].map((entry) => entry.name));
  }

  #uniqueName(baseName, isFree = () => true) {
    const taken = this.#takenNames();
    let name = baseName;
    let counter = 2;
    while (taken.has(name) || !isFree(name)) name = `${baseName} ${counter++}`;
    return name;
  }

  /** Outra rota da mesma origem: reaproveita o getter existente e apenas acrescenta a rota. */
  #routeEntry(entry, route, url) {
    const known = new Set(entry.name.toLowerCase().split(/\s+/));
    const words = EnvUrlRegistry.#toName(EnvUrlRegistry.#pathWords(route, 3).join(' ')).split(' ').filter(Boolean);
    while (words.length > 1 && known.has(words[0].toLowerCase())) words.shift();
    const suffix = words.slice(0, 2).join(' ');
    return { ...entry, name: this.#uniqueName(suffix ? `${entry.name} ${suffix}` : entry.name), route, url, isNew: false };
  }

  #buildNewEntry(url, parts, env) {
    const kind = !env ? 'plain' : EnvUrlRegistry.isOpaqueHost(parts.host) ? 'map' : 'template';
    const baseName = env ? EnvUrlRegistry.nameFromSite(env.siteHost, parts.path) : EnvUrlRegistry.nameFromUrl(url);
    const declared = (name) => {
      const accessor = `get${toPascalCase(name)}Url`;
      return !new RegExp(`\\b(function\\s+${accessor}\\b|const\\s+${EnvUrlRegistry.#constName(name, kind)}\\b)`).test(this.source);
    };
    const name = this.#uniqueName(baseName, declared);

    return {
      name,
      accessor: `get${toPascalCase(name)}Url`,
      args: ["route = ''"],
      isNew: true,
      url,
      kind,
      constName: EnvUrlRegistry.#constName(name, kind),
      value: kind === 'template' ? `${parts.scheme}://${env.siteHost}` : `${parts.scheme}://${parts.host}`,
      envKey: env?.token || '',
      group: kind === 'map' ? EnvUrlRegistry.#constName(name, kind) : '',
      defaultRoute: String(url).trim().replace(/^https?:\/\/[^/?#]+/i, ''),
      managed: true,
    };
  }

  static #constName(name, kind) {
    return `${toKebabCase(name).replace(/-/g, '_').toUpperCase()}_${kind === 'map' ? 'URLS' : 'URL'}`;
  }

  // ---------------------------------------------------------------- registro
  /**
   * Nome de pagina para a URL. Registra no env.js quando desconhecida.
   * @param {string} url
   * @param {{register?: boolean}} [options]
   */
  resolve(url, { register = false } = {}) {
    const analysis = this.analyze(url);
    if (analysis.status === 'unsupported') {
      const entry = { name: EnvUrlRegistry.nameFromUrl(url), accessor: '', args: [], isNew: true, url };
      this.byUrl.set(EnvUrlRegistry.normalize(url), entry);
      return entry;
    }
    if (register) this.#persist(analysis);
    this.#remember(analysis);
    return analysis.entry;
  }

  /** Cadastra a URL no env.js quando necessario e devolve a analise com `written`. */
  register(url) {
    const analysis = this.analyze(url);
    if (analysis.status === 'unsupported') return { ...analysis, written: false };
    const written = this.#persist(analysis);
    this.#remember(analysis);
    const pinned = this.#pinRecordedEnv(analysis);
    this.#markStartUrl(analysis);
    return { ...analysis, written: written || pinned, recordedEnv: analysis.entry?.managed ? this.recordedEnvOf(analysis) : '' };
  }

  /** Ambiente da URL informada (ex.: wwwqa -> qa); vazio quando o host nao tem ambiente. */
  recordedEnvOf(analysis) {
    const parts = EnvUrlRegistry.split(analysis?.url);
    return analysis?.envToken || (parts && EnvUrlRegistry.envTokenOf(parts.host, this.envTokens)?.token) || '';
  }

  /**
   * Getter gerenciado passa a abrir, sem a variavel de ambiente, o mesmo ambiente da URL inicial informada
   * (ex.: gravou em wwwqa -> executa em wwwqa). Com a variavel definida, ela continua prevalecendo.
   */
  #pinRecordedEnv(analysis) {
    const { entry } = analysis;
    const env = this.recordedEnvOf(analysis);
    if (!this.exists || !env || !entry?.accessor || !entry.managed || !entry.constName) return false;
    const original = this.#read();
    if (!original) return false;
    const source = this.#ensureHelper(original);
    const call = new RegExp(
      `(function\\s+${entry.accessor}\\s*\\([^)]*\\)\\s*\\{\\s*return\\s+${HELPER}\\(\\s*${entry.constName}\\s*,\\s*route)(?:\\s*,\\s*'[^']*')?(\\s*\\))`
    );
    const match = call.exec(source);
    if (!match) return false;
    const updated = source.replace(match[0], `${match[1]}, '${escapeSingleQuotes(env)}'${match[2]}`);
    if (updated === original) return false;
    if (!this.#write(updated, `${entry.accessor}() abre ${env} sem ${this.envVariable}`)) return false;
    this.changes.push({
      status: 'recordedEnv',
      url: analysis.url,
      name: entry.name,
      accessor: entry.accessor,
      constName: entry.constName,
      kind: entry.kind || '',
      value: entry.value || analysis.origin,
      envToken: env,
      needsGetterUpdate: false,
    });
    return true;
  }

  #remember(analysis) {
    const { entry } = analysis;
    const key = EnvUrlRegistry.normalize(analysis.url);
    if (!this.byUrl.has(key)) this.byUrl.set(key, entry);
    if (analysis.status === 'new' && !entry.indexed) {
      entry.indexed = true;
      this.#addBase(entry.value, entry);
      if (entry.group) this.groupKeys.set(entry.group, new Set([entry.envKey]));
    }
    if (analysis.status === 'variant') this.groupKeys.get(analysis.group)?.add(analysis.envToken);
  }

  #persist(analysis) {
    let written = false;
    if (analysis.status === 'new') written = this.#appendNew(analysis.entry);
    if (analysis.status === 'variant') written = this.#addVariant(analysis);
    if (written) {
      analysis.entry.persisted = true;
      this.changes.push({
        status: analysis.status,
        url: analysis.url,
        name: analysis.entry.name,
        accessor: analysis.entry.accessor,
        constName: analysis.status === 'variant' ? analysis.group : analysis.entry.constName,
        kind: analysis.entry.kind || 'map',
        value: analysis.entry.value || analysis.origin,
        envToken: analysis.envToken,
        needsGetterUpdate: analysis.needsGetterUpdate,
      });
    }
    return written;
  }

  #appendNew(entry) {
    let source = this.exists ? this.#read() : "'use strict';\n\nmodule.exports = {};\n";
    if (new RegExp(`function\\s+${entry.accessor}\\s*\\(`).test(source)) return false;
    source = this.#ensureHelper(this.#ensureManagedBlock(source));
    source = source.replace(MANAGED_END, () => `${this.#declaration(entry)}\n\n${MANAGED_END}`);
    source = this.#insertIntoExports(source, entry.accessor);
    return this.#write(source, `"${entry.name}" (${entry.accessor})`);
  }

  #declaration(entry) {
    const commentUrl = JSON.stringify(String(entry.url))
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const envNote = {
      template: ` — ambiente via ${this.envVariable}: troque apenas o {env} (dev, qa, hml...)`,
      map: ` — uma URL por ambiente (${this.envVariable}); acrescente as demais chaves`,
      plain: '',
    }[entry.kind];
    const key = isIdentifier(entry.envKey) ? entry.envKey : `'${escapeSingleQuotes(entry.envKey)}'`;
    const value = entry.kind === 'map'
      ? [`const ${entry.constName} = {`, `  ${key}: '${escapeSingleQuotes(entry.value)}'`, '};']
      : [`const ${entry.constName} = '${escapeSingleQuotes(entry.value)}';`];
    return [
      `// ${entry.name}: gravada pelo Skill Recorder cucumber a partir de ${commentUrl}${envNote}`,
      ...value,
      '',
      `function ${entry.accessor}(route = '${escapeSingleQuotes(entry.defaultRoute)}') {`,
      `  return ${HELPER}(${entry.constName}, route${entry.envKey ? `, '${escapeSingleQuotes(entry.envKey)}'` : ''});`,
      '}',
    ].join('\n');
  }

  #ensureManagedBlock(source) {
    if (source.includes(LEGACY_MANAGED_BEGIN) && source.includes(LEGACY_MANAGED_END)) {
      source = source.replace(LEGACY_MANAGED_BEGIN, MANAGED_BEGIN).replace(LEGACY_MANAGED_END, MANAGED_END);
    }
    if (source.includes(MANAGED_BEGIN) && source.includes(MANAGED_END)) return source;
    const block = `${MANAGED_BEGIN}\n${MANAGED_END}\n`;
    const exportsIndex = source.lastIndexOf('module.exports');
    if (exportsIndex === -1) return `${source.replace(/\n*$/, '\n')}\n${block}`;
    return `${source.slice(0, exportsIndex)}${block}\n${source.slice(exportsIndex)}`;
  }

  /** Funcao unica que resolve template/mapa para o ambiente atual (reutilizada por todos os getters gerados). */
  #ensureHelper(source) {
    const existing = new RegExp(`(/\\*\\*[^\\n]*\\*/\\n)?function\\s+${HELPER}\\s*\\(([^)]*)\\)\\s*\\{[\\s\\S]*?\\n\\}`).exec(source);
    if (existing && /recordedEnv/.test(existing[2])) return source;
    const envId = ENV_CONST.test(source) ? 'ENV' : MANAGED_ENV_CONST;
    const helper = this.#helperLines(envId).join('\n');
    if (existing) return source.replace(existing[0], helper);
    const lines = [];
    if (envId === MANAGED_ENV_CONST && !source.includes(`const ${MANAGED_ENV_CONST}`)) {
      lines.push(`const ${MANAGED_ENV_CONST} = (process.env.${this.envVariable} || '${escapeSingleQuotes(this.defaultEnv)}').toLowerCase();`, '');
    }
    lines.push(helper);
    return source.replace(MANAGED_BEGIN, `${MANAGED_BEGIN}\n${lines.join('\n')}\n`);
  }

  /** Sem a variavel de ambiente, usa o ambiente em que a URL foi gravada (recordedEnv); com ela, o ambiente informado. */
  #helperLines(envId) {
    return [
      `const ${ENV_SET_CONST} = Boolean(process.env.${this.envVariable});`,
      `/** URL do ambiente: ${this.envVariable} quando definida; senao o ambiente da URL gravada (recordedEnv). Substitui {env} no template ou escolhe a chave no mapa. */`,
      `function ${HELPER}(source, route = '', recordedEnv = '') {`,
      `  const env = ${ENV_SET_CONST} || !recordedEnv ? ${envId} : recordedEnv.toLowerCase();`,
      '  const raw = typeof source === \'string\' ? source : source[env] || Object.values(source)[0];',
      `  const base = raw.replace(/\\{env\\}/g, env).replace(/\\/+$/, '');`,
      '  if (!route) return base;',
      "  return `${base}${route.startsWith('/') ? route : `/${route}`}`;",
      '}',
    ];
  }

  /** Acrescenta o novo ambiente ao mapa existente (ex.: FRONTEND.qa), sem tocar nas demais chaves. */
  #addVariant(analysis) {
    const source = this.#read();
    const group = analysis.group;
    const block = new RegExp(`(const\\s+${group}\\s*=\\s*\\{)([\\s\\S]*?)(\\n\\}\\s*;)`).exec(source);
    if (!block) return false;
    const indent = (/\n([ \t]+)\S/.exec(block[2]) || [])[1] || '  ';
    const body = block[2].replace(/\s+$/, '');
    const separator = body.trim() && !body.endsWith(',') ? ',' : '';
    const key = isIdentifier(analysis.envToken) ? analysis.envToken : `'${escapeSingleQuotes(analysis.envToken)}'`;
    const baseUrl = String(analysis.entry.url || '');
    const value = analysis.route ? analysis.origin : baseUrl.replace(/^https?:\/\/[^/?#]+/i, analysis.origin);
    const updated = `${block[1]}${body}${separator}\n${indent}${key}: '${escapeSingleQuotes(value)}'${block[3]}`;
    analysis.origin = value;
    return this.#write(source.replace(block[0], () => updated), `${group}.${analysis.envToken}`);
  }

  #insertIntoExports(source, accessor) {
    const exportsMatch = source.match(/module\.exports\s*=\s*\{([\s\S]*?)\n\}\s*;?/);
    if (!exportsMatch) return `${source}\nmodule.exports.${accessor} = ${accessor};\n`;
    if (new RegExp(`\\b${accessor}\\b`).test(exportsMatch[1])) return source;

    const body = exportsMatch[1].replace(/,?\s*$/, '');
    const replacement = `module.exports = {${body},\n  ${accessor}\n};`;
    return source.replace(exportsMatch[0], replacement);
  }

  /** Grava somente se o resultado continuar sendo JavaScript valido (preserva o EOL do arquivo). */
  #write(source, label) {
    const error = syntaxError(source);
    if (error) {
      throw new Error(`env.js nao atualizado (${label}): ${error}`);
    }
    fs.mkdirSync(path.dirname(this.envFilePath), { recursive: true });
    fs.writeFileSync(this.envFilePath, this.eol === '\r\n' ? source.replace(/\n/g, '\r\n') : source, 'utf8');
    this.source = source;
    this.logger?.info(`env.js atualizado: ${label}.`);
    return true;
  }

  /** Todas as paginas conhecidas, para gerar o catalogo de URLs. */
  entries() {
    if (!this.loaded) this.load();
    const entries = [...this.byUrl.values(), ...this.aliases].filter((entry) => entry.accessor);
    return [...new Map(entries.map((entry) => [`${entry.name}\0${entry.url}`, entry])).values()];
  }

  /** Caminho de import do env.js a partir de um diretorio gerado. */
  importPathFrom(dir) {
    const relative = path.relative(dir, this.envFilePath).replace(/\\/g, '/').replace(/\.js$/, '');
    return relative.startsWith('.') ? relative : `./${relative}`;
  }
}

module.exports = { EnvUrlRegistry, MANAGED_BEGIN, MANAGED_END, ENV_PLACEHOLDER, HELPER };
