'use strict';

// Smoke test temporario: grava acoes reais em uma pagina local e gera os artefatos.
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('node:assert/strict');

const { loadConfig } = require('../src/infra/ConfigLoader');
const { ConsoleLogger } = require('../src/infra/ConsoleLogger');
const { SkillApplication } = require('../src/app/SkillApplication');

const PAGE_HTML = `<!doctype html><html><body>
<h1>Pedidos</h1>
<form id="f">
  <input id="user" name="loginfmt" type="email" placeholder="someone@example.com" />
  <input id="pass" name="passwd" type="password" aria-label="Insira a senha para qa-user@example.test" />
  <input type="submit" id="idSIButton9" value="Entrar" />
</form>
<div id="app" style="display:none">
  <input data-testid="codigo" placeholder="Codigo do pedido" />
  <textarea data-testid="obs" placeholder="Observacao"></textarea>
  <select data-testid="pais"><option value="BR">Brasil</option><option value="AR">Argentina</option></select>
  <input type="checkbox" id="urgente" /><label for="urgente">Urgente</label>
  <iframe id="demo" srcdoc="<button id='salvar'>Salvar</button>"></iframe>
  <p id="msg">Pedido criado com sucesso</p>
</div>
<script>
  document.getElementById('f').addEventListener('submit', function (event) {
    event.preventDefault();
    document.getElementById('app').style.display = 'block';
  });
</script>
</body></html>`;

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-skill-'));
  const pageFile = path.join(tmpDir, 'index.html');
  fs.writeFileSync(pageFile, PAGE_HTML, 'utf8');

  const outputRoot = path.join(tmpDir, 'projeto');
  const envFile = path.join(outputRoot, 'tests', 'support', 'env.js');
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(
    envFile,
    [
      "'use strict';",
      '',
      'const DEMO = {',
      "  dev: 'https://demo-dev.test',",
      '};',
      '',
      'function getDemoUrl() {',
      '  return DEMO.dev;',
      '}',
      '',
      'module.exports = {',
      '  getDemoUrl,',
      '};',
      '',
    ].join('\n'),
    'utf8'
  );

  const logger = new ConsoleLogger('smoke');
  const config = loadConfig({
    headless: true,
    output: { projectRoot: outputRoot },
    server: { openBrowser: false },
    copilotReview: { enabled: false },
  });

  const app = new SkillApplication({ config, logger });
  await app.startRecording({ url: `file://${pageFile.replace(/\\/g, '/')}` });

  const page = app.recorder.page;
  await page.fill('#user', 'qa-user@example.test');
  await page.fill('#pass', 'Primeiro "Acesso" 2014@@');
  await page.click('#idSIButton9');
  await page.fill('[data-testid="codigo"]', 'PED-123');
  await page.fill('[data-testid="obs"]', 'Entrega | urgente\ncom "aspas"');
  await page.selectOption('[data-testid="pais"]', 'AR');
  await page.check('#urgente');
  await page.frameLocator('#demo').locator('#salvar').click();
  await page.waitForTimeout(500);

  const actions = await app.stopRecording();
  logger.info(`acoes capturadas: ${actions.length}`);
  for (const action of actions) {
    logger.info(` - ${action.timestamp} | ${action.type} | ${action.friendlyName} | ${action.selector} | frames=${JSON.stringify(action.frameChain)}`);
  }

  const preview = await app.preview({ featureName: 'Pedidos', scenarioName: 'Criar pedido' });
  console.log('\n===== FEATURE =====\n' + preview.feature);

  const result = await app.generate({ featureName: 'Pedidos', scenarioName: 'Criar pedido', tags: '@Smoke' });
  console.log('===== ARQUIVOS =====');
  result.files.forEach((file) => console.log(' + ' + path.relative(outputRoot, file)));
  console.log('===== REAPROVEITADOS ===== ' + result.reused.length);
  console.log('===== PENDENTES ===== ' + JSON.stringify(result.pending.map((p) => p.text)));
  console.log('===== URLS NOVAS NO ENV ===== ' + JSON.stringify(result.newUrls.map((u) => u.accessor)));

  console.log('\n===== ENV.JS =====\n' + fs.readFileSync(envFile, 'utf8'));
  console.log('===== URL CATALOG =====\n' + fs.readFileSync(path.join(outputRoot, config.output.pageSupportDir, 'UrlCatalog.js'), 'utf8'));

  console.log('\n===== PAGE OBJECT =====\n' + fs.readFileSync(result.pageFile, 'utf8'));

  const stepsDir = path.join(outputRoot, config.output.stepsDir);
  const stepFile = fs.readdirSync(stepsDir)[0];
  console.log('===== STEPS (inicio) =====\n' + fs.readFileSync(path.join(stepsDir, stepFile), 'utf8').split('\n').slice(0, 20).join('\n'));

  console.log('\nTMP: ' + tmpDir);

  const { StepRepository } = require('../src/generator/StepRepository');
  const repository = new StepRepository({ projectRoot: outputRoot, scanDirs: ['tests/step_definitions'] });
  const steps = app.engine.toSteps(actions);
  for (const step of steps) assert.ok(repository.findMatch(step.text), `Step nao gerado: ${step.text}`);
  console.log(`\nSteps gerados validados: ${steps.length}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

main().catch((error) => {
  console.error('SMOKE FALHOU:', error);
  process.exit(1);
});
