'use strict';

const fs = require('fs');
const path = require('path');

const { resolveOutputRoot, saveConfig, deepMerge, getToolDir, isToolPath } = require('../infra/ConfigLoader');
const { validatePathContainment } = require('../utils/path-validator');
const { FileArtifactWriter } = require('../infra/FileArtifactWriter');
const { normalizeServerPort } = require('../infra/ServerPort');
const { JsonlActionStore } = require('../infra/JsonlActionStore');
const { PlaywrightRecorder } = require('../recorder/PlaywrightRecorder');
const { GherkinRuleEngine } = require('../mapper/GherkinRuleEngine');
const { FeatureGenerator } = require('../generator/FeatureGenerator');
const { BackgroundPlanner } = require('../generator/BackgroundPlanner');
const { PageObjectGenerator } = require('../generator/PageObjectGenerator');
const { StepDefinitionGenerator } = require('../generator/StepDefinitionGenerator');
const { PlaywrightSpecGenerator } = require('../generator/PlaywrightSpecGenerator');
const { StepRepository } = require('../generator/StepRepository');
const { EnvUrlRegistry } = require('../generator/EnvUrlRegistry');
const { ProjectReadiness } = require('../generator/ProjectReadiness');
const { LegacyLayoutMigrator } = require('../generator/LegacyLayoutMigrator');
const { FeatureLocator, normalizeName } = require('../generator/FeatureLocator');
const { FeatureStepsGenerator } = require('../generator/FeatureStepsGenerator');
const { PHRASES } = require('../mapper/phrases');
const { CopilotReviewService } = require('../review/CopilotReviewService');
const { ReuseAnalyzer } = require('../review/ReuseAnalyzer');
const { toFileSlug } = require('../core/naming');

/**
 * Fachada da aplicacao: orquestra gravacao, conversao e geracao.
 * A UI (web ou CLI) conversa apenas com esta classe.
 */
class SkillApplication {
  /**
   * @param {object} deps
   * @param {object} deps.config
   * @param {import('../core/ports').Logger} deps.logger
   */
  constructor({ config, logger, reviewer }) {
    this.config = config;
    this.logger = logger;
    this.writer = new FileArtifactWriter();
    this.store = new JsonlActionStore({ sessionsDir: this.sessionsDir, logger });
    this.recorder = new PlaywrightRecorder({ store: this.store, logger, config });
    this.engine = new GherkinRuleEngine({ language: config.language });
    this.reviewer = reviewer || new CopilotReviewService({ getConfig: () => this.config, logger });
    this.lastGeneration = null;
    this.envChanges = [];
  }

  // ------------------------------------------------------------------ caminhos
  get outputRoot() {
    return resolveOutputRoot(this.config);
  }

  /** Projeto de destino sem lancar erro (para exibicao na UI/CLI). */
  get outputRootInfo() {
    try {
      return { path: this.outputRoot, error: '' };
    } catch (error) {
      return { path: '', error: error.message };
    }
  }

  get featureDir() {
    return validatePathContainment(this.outputRoot, path.resolve(this.outputRoot, this.config.output.featureDir));
  }

  get stepsDir() {
    return validatePathContainment(this.outputRoot, path.resolve(this.outputRoot, this.config.output.stepsDir));
  }

  /** Raiz dos step definitions especificos de cada feature (<feature>_steps.js). */
  get featureStepsDir() {
    return validatePathContainment(
      this.outputRoot,
      path.resolve(this.outputRoot, this.config.output.featureStepsDir || 'tests/step_definitions')
    );
  }

  get pagesDir() {
    return validatePathContainment(this.outputRoot, path.resolve(this.outputRoot, this.config.output.pagesDir));
  }

  /** Infraestrutura compartilhada (GeneratedPage, SelectorCatalog, UrlCatalog), junto do BasePage do projeto. */
  get supportDir() {
    return validatePathContainment(
      this.outputRoot,
      path.resolve(this.outputRoot, this.config.output.pageSupportDir || this.config.output.pagesDir)
    );
  }

  /** Spec Playwright de apoio, gravado no projeto de destino junto dos demais testes. */
  get specDir() {
    return validatePathContainment(this.outputRoot, path.resolve(this.outputRoot, this.config.output.specDir || 'tests/specs'));
  }

  /** Somente dados de execucao da ferramenta (sessoes gravadas, prompts e logs do Copilot); nunca codigo de cenario. */
  get sessionsDir() {
    const toolDir = getToolDir();
    return validatePathContainment(toolDir, path.resolve(toolDir, this.config.output.sessionsDir || 'reports'));
  }

