'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PROBLEM_STATUSES = new Set(['undefined', 'ambiguous']);

/**
 * Extrai steps indefinidos/ambiguos do relatorio JSON do Cucumber.
 * @returns {{scenarios: number, problems: Array<{status: string, key: string, detail: string}>}}
 */
function parseCucumberJson(content) {
  const features = JSON.parse(content);
  const problems = [];
  let scenarios = 0;
  for (const feature of Array.isArray(features) ? features : []) {
    for (const element of feature.elements || []) {
      if (element.type !== 'background') scenarios += 1;
      for (const step of element.steps || []) {
        const status = step.result?.status;
        if (!PROBLEM_STATUSES.has(status)) continue;
        const text = `${String(step.keyword || '').trim()} ${step.name || ''}`.trim();
        problems.push({
          status,
          key: `${status}|${feature.uri}|${text}`,
          detail: `${status === 'undefined' ? 'Step indefinido' : 'Step ambiguo'} em ${feature.uri}:${step.line}: ${text}`,
        });
      }
    }
  }
  return { scenarios, problems };
}

/**
 * Executa `cucumber-js --dry-run` no projeto de destino para garantir que todos os steps
 * continuam definidos, sem ambiguidade e que os arquivos de suporte carregam sem erro.
 * Usa um config temporario (so `require` do projeto) para nao gerar relatorios HTML no projeto.
 */
class CucumberDryRun {
  /**
   * @param {object} [deps]
   * @param {string} [deps.nodePath] executavel do Node (padrao: o runtime atual)
   * @param {import('../core/ports').Logger} [deps.logger]
   */
  constructor({ nodePath = process.execPath, logger } = {}) {
    this.nodePath = nodePath;
    this.logger = logger;
  }

  cucumberBin(projectRoot) {
    const bin = path.join(projectRoot, 'node_modules', '@cucumber', 'cucumber', 'bin', 'cucumber.js');
    return fs.existsSync(bin) ? bin : '';
  }

  /**
   * @param {object} params
   * @param {string} params.projectRoot
   * @param {string} [params.cucumberConfig] config do projeto (para ler o `require`)
   * @param {string} [params.profile]
   * @param {string[]} [params.paths] features a validar
   * @param {number} [params.timeoutMs]
   * @returns {Promise<{ok: boolean, skipped?: boolean, error?: string, scenarios: number, problems: any[]}>}
   */
  async run({ projectRoot, cucumberConfig = 'cucumber.json', profile = 'default', paths = [], timeoutMs = 180000, signal }) {
    signal?.throwIfAborted();
    const bin = this.cucumberBin(projectRoot);
    if (!bin) return { ok: false, skipped: true, error: '@cucumber/cucumber nao instalado no projeto.', scenarios: 0, problems: [] };

    let projectProfile = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(path.resolve(projectRoot, cucumberConfig), 'utf8'));
      projectProfile = parsed?.[profile] || parsed?.default || {};
    } catch (error) {
      return { ok: false, skipped: true, error: `Config do Cucumber ilegivel (${cucumberConfig}): ${error.message}`, scenarios: 0, problems: [] };
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-skill-dryrun-'));
    const jsonFile = path.join(workDir, 'result.json');
    const configFile = path.join(workDir, 'cucumber.dryrun.json');
    const config = {
      default: {
        require: projectProfile.require || [],
        import: projectProfile.import || [],
        requireModule: projectProfile.requireModule || [],
        ...(projectProfile.worldParameters ? { worldParameters: projectProfile.worldParameters } : {}),
        format: [['json', jsonFile]],
        dryRun: true,
        paths: paths.length ? paths : projectProfile.paths || [],
      },
    };
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8');

    // O Cucumber resolve --config a partir do cwd: caminho relativo quando possivel (mesma unidade).
    const relativeConfig = path.relative(projectRoot, configFile);
    const configArg = path.isAbsolute(relativeConfig) ? configFile : relativeConfig;

    try {
      const result = await this.#spawn([bin, '--config', configArg], projectRoot, timeoutMs, signal);
      signal?.throwIfAborted();
      const content = fs.existsSync(jsonFile) ? fs.readFileSync(jsonFile, 'utf8') : '';
      if (!content.trim()) {
        const output = result.output.trim().split(/\r?\n/).slice(-15).join('\n');
        return { ok: false, error: result.timedOut ? 'tempo limite excedido' : `Cucumber nao gerou resultado (codigo ${result.code}). ${output}`, scenarios: 0, problems: [] };
      }
      const parsed = parseCucumberJson(content);
      return { ok: true, ...parsed };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, error: error.message, scenarios: 0, problems: [] };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  #spawn(args, cwd, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      let output = '';
      let timedOut = false;
      const child = spawn(this.nodePath, args, { cwd, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' } });
      const abort = () => child.kill();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutMs);
      const collect = (chunk) => {
        output = `${output}${chunk}`.slice(-20000);
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.on('error', (error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve({ code, output, timedOut });
      });
    });
  }

  /**
   * Compara duas execucoes: retorna os problemas novos (inexistentes na linha de base).
   * @returns {string[]} mensagens de erro
   */
  static compare(baseline, after) {
    if (!after.ok) {
      return baseline.ok ? [`cucumber --dry-run falhou apos a revisao: ${after.error}`] : [];
    }
    const known = new Set((baseline.ok ? baseline.problems : []).map((problem) => problem.key));
    const errors = after.problems.filter((problem) => !known.has(problem.key)).map((problem) => problem.detail);
    if (baseline.ok && after.scenarios < baseline.scenarios) {
      errors.push(`cucumber --dry-run encontrou menos cenarios apos a revisao (${after.scenarios} de ${baseline.scenarios}).`);
    }
    return errors;
  }
}

module.exports = { CucumberDryRun, parseCucumberJson };
