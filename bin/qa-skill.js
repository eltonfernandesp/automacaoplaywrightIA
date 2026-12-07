#!/usr/bin/env node
'use strict';

const { openBrowser } = require('../src/infra/BrowserLauncher');
const { normalizeServerPort } = require('../src/infra/ServerPort');
const { loadConfig } = require('../src/infra/ConfigLoader');
const { ConsoleLogger } = require('../src/infra/ConsoleLogger');
const { SkillApplication } = require('../src/app/SkillApplication');
const { UiServer } = require('../src/ui/UiServer');
const { resetExistingInstance } = require('../src/infra/ExistingInstance');

/** Converte argumentos de linha de comando em overrides de configuracao. */
function parseArgs(argv) {
  const overrides = { output: {}, server: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[(i += 1)];
    if (arg === '--port') overrides.server.port = Number(next());
    else if (arg === '--project') overrides.output.projectRoot = next();
    else if (arg === '--url') overrides.startUrl = next();
    else if (arg === '--language') overrides.language = next();
    else if (arg === '--browser') overrides.browserChannel = next();
    else if (arg === '--no-open') overrides.server.openBrowser = false;
    else if (arg === '--help' || arg === '-h') return { help: true };
  }
  return overrides;
}

function printHelp() {
  console.log(`
Skill Recorder cucumber — grava acoes de UI e gera Gherkin + Playwright.

Uso: qa-skill [opcoes]

  --project <caminho>   Projeto Playwright de destino dos artefatos
  --url <url>           URL inicial da gravacao
  --port <numero>       Porta da interface (padrao 7788)
  --language <en|pt>    Idioma do Gherkin gerado
  --browser <canal>     msedge | chrome | (vazio para Chromium)
  --no-open             Nao abrir o navegador automaticamente
  -h, --help            Esta ajuda
`);
}

async function startServer(app, logger, basePort, allowReuse = true) {
  const port = normalizeServerPort(basePort);
  const server = new UiServer({ app, logger });
  try {
    const url = await server.listen(port);
    return { server, url };
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    if (!allowReuse) {
      throw new Error(`Porta ${port} ocupada. Feche a instancia existente antes de usar opcoes de projeto, URL, idioma ou navegador.`);
    }
    try {
      await resetExistingInstance(port, app.config.toolDir);
    } catch (cause) {
      throw new Error(`Nao foi possivel usar a porta ${port}: ${cause.message}`, { cause });
    }
    return { server: null, url: `http://127.0.0.1:${port}` };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();

  const logger = new ConsoleLogger();
  const config = loadConfig(args);
  const app = new SkillApplication({ config, logger });

  const allowReuse = !args.output.projectRoot && !args.startUrl && !args.language && !args.browserChannel;
  const { server, url } = await startServer(app, logger, config.server.port, allowReuse);

  logger.info(`Interface disponivel em ${url}`);
  if (!server) {
    logger.info('Instancia existente reutilizada com uma nova sessao.');
    if (config.server.openBrowser !== false) {
      await openBrowser(url).catch((error) => logger.warn(`Nao foi possivel abrir o navegador: ${error.message}. Acesse ${url}.`));
    }
    return;
  }
  await app.startNewSession();
  logger.info(`Configuracao: ${config.configPath}`);
  const target = app.outputRootInfo;
  if (target.error) logger.warn(target.error);
  else logger.info(`Projeto Playwright de destino: ${target.path}`);
  if (config.server.openBrowser !== false) {
    await openBrowser(url).catch((error) => logger.warn(`Nao foi possivel abrir o navegador: ${error.message}. Acesse ${url}.`));
  }

  const shutdown = async () => {
    logger.info('Encerrando...');
    if (app.isRecording) await app.stopRecording().catch(() => {});
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[qa-skill] Falha fatal:', error.message);
  process.exit(1);
});