  /** Caminho de import do BasePage do projeto, quando existir. */
  #basePageImport() {
    const relative = this.config.reuse?.basePagePath;
    if (!relative) return '';
    const absolute = path.resolve(this.outputRoot, `${relative}.js`);
    try {
      const safeAbsolute = validatePathContainment(this.outputRoot, absolute);
      if (!fs.existsSync(safeAbsolute)) return '';
      return PageObjectGenerator.relativeImport(this.supportDir, safeAbsolute);
    } catch (error) {
      this.logger?.warn?.(`Path validation failed for basePagePath: ${error.message}`);
      return '';
    }
  }

  #configImport(fromDir) {
    const manager = path.join(this.outputRoot, 'tests', 'utils', 'config-manager.js');
    const timeouts = path.join(this.outputRoot, 'tests', 'config', 'config.timeouts.properties');
    try {
      const safeManager = validatePathContainment(this.outputRoot, manager);
      const safeTimeouts = validatePathContainment(this.outputRoot, timeouts);
      if (!fs.existsSync(safeManager) || !fs.existsSync(safeTimeouts)) return '';
      return PageObjectGenerator.relativeImport(fromDir, safeManager);
    } catch (error) {
      this.logger?.warn?.(`Path validation failed for config import: ${error.message}`);
      return '';
    }
  }

  #stepRepository(excludeFiles = []) {
    const repository = new StepRepository({
      projectRoot: this.outputRoot,
      scanDirs: this.config.reuse?.scanStepDirs || [],
      excludeFiles,
      logger: this.logger,
    });
    repository.load();
    return repository;
  }

  /** Caminho absoluto do env.js do projeto (fonte unica das URLs). */
  get envFilePath() {
    const relative = this.config.reuse?.envFilePath || 'tests/support/env.js';
    const resolved = path.resolve(this.outputRoot, relative);
    try {
      return validatePathContainment(this.outputRoot, resolved);
    } catch (error) {
      this.logger?.warn?.(`Path validation failed for envFilePath: ${error.message}`);
      return validatePathContainment(this.outputRoot, path.resolve(this.outputRoot, 'tests/support/env.js'));
    }
  }

  /** Registry de URLs carregado sob demanda (mantem o env.js como fonte da verdade). */
  #urlRegistry() {
    const reuse = this.config.reuse || {};
    const registry = new EnvUrlRegistry({
      envFilePath: this.envFilePath,
      logger: this.logger,
      envVariable: reuse.envVariable,
      defaultEnv: reuse.defaultEnv,
      envTokens: reuse.envTokens,
    });
    registry.load();
    return registry;
  }

  /** Mensagem para a UI sobre como a URL fica no env.js (existente, padronizada ou nova). */
  #describeUrl(result) {
    if (!result) return null;
    const env = this.config.reuse?.envVariable || 'QA_SKILL_TARGET_ENV';
    const file = this.#relative(this.envFilePath);
    if (result.status === 'missing') return { ...result, level: 'info', messages: [`${file} nao encontrado: sera criado ao cadastrar a URL inicial.`] };
    if (result.status === 'unsupported') return { status: result.status, level: 'warn', messages: ['Informe uma URL http(s) para cadastrar no env.js.'] };
    const { entry } = result;
    const call = `${entry.accessor}(${result.route ? `'${result.route}'` : ''})`;
    const verb = result.written ? 'cadastrada' : 'sera cadastrada';
    const messages = {
      exists: [`URL ja cadastrada em ${file}: ${call}. Nada sera criado.`],
      origin: [`Mesma origem de ${entry.accessor}() em ${file}: reaproveitada como ${call}; nada sera criado.`],
      template: [`URL ja cadastrada no padrao de ambiente ${entry.constName || entry.accessor} (${call}): nada sera criado; o ambiente vem do ${env}${result.envToken ? ` (informado: ${result.envToken})` : ''}.`],
      variant: [
        `Mesma aplicacao de ${result.group} em outro ambiente (${result.envToken}): ${result.written ? 'adicionada' : 'sera adicionada'} ao mapa ${result.group}.`,
        ...(result.needsGetterUpdate ? [`O getter ${entry.accessor}() ainda nao considera "${result.envToken}": o Copilot ajusta na revisao.`] : []),
      ],
      new: [
        {
          template: `URL nova: ${verb} como ${entry.accessor}() com o padrao ${entry.value} — para trocar de ambiente altere apenas o {env} via ${env} (informado: ${result.envToken}).`,
          map: `URL nova: ${verb} como ${entry.accessor}() no mapa ${entry.constName} (${result.envToken}) — o host muda por ambiente; acrescente as demais chaves.`,
          plain: `URL nova: ${verb} como ${entry.accessor}() (${entry.value}).`,
        }[entry.kind],
      ],
    }[result.status];
    if (result.recordedEnv) messages.push(`Sem ${env} definido, os cenarios abrem em ${result.recordedEnv} (ambiente da URL informada); defina ${env} para executar em outro ambiente.`);
    if (result.schemeStandardized) messages.push(`Protocolo padronizado para ${result.schemeStandardized.to} (igual ao env.js).`);
    if (result.schemeWarning) messages.push(result.schemeWarning);
    return {
      status: result.status,
      level: result.schemeWarning ? 'warn' : result.status === 'exists' ? 'ok' : 'info',
      accessor: entry.accessor,
      route: result.route,
      written: Boolean(result.written),
      envFile: file,
      messages,
    };
  }

  /** Runner dos testes gerados: cucumber | playwright-bdd (em `auto`, detecta pelo projeto de destino). */
  get runner() {
    return ProjectReadiness.detectRunner(this.outputRoot, this.config.runner || 'auto');
  }

  #readiness() {
    const out = this.config.output || {};
    return new ProjectReadiness({
      runner: this.runner,
      projectRoot: this.outputRoot,
      supportDir: path.dirname(this.config.reuse?.envFilePath || 'tests/support/env.js'),
      featureDir: out.featureDir,
      stepsDir: out.featureStepsDir || 'tests/step_definitions',
      logger: this.logger,
    });
  }

  /** Verificacao rapida (somente leitura) do que falta para executar o Playwright/Cucumber no projeto. */
  checkProject() {
    return { runner: this.runner, ...this.#readiness().check() };
  }

  /** URLs do env.js do projeto para o campo "1. Gravar" (a ferramenta nao guarda URLs). */
  startUrls() {
    try {
      const registry = this.#urlRegistry();
      if (!registry.exists) return { current: '', urls: [], envFile: this.#relative(this.envFilePath) };
      return { ...registry.startUrls(), envFile: this.#relative(this.envFilePath) };
    } catch (error) {
      this.logger?.warn(`URLs do env.js nao carregadas: ${error.message}`);
      return { current: '', urls: [], envFile: '' };
    }
  }

  /** Consulta (sem alterar) como a URL inicial ficara no env.js. */
  lookupUrl({ url } = {}) {
    if (!String(url || '').trim()) return { status: 'empty', messages: [] };
    const registry = this.#urlRegistry();
    if (!registry.exists) return this.#describeUrl({ status: 'missing' });
    const analysis = registry.analyze(String(url).trim());
    return this.#describeUrl({ ...analysis, recordedEnv: analysis.entry?.managed ? registry.recordedEnvOf(analysis) : '' });
  }

  /** Cadastra a URL inicial no env.js (somente se ainda nao existir) antes de abrir o navegador. */
  registerStartUrl(url) {
    if (!String(url || '').trim() || this.config.reuse?.registerStartUrl === false) return null;
    try {
      const registry = this.#urlRegistry();
      const result = registry.register(String(url).trim());
      if (result.status === 'unsupported') {
        throw new Error('Informe uma URL inicial http(s) valida para cadastrar no env.js.');
      }
      if (['new', 'variant'].includes(result.status) && !result.written) {
        throw new Error('A URL inicial nao foi cadastrada no env.js. Revise a estrutura do arquivo antes de gravar.');
      }
      this.envChanges.push(...registry.changes);
      return this.#describeUrl(result);
    } catch (error) {
      this.logger?.warn(`URL inicial nao cadastrada no env.js: ${error.message}`);
      throw new Error(`Nao foi possivel atualizar o env.js: ${error.message}`, { cause: error });
    }
  }

  #featureLocator() {
    const featureDirs = [...(this.config.reuse?.scanFeatureDirs || []), this.config.output.featureDir].filter(Boolean);
    return new FeatureLocator({
      projectRoot: this.outputRoot,
      featureDirs: [...new Set(featureDirs)],
      stepDirs: this.config.reuse?.scanStepDirs || [],
      logger: this.logger,
    });
  }

  #relative(file) {
    return file ? path.relative(this.outputRoot, file).replace(/\\/g, '/') : '';
  }

  /**
   * Decide onde o cenario sera gravado: na feature existente com o mesmo nome (cabecalho ou arquivo)
   * ou em uma feature nova. Page e steps da feature usam o mesmo nome-base do arquivo .feature.
   */
  #planFeature(meta = {}) {
    const scenarioName = String(meta.scenarioName || '').trim() || 'Cenario gravado';
    const featureName = String(meta.featureName || '').trim() || scenarioName;
    const locator = this.#featureLocator();
    const found = locator.find(featureName);
    const requestedLanguage = meta.language || this.config.language;

    let plan;
    if (found) {
      if (!PHRASES[found.language]) {
        throw new Error(`A feature ${this.#relative(found.file)} usa o idioma "${found.language}", nao suportado pela ferramenta (en, pt).`);
      }
      plan = {
        exists: true,
        file: found.file,
        name: found.name || featureName,
        language: found.language,
        baseName: found.baseName,
        content: found.content,
        duplicateScenario: FeatureLocator.scenarioNames(found.content).includes(normalizeName(scenarioName)),
      };
    } else {
      const file = meta.fileName
        ? path.join(this.featureDir, `${toFileSlug(meta.fileName)}.feature`)
        : locator.newFeatureFile(this.featureDir, featureName);
      plan = { exists: false, file, name: featureName, language: requestedLanguage, baseName: FeatureLocator.baseName(file), content: null, duplicateScenario: false };
    }

    const pageClass = new PageObjectGenerator().className(plan.baseName);
    return {
      ...plan,
      scenarioName,
      locator,
      languageChanged: plan.language !== requestedLanguage,
      pageFile: path.join(this.pagesDir, `${pageClass}.js`),
      steps: locator.stepsFileFor(plan.baseName, this.featureStepsDir),
    };
  }

  /** Resumo do destino (exibido na UI enquanto o QA digita o nome da feature). */
  #describePlan(plan) {
    return {
      exists: plan.exists,
      featureName: plan.name,
      featureFile: this.#relative(plan.file),
      language: plan.language,
      languageChanged: plan.languageChanged,
      scenarios: plan.exists ? FeatureLocator.scenarioNames(plan.content).length : 0,
      duplicateScenario: plan.duplicateScenario,
      pageFile: this.#relative(plan.pageFile),
      pageExists: fs.existsSync(plan.pageFile),
      stepsFile: this.#relative(plan.steps.file),
      stepsExists: plan.steps.exists,
    };
  }

  /** Consulta se a feature informada ja existe no projeto de destino. */
  lookupFeature(meta = {}) {
    if (!String(meta.featureName || '').trim()) return { exists: false, empty: true };
    return this.#describePlan(this.#planFeature(meta));
  }

  /** Features do projeto de destino (autocompletar do campo Feature). */
  listFeatures() {
    return this.#featureLocator()
      .list()
      .filter((feature) => feature.name)
      .map((feature) => ({ name: feature.name, file: this.#relative(feature.file) }));
  }

  #renderFeature(plan, flow, meta) {
    const generator = new FeatureGenerator();
    const params = { steps: flow.steps, background: flow.background, scenarioName: plan.scenarioName, tags: this.#parseTags(meta.tags), language: plan.language };
    if (plan.exists) return generator.appendScenario(generator.addBackground(plan.content, flow.background, plan.language), params);
    return generator.generate({ ...params, featureName: plan.name, description: meta.description || '' });
  }

  // ----------------------------------------------------------------- gravacao
  async startRecording({ url, browserChannel, headless } = {}) {
    if (this.recorder.isRunning) return this.recorder.start({ url, browserChannel, headless });
    const targetUrl = String(url || this.config.startUrl || this.startUrls().current || '').trim();
    if (!targetUrl) throw new Error(`Informe a URL inicial (campo "1. Gravar"): ela sera cadastrada em ${this.#relative(this.envFilePath)}.`);
    this.envChanges = [];
    const envUrl = this.registerStartUrl(targetUrl);
    await this.store.startNewSession();
    return { ...(await this.recorder.start({ url: targetUrl, browserChannel, headless })), envUrl };
  }

  async stopRecording() {
    return this.recorder.stop();
  }

  get isRecording() {
    return this.recorder.isRunning;
  }

  async listActions() {
    return this.store.list();
  }

  async removeAction(actionId) {
    return this.store.remove(actionId);
  }

  async updateActionValue(actionId, value) {
    return this.store.updateValue(actionId, value);
  }

  async clearActions() {
    const review = await this.reviewer.reset({ projectRoot: this.outputRoot, sessionsDir: this.sessionsDir });
    await this.recorder.clearActions();
    this.lastGeneration = null;
    this.envChanges = [];
    return review;
  }

  async startNewSession() {
    if (this.isRecording) await this.stopRecording();
    const target = this.outputRootInfo;
    if (target.error && (this.reviewer.isRunning || this.reviewer.hasPendingValidation)) {
      throw new Error(`Nao foi possivel limpar a revisao: ${target.error}`);
    }
    if (!target.error) await this.reviewer.reset({ projectRoot: target.path, sessionsDir: this.sessionsDir });
    await this.recorder.clearActions();
    await this.store.startNewSession();
    this.lastGeneration = null;
    this.envChanges = [];
  }

  async reorderActions(orderedIds) {
    return this.store.reorder(orderedIds);
  }

  // ---------------------------------------------------------------- conversao
  /**
   * @param {object} meta
   * @returns {Promise<{feature: string, steps: any[], analysis: object}>}
   */
  async preview(meta = {}) {
    const plan = this.#planFeature(meta);
    const language = plan.language;
    const recorded = await this.store.list();
    const { actions } = new ReuseAnalyzer({ pagesDir: this.pagesDir }).resolveActions(recorded, plan.baseName);
    const urlRegistry = this.#urlRegistry();
    const flow = new BackgroundPlanner().plan({
      actions, engine: this.engine, language, urlResolver: urlRegistry,
      content: plan.content, features: plan.locator.list(),
    });
    const steps = [...flow.backgroundSteps, ...flow.steps];

    const generator = new StepDefinitionGenerator({
      stepRepository: this.#stepRepository(),
      catalogImport: './placeholder',
      generatedPageImport: './placeholder',
      urlCatalogImport: urlRegistry.exists ? './placeholder' : '',
      runner: this.runner,
    });

    const feature = this.#renderFeature(plan, flow, meta);
    const catalogPath = path.join(this.supportDir, 'UrlCatalog.js');
    const catalog = urlRegistry.exists || urlRegistry.entries().length
      ? new PageObjectGenerator().generateUrlCatalog(
        urlRegistry.entries(), urlRegistry.importPathFrom(this.supportDir),
        await this.writer.read(catalogPath) || ''
      )
      : null;
    PageObjectGenerator.validateNavigationPages(feature, catalog?.content);

    return {
      feature,
      target: this.#describePlan(plan),
      steps,
      analysis: generator.analyze(steps),
      actionCount: actions.length,
      newUrls: urlRegistry.entries().filter((entry) => entry.isNew),
    };
  }

  // ----------------------------------------------------------------- geracao
  /**
   * Gera e grava todos os artefatos.
   * @param {object} meta
   * @returns {Promise<{files: string[], reused: any[], pending: any[]}>}
   */
  async generate(meta = {}) {
    this.#resumeReview();
    if (this.reviewer.hasPendingValidation) {
      throw new Error('Valide a revisao pendente do Copilot antes de gerar novos artefatos.');
    }
    if (this.reviewer.isRunning) {
      throw new Error('O Copilot ainda esta revisando a geracao anterior. Aguarde a conclusao para gerar novamente.');
    }
    const recorded = await this.store.list();
    if (!recorded.length) throw new Error('Nenhuma acao gravada para gerar artefatos.');
    const plan = this.#planFeature(meta);
    if (plan.duplicateScenario) {
      throw new Error(`O cenario "${plan.scenarioName}" ja existe em ${this.#relative(plan.file)}. Informe outro nome de cenario.`);
    }
    PlaywrightSpecGenerator.fileName(plan.baseName, plan.scenarioName);
    const language = plan.language;
    const selectorReuse = new ReuseAnalyzer({ pagesDir: this.pagesDir }).resolveActions(recorded, plan.baseName);
    let { actions } = selectorReuse;

    const urlRegistry = this.#urlRegistry();
    const flow = new BackgroundPlanner().plan({
      actions, engine: this.engine, language, urlResolver: urlRegistry, registerUrls: true,
      content: plan.content, features: plan.locator.list(),
    });
    actions = flow.actions;
    const steps = [...flow.backgroundSteps, ...flow.steps];
    const { scenarioName } = plan;
    const slug = toFileSlug(plan.baseName);
    const featureContent = this.#renderFeature(plan, flow, meta);
    const files = [];

    // 1) Page Objects: infraestrutura no supportDir, seletores do fluxo junto dos Pages existentes
    const pageGenerator = new PageObjectGenerator({
      basePageImport: this.#basePageImport(),
      configImport: this.#configImport(this.supportDir),
    });
    const urlCatalogPath = path.join(this.supportDir, 'UrlCatalog.js');
    const urlCatalog = urlRegistry.exists
      ? pageGenerator.generateUrlCatalog(
        urlRegistry.entries(),
        urlRegistry.importPathFrom(this.supportDir),
        await this.writer.read(urlCatalogPath) || ''
      )
      : null;
    PageObjectGenerator.validateNavigationPages(featureContent, urlCatalog?.content);

    // Valida os aliases antes de migrar ou gravar os artefatos do cenario.
    const migration = new LegacyLayoutMigrator({
      projectRoot: this.outputRoot,
      pagesDir: this.pagesDir,
      supportDir: this.supportDir,
      stepsDir: this.stepsDir,
      logger: this.logger,
    }).migrate();
    const basePage = pageGenerator.generateBasePage();
    const catalog = pageGenerator.generateSelectorCatalog({
      pagesDirImport: PageObjectGenerator.relativeImport(this.supportDir, this.pagesDir),
    });
    const basePagePath = path.join(this.supportDir, basePage.fileName);
    const catalogPath = path.join(this.supportDir, catalog.fileName);
    const pageTarget = this.#resolvePageTarget(pageGenerator, {
      name: plan.baseName,
      actions: selectorReuse.added,
      generatedPageImport: PageObjectGenerator.relativeImport(this.pagesDir, basePagePath),
    });

    let specFile = '';
    let specContent = '';
    if (meta.generateSpec === true) {
      specFile = new FeatureLocator({ projectRoot: this.outputRoot }).specFileFor(
        plan.baseName, this.specDir, PlaywrightSpecGenerator.fileName(plan.baseName, scenarioName)
      );
      const specDir = path.dirname(specFile);
      const spec = new PlaywrightSpecGenerator({
        urlResolver: urlRegistry,
        envImport: urlRegistry.exists ? urlRegistry.importPathFrom(specDir) : '',
        configImport: this.#configImport(specDir),
        catalogImport: PageObjectGenerator.relativeImport(specDir, catalogPath),
        generatedPageImport: PageObjectGenerator.relativeImport(specDir, basePagePath),
        registerUrls: true,
        normalizer: this.engine.normalizer,
      }).generate({ scenarioName, featureName: plan.baseName, actions, requiresBackground: flow.requiresBackground });
      const existingSpec = await this.writer.read(specFile);
      specContent = existingSpec === null ? spec.content
        : PlaywrightSpecGenerator.merge(existingSpec, spec.content, scenarioName);
    }

    files.push(await this.#writeOnce(basePagePath, basePage.content));
    files.push(await this.#write(catalogPath, catalog.content));
    files.push(await this.#write(pageTarget.file, pageTarget.content));

    // 1b) Catalogo de URLs: nomes amigaveis na feature, URLs apenas no env.js
    let urlCatalogImport = '';
    if (urlCatalog) {
      files.push(await this.#write(urlCatalogPath, urlCatalog.content));
      urlCatalogImport = PageObjectGenerator.relativeImport(this.stepsDir, urlCatalogPath);
    }

    // 2) Step definitions genericos (somente o que o projeto ainda nao cobre)
    const stepGeneratorFor = (repository) =>
      new StepDefinitionGenerator({
        stepRepository: repository,
        catalogImport: PageObjectGenerator.relativeImport(this.stepsDir, catalogPath),
        generatedPageImport: PageObjectGenerator.relativeImport(this.stepsDir, basePagePath),
        urlCatalogImport,
        runner: this.runner,
      });
    const stepsFile = path.join(this.stepsDir, `ui-generic.${language}.steps.js`);
    const stepResult = stepGeneratorFor(this.#stepRepository()).generate(
      steps,
      language,
      await this.writer.read(stepsFile)
    );
    if (stepResult.content) {
      files.push(await this.#write(stepsFile, stepResult.content));
    }

    // 2b) Steps especificos da feature (mesmo nome-base): apenas o que nao e generico
    const featureStepsGenerator = new FeatureStepsGenerator();
    const featureStepsFile = plan.steps.file;
    const featureSteps = featureStepsGenerator.render({
      existingContent: plan.steps.exists ? fs.readFileSync(featureStepsFile, 'utf8') : null,
      definitions: featureStepsGenerator.pendingDefinitions(steps, stepResult.reused),
      pageClass: path.basename(pageTarget.featurePageFile, '.js'),
      pageImport: PageObjectGenerator.relativeImport(path.dirname(featureStepsFile), pageTarget.featurePageFile),
      runner: this.runner,
    });
    if (!plan.steps.exists || featureSteps.added.length) {
      files.push(await this.#write(featureStepsFile, featureSteps.content));
    }

    // 3) Feature: cenario adicionado a feature existente ou feature nova
    const featureFile = plan.file;
    files.push(await this.#write(featureFile, featureContent));

    // 4) Spec Playwright puro (apoio/debug)
    if (specFile) files.push(await this.#write(specFile, specContent));

    const reused = stepResult.reused.filter((item) => !item.pending);
    const pending = stepResult.reused.filter((item) => item.pending);
    const newUrls = urlRegistry.entries().filter((entry) => entry.isNew);
    this.envChanges.push(...urlRegistry.changes);
    const envChanges = [...this.envChanges];
    this.logger?.info(`Artefatos gerados: ${files.length}. Steps reaproveitados: ${reused.length}.`);

    this.lastGeneration = {
      slug,
      artifacts: {
        pageFile: pageTarget.file,
        featurePageFile: pageTarget.featurePageFile,
        keepPage: !pageTarget.fallback,
        featureFile,
        featureExisted: plan.exists,
        featurePrefix: plan.exists ? new FeatureGenerator().addBackground(plan.content, flow.background, language) : '',
        featureName: plan.name,
        scenarioName,
        reviewLabels: [...new Set(actions.filter((action) => action.selector).map((action) => action.friendlyName))],
        specFile,
        featureStepsFile,
        stepsFile: stepResult.content || fs.existsSync(stepsFile) ? stepsFile : '',
        pagesDir: this.pagesDir,
        supportDir: this.supportDir,
        stepsDir: this.stepsDir,
        featureDir: this.featureDir,
        envFile: urlRegistry.exists ? this.envFilePath : '',
        envVariable: this.config.reuse?.envVariable || 'QA_SKILL_TARGET_ENV',
        envChanges,
        runner: this.runner,
      },
    };

    // 4.1) Pre-requisitos para executar: cria o que faltar (package.json, Cucumber, Playwright, hooks)
    let setup = null;
    try {
      setup = this.#readiness().ensure();
    } catch (error) {
      this.logger?.warn(`Verificacao do projeto falhou: ${error.message}`);
      setup = { created: [], modified: [], warnings: [`Verificacao do projeto falhou: ${error.message}`], checks: [], installCommand: '' };
    }

    // 5) Revisao/reaproveitamento com GitHub Copilot (segundo plano; nao bloqueia a geracao)
    let review = null;
    const reviewEnabled = meta.copilotReview ?? this.config.copilotReview?.enabled ?? true;
    if (reviewEnabled) {
      try {
        review = this.startReview({ mode: meta.copilotMode, ai: meta.copilotAi });
      } catch (error) {
        this.logger?.warn(`Revisao do Copilot nao iniciada: ${error.message}`);
        review = { status: 'failed', message: error.message };
      }
    }

    return {
      files,
      reused,
      pending,
      newUrls,
      envChanges,
      feature: featureContent,
      featureFile,
      featureExisted: plan.exists,
      featureStepsFile,
      target: this.#describePlan(plan),
      outputRoot: this.outputRoot,
      review,
      setup,
      runner: this.runner,
      migration,
      pageFile: pageTarget.file,
      specFile,
      selectorReuse: selectorReuse.reused,
      pageMerge: { created: Boolean(pageTarget.created), added: pageTarget.added || [], kept: pageTarget.kept || [] },
    };
  }

  /**
   * Define onde gravar o Page da feature (mesmo nome-base) sem nunca sobrescrever codigo existente:
   *  - arquivo livre -> cria;
   *  - Page gerado intacto -> incorpora os seletores (regravacao do fluxo);
   *  - Page manual/editado -> adiciona apenas os labels novos ao `static selectors` da classe;
   *  - estrutura que nao permite edicao segura -> bloqueia sem criar Page alternativo.
   */
  #resolvePageTarget(pageGenerator, { name, actions, generatedPageImport }) {
    const page = pageGenerator.generatePageClass({ name, actions, baseUrl: '', generatedPageImport });
    if (!/^(?:[A-Za-z0-9]+)?Page\.js$/.test(page.fileName) || page.fileName !== `${page.className}.js`) {
      throw new Error('Nome do Page gerado invalido.');
    }
    const featurePageFile = validatePathContainment(this.pagesDir, page.fileName);
    const file = featurePageFile;
    const base = { file, className: page.className, featurePageFile, fallback: false };
    let existing = null;
    try {
      existing = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (existing === null) return { ...base, content: page.content, created: true };
    if (!actions.length) return { ...base, content: existing, merged: true, added: [], kept: [] };
    const merged = pageGenerator.mergeIntoGenerated(existing, actions, generatedPageImport);
    if (merged) return { ...base, content: merged, merged: true };
    const intoClass = pageGenerator.mergeIntoClass(existing, actions);
    if (intoClass) {
      this.logger?.info(`${page.fileName} ja existe: ${intoClass.added.length} seletor(es) novo(s) adicionado(s) ao static selectors.`);
      return { ...base, content: intoClass.content, merged: true, added: intoClass.added, kept: intoClass.kept };
    }
    throw new Error(`O Page existente ${file} nao permite integrar seletores com seguranca. Ajuste o static selectors nesse arquivo antes de gerar novamente; nenhum FlowPage sera criado.`);
  }

  // ------------------------------------------------------ revisao Copilot
  /** Inicia (ou reinicia) a revisao com Copilot sobre a ultima geracao. */
  startReview({ mode, ai } = {}) {
    this.#resumeReview();
    if (!this.lastGeneration) throw new Error('Gere os artefatos antes de solicitar a revisao do Copilot.');
    return this.reviewer.start({
      projectRoot: this.outputRoot,
      sessionsDir: this.sessionsDir,
      slug: this.lastGeneration.slug,
      artifacts: this.lastGeneration.artifacts,
      mode: mode || undefined,
      ai: ai || undefined,
    });
  }

  reviewStatus() {
    this.#resumeReview();
    return this.reviewer.status();
  }

  validateReview() {
    this.#resumeReview();
    return this.reviewer.validatePending();
  }

  #resumeReview() {
    this.reviewer.resumePending?.({ projectRoot: this.outputRoot, sessionsDir: this.sessionsDir });
  }

  /** Todo codigo de cenario vai para o Projeto Playwright de destino; nunca para a pasta da ferramenta. */
  async #write(absolutePath, content) {
    const root = this.outputRoot;
    let safePath;
    try {
      safePath = validatePathContainment(root, absolutePath);
    } catch (error) {
      throw new Error(`Gravacao bloqueada: ${absolutePath} esta fora do Projeto Playwright de destino (${root}): ${error.message}`);
    }
    const relative = path.relative(root, safePath);
    if (!relative || isToolPath(safePath)) {
      throw new Error(`Gravacao bloqueada: ${absolutePath} esta fora do Projeto Playwright de destino (${root}).`);
    }
    const stepDirs = [...(this.config.reuse?.scanStepDirs || []), this.config.output.stepsDir,
      this.config.output.featureStepsDir || 'tests/step_definitions'];
    const isStepFile = absolutePath.endsWith('.js') && stepDirs.filter(Boolean).some((dir) => {
      let safeDir;
      try {
        safeDir = validatePathContainment(root, dir);
      } catch {
        return false;
      }
      const stepRelative = path.relative(safeDir, safePath);
      return !stepRelative.startsWith('..') && !path.isAbsolute(stepRelative);
    });
    if (isStepFile) {
      const errors = StepRepository.preservationErrors(await this.writer.read(safePath), content, relative);
      if (errors.length) throw new Error(errors.join('\n'));
    }
    return this.writer.write(safePath, content);
  }

  /** Escreve apenas se o arquivo ainda nao existir (preserva ajustes manuais do QA). */
  async #writeOnce(absolutePath, content) {
    const safePath = validatePathContainment(this.outputRoot, absolutePath);
    if (await this.writer.exists(safePath)) return safePath;
    return this.#write(safePath, content);
  }

  #parseTags(tags) {
    if (Array.isArray(tags)) return tags;
    return String(tags || '')
      .split(/[\s,]+/)
      .filter(Boolean);
  }

  // --------------------------------------------------------------- ajustes
  /** Atualiza a configuracao em memoria e no arquivo ao lado do executavel. */
  updateConfig(patch) {
    const config = deepMerge(this.config, patch);
    config.server = { ...config.server, port: normalizeServerPort(config.server?.port) };
    this.config = config;
    this.engine = new GherkinRuleEngine({ language: this.config.language });
    this.recorder.config = this.config;
    this.store.sessionsDir = this.sessionsDir;
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'startUrl')) delete this.config.startUrl;
    saveConfig(this.config);
    return this.config;
  }
}

module.exports = { SkillApplication };
