'use strict';

/** Camada de acesso a API — isola o DOM das chamadas HTTP. */
const api = {
  async call(path, body) {
    const token = document.querySelector('meta[name="qa-skill-token"]')?.content;
    if (!token) throw new Error('Sessao indisponivel. Recarregue a interface.');
    const response = await fetch(path, {
      cache: 'no-store',
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QA-Skill-Token': token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Falha na requisicao.');
    return payload;
  },
  state: () => api.call('/api/state'),
  start: (body) => api.call('/api/recording/start', body),
  stop: () => api.call('/api/recording/stop', {}),
  clear: () => api.call('/api/actions/clear', {}),
  remove: (id) => api.call('/api/actions/remove', { id }),
  updateActionValue: (id, value) => api.call('/api/actions/update', { id, value }),
  preview: (meta) => api.call('/api/preview', meta),
  generate: (meta) => api.call('/api/generate', meta),
  projectCheck: () => api.call('/api/project/check'),
  review: (body) => api.call('/api/review', body),
  reviewStatus: () => api.call('/api/review'),
  validateReview: () => api.call('/api/review/validate', {}),
  saveConfig: (patch) => api.call('/api/config', patch),
  feature: (query) => api.call(`/api/feature?${new URLSearchParams(query)}`),
  features: () => api.call('/api/features'),
  url: (url) => api.call(`/api/url?${new URLSearchParams({ url })}`),
  startUrls: () => api.call('/api/start-urls'),
};

const el = (id) => document.getElementById(id);

const ui = {
  statusDot: el('statusDot'),
  statusText: el('statusText'),
  startUrl: el('startUrl'),
  browserChannel: el('browserChannel'),
  language: el('language'),
  projectRoot: el('projectRoot'),
  btnBrowseRoot: el('btnBrowseRoot'),
  btnProjectCheck: el('btnProjectCheck'),
  projectCheck: el('projectCheck'),
  featureName: el('featureName'),
  featureHint: el('featureHint'),
  urlHint: el('urlHint'),
  startUrlList: el('startUrlList'),
  featureList: el('featureList'),
  scenarioName: el('scenarioName'),
  tags: el('tags'),
  preview: el('preview'),
  report: el('report'),
  outputRoot: el('outputRoot'),
  toast: el('toast'),
  actionCount: el('actionCount'),
  tbody: document.querySelector('#actionsTable tbody'),
  btnStart: el('btnStart'),
  btnStop: el('btnStop'),
  btnClear: el('btnClear'),
  btnPreview: el('btnPreview'),
  btnGenerate: el('btnGenerate'),
  copilotEnabled: el('copilotEnabled'),
  copilotMode: el('copilotMode'),
  copilotAi: el('copilotAi'),
  runner: el('runner'),
  btnReview: el('btnReview'),
  btnValidateReview: el('btnValidateReview'),
  reviewStatus: el('reviewStatus'),
  reviewDetails: el('reviewDetails'),
  reviewReport: el('reviewReport'),
  loadingOverlay: el('loadingOverlay'),
  loadingTitle: el('loadingTitle'),
  loadingElapsed: el('loadingElapsed'),
};

const REVIEW_LABELS = {
  idle: '-',
  running: 'em andamento...',
  done: 'concluida',
  dispatched: 'enviada ao VS Code',
  validation_failed: 'validacao pendente (corrija os problemas)',
  reverted: 'desfeita (validacao falhou)',
  failed: 'falhou',
  unavailable: 'Copilot indisponivel',
};

let reviewTimer = null;
let reviewEpoch = 0;
let featureTimer = null;
let featureLookupId = 0;
let urlTimer = null;
let urlLookupId = 0;
let lastState = null;
let reviewRunning = false;
let reviewPending = false;
let overlayTimer = null;
const busyButtons = new Set();
const buttonContents = new WeakMap();

function setButtonLoading(button, loading, label = '') {
  if (loading) {
    if (!buttonContents.has(button)) buttonContents.set(button, [...button.childNodes]);
    button.classList.add('loading');
    button.setAttribute('aria-busy', 'true');
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const content = [spinner];
    if (label) {
      const text = document.createElement('span');
      text.textContent = label;
      content.push(text);
    }
    button.replaceChildren(...content);
    return;
  }
  if (!buttonContents.has(button)) return;
  button.replaceChildren(...buttonContents.get(button));
  buttonContents.delete(button);
  button.classList.remove('loading');
  button.removeAttribute('aria-busy');
}

function showOverlay(title) {
  const startedAt = Date.now();
  ui.loadingTitle.textContent = title;
  ui.loadingElapsed.textContent = '';
  ui.loadingOverlay.hidden = false;
  clearInterval(overlayTimer);
  overlayTimer = setInterval(() => {
    ui.loadingElapsed.textContent = `(${Math.floor((Date.now() - startedAt) / 1000)}s)`;
  }, 1000);
}

function hideOverlay() {
  clearInterval(overlayTimer);
  ui.loadingOverlay.hidden = true;
}

function syncButtons() {
  const recording = Boolean(lastState?.recording);
  const starting = busyButtons.has(ui.btnStart);
  const clearing = busyButtons.has(ui.btnClear);
  ui.btnStart.disabled = recording || starting || clearing;
  ui.btnStop.disabled = !recording || starting || clearing || busyButtons.has(ui.btnStop);
  for (const button of [ui.btnClear, ui.btnPreview, ui.btnGenerate]) button.disabled = busyButtons.has(button);
  ui.btnClear.disabled ||= [ui.btnStart, ui.btnStop, ui.btnPreview, ui.btnGenerate, ui.btnReview, ui.btnValidateReview].some((button) => busyButtons.has(button));
  ui.btnPreview.disabled ||= clearing;
  ui.btnGenerate.disabled ||= clearing;
  ui.btnGenerate.disabled ||= reviewRunning || reviewPending;
  ui.btnReview.disabled = reviewRunning || reviewPending || busyButtons.has(ui.btnReview) || clearing;
  ui.btnValidateReview.hidden = !reviewPending;
  ui.btnValidateReview.disabled = reviewRunning || busyButtons.has(ui.btnValidateReview) || clearing;
  if (!busyButtons.has(ui.btnReview)) setButtonLoading(ui.btnReview, reviewRunning, 'Revisando com Copilot...');
}

async function withLoading(button, label, task, overlayTitle) {
  if (busyButtons.has(button)) return undefined;
  busyButtons.add(button);
  setButtonLoading(button, true, label);
  syncButtons();
  if (overlayTitle) showOverlay(overlayTitle);
  try {
    return await task();
  } catch (error) {
    toast(error.message, true);
    return undefined;
  } finally {
    busyButtons.delete(button);
    setButtonLoading(button, false);
    if (overlayTitle) hideOverlay();
    syncButtons();
  }
}

let toastTimer = null;

function toast(message, isError = false) {
  ui.toast.textContent = message;
  ui.toast.className = `toast${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    ui.toast.textContent = '';
  }, 5000);
}

function meta() {
  return {
    featureName: ui.featureName.value.trim(),
    scenarioName: ui.scenarioName.value.trim(),
    tags: ui.tags.value.trim(),
    language: ui.language.value,
    copilotReview: ui.copilotEnabled.checked,
    copilotMode: ui.copilotMode.value,
    copilotAi: ui.copilotAi.value,
  };
}

function renderReview(job) {
  const status = job?.status || 'idle';
  ui.reviewStatus.textContent = REVIEW_LABELS[status] || status;
  ui.reviewStatus.className = `review-status ${status}`;
  reviewRunning = status === 'running';
  reviewPending = status === 'dispatched' || status === 'validation_failed';
  syncButtons();

  const summary = job?.summary;
  const lines = [];
  if (job?.message) lines.push(`<div>${escapeHtml(job.message)}</div>`);
  if (job?.channel) lines.push(`<div>Canal: ${escapeHtml(job.channel)}</div>`);
  if (summary) {
    lines.push(
      `<div class="reused">Seletores: ${summary.total} | reaproveitaveis: ${summary.reusable} | duplicados: ${summary.duplicate} | conflitos: ${summary.conflict} | frageis: ${summary.fragile}</div>`
    );
  }
  for (const file of job?.changedFiles || []) lines.push(`<div class="file">~ ${escapeHtml(file)}</div>`);
  for (const file of job?.removedFiles || []) lines.push(`<div class="file">- ${escapeHtml(file)}</div>`);
  for (const error of job?.errors || []) lines.push(`<div class="pending">${escapeHtml(error)}</div>`);
  for (const warning of job?.warnings || []) lines.push(`<div class="pending">Aviso: ${escapeHtml(warning)}</div>`);
  if (job?.reportFile && status !== 'running') lines.push(`<div class="file">Relatorio: ${escapeHtml(job.reportFile)}</div>`);
  if (job?.promptFile && status !== 'running') lines.push(`<div class="file">Prompt: ${escapeHtml(job.promptFile)}</div>`);
  ui.reviewDetails.innerHTML = lines.join('');

  ui.reviewReport.hidden = !job?.report;
  ui.reviewReport.textContent = job?.report || '';
}

function watchReview() {
  clearInterval(reviewTimer);
  const epoch = reviewEpoch;
  reviewTimer = setInterval(async () => {
    try {
      const job = await api.reviewStatus();
      if (epoch !== reviewEpoch) return;
      renderReview(job);
      if (job.status !== 'running') {
        clearInterval(reviewTimer);
        if (job.status !== 'idle') toast(`Revisao Copilot: ${REVIEW_LABELS[job.status] || job.status}.`, job.status !== 'done' && job.status !== 'dispatched');
      }
    } catch (error) {
      if (epoch !== reviewEpoch) return;
      clearInterval(reviewTimer);
      toast(error.message, true);
    }
  }, 3000);
}

function clearReviewState(review) {
  reviewEpoch += 1;
  clearInterval(reviewTimer);
  reviewTimer = null;
  renderReview(review);
}

function renderActions(actions) {
  const activeElement = document.activeElement;
  if (activeElement?.classList.contains('action-value-editor') && ui.tbody.contains(activeElement)) return;

  ui.actionCount.textContent = String(actions.length);
  const rows = actions.map((action, index) => {
    const row = document.createElement('tr');
    for (const value of [index + 1, action.type, action.label || '-']) {
      const cell = document.createElement('td');
      cell.textContent = String(value);
      row.appendChild(cell);
    }
    const valueCell = document.createElement('td');
    if (['fill', 'navigate'].includes(action.type) && action.inputType !== 'password') {
      const input = document.createElement('input');
      input.className = 'action-value-editor';
      input.type = 'text';
      input.value = action.value;
      input.dataset.originalValue = action.value;
      input.setAttribute('aria-label', `Valor da acao ${index + 1}`);
      input.title = 'Edite o valor e pressione Enter ou saia do campo para salvar';
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') input.blur();
        if (event.key === 'Escape') {
          input.value = input.dataset.originalValue;
          input.blur();
        }
      });
      input.addEventListener('change', async () => {
        if (input.value === input.dataset.originalValue) return;
        try {
          const updated = await api.updateActionValue(action.id, input.value);
          input.dataset.originalValue = updated.action.value;
          toast('Valor da acao atualizado.');
          await refresh();
        } catch (error) {
          toast(error.message, true);
        }
        await refresh().catch((error) => toast(error.message, true));
      });
      valueCell.appendChild(input);
    } else {
      valueCell.textContent = action.value || '-';
    }
    row.appendChild(valueCell);
    const selectorCell = document.createElement('td');
    selectorCell.textContent = action.selector || '-';
    selectorCell.className = 'mono';
    row.appendChild(selectorCell);
    const cell = document.createElement('td');
    const button = document.createElement('button');
    button.className = 'remove';
    button.dataset.id = action.id;
    button.title = 'Remover';
    button.textContent = 'x';
    button.addEventListener('click', () =>
      withLoading(button, '', async () => {
        await api.remove(button.dataset.id);
        await refresh();
      })
    );
    cell.appendChild(button);
    row.appendChild(cell);
    return row;
  });
  ui.tbody.replaceChildren(...rows);
}

function renderStatus(state) {
  lastState = state;
  const live = Boolean(state.recording);
  const starting = busyButtons.has(ui.btnStart);
  ui.statusDot.className = `dot${starting ? ' starting' : live ? ' live' : ''}`;
  ui.statusText.textContent = starting ? 'Abrindo navegador...' : live ? 'Gravando' : 'Parado';
  syncButtons();
  ui.outputRoot.textContent = state.outputRootError || `Projeto de destino: ${state.outputRoot}`;
  ui.outputRoot.classList.toggle('error', Boolean(state.outputRootError));
}

function applyConfig(config) {
  if (!ui.projectRoot.value) ui.projectRoot.value = config.output?.projectRoot || '';
  ui.browserChannel.value = config.browserChannel ?? 'msedge';
  ui.language.value = config.language || 'en';
  ui.copilotEnabled.checked = config.copilotReview?.enabled !== false;
  ui.copilotMode.value = config.copilotReview?.mode || 'auto';
  ui.copilotAi.value = config.copilotReview?.ai || 'auto';
  ui.runner.value = config.runner || 'auto';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

async function refresh() {
  const state = await api.state();
  renderStatus(state);
  renderActions(state.actions);
  return state;
}

async function renderProjectCheck() {
  try {
    const { checks, runner } = await api.projectCheck();
    const icons = { ok: 'OK', missing: 'FALTA', warn: 'ATENCAO' };
    const classes = { ok: 'reused', missing: 'pending', warn: 'pending' };
    ui.projectCheck.innerHTML = `<div class="reused">Runner: ${escapeHtml(runner)}</div>` + checks.map(
      (item) => `<div class="${classes[item.status]}">[${icons[item.status]}] ${escapeHtml(item.label)}${item.detail ? ` &mdash; ${escapeHtml(item.detail)}` : ''}</div>`
    ).join('');
  } catch (error) {
    ui.projectCheck.innerHTML = `<div class="pending">${escapeHtml(error.message)}</div>`;
  }
}

async function persistProjectRoot() {
  await api.saveConfig({
    language: ui.language.value,
    browserChannel: ui.browserChannel.value,
    runner: ui.runner.value,
    output: { projectRoot: ui.projectRoot.value.trim() },
    copilotReview: { enabled: ui.copilotEnabled.checked, mode: ui.copilotMode.value, ai: ui.copilotAi.value },
  });
}

function describeTarget(target) {
  if (!target || target.empty) return { html: '', error: false };
  const tag = (exists) => (exists ? 'existente' : 'novo');
  const lines = [
    target.exists
      ? `Feature existente: <b>${escapeHtml(target.featureFile)}</b> (${target.scenarios} cenario(s)) — o cenario sera adicionado nela.`
      : `Nova feature: <b>${escapeHtml(target.featureFile)}</b>`,
    `Page: ${escapeHtml(target.pageFile)} (${tag(target.pageExists)}) · Steps: ${escapeHtml(target.stepsFile)} (${tag(target.stepsExists)})`,
  ];
  if (target.languageChanged) lines.push(`Idioma da feature existente: ${escapeHtml(target.language)} (sera usado no lugar do selecionado).`);
  if (target.duplicateScenario) lines.push('Ja existe um cenario com este nome nesta feature: informe outro nome.');
  return { html: lines.map((line) => `<span>${line}</span>`).join(''), error: Boolean(target.duplicateScenario) };
}

function renderFeatureHint(target) {
  const { html, error } = describeTarget(target);
  ui.featureHint.innerHTML = html;
  ui.featureHint.className = `feature-hint${target?.exists ? ' exists' : ''}${error ? ' error' : ''}`;
}

async function lookupFeature() {
  const lookupId = ++featureLookupId;
  try {
    const target = await api.feature({
      featureName: ui.featureName.value.trim(),
      scenarioName: ui.scenarioName.value.trim(),
      language: ui.language.value,
    });
    if (lookupId === featureLookupId) renderFeatureHint(target);
  } catch (error) {
    if (lookupId === featureLookupId) {
      ui.featureHint.textContent = error.message;
      ui.featureHint.className = 'feature-hint error';
    }
  }
}

function renderUrlHint(info) {
  const messages = info?.messages || [];
  ui.urlHint.innerHTML = messages.map((message) => `<span>${escapeHtml(message)}</span>`).join('');
  ui.urlHint.className = `feature-hint${['exists', 'template', 'origin'].includes(info?.status) ? ' exists' : ''}${info?.level === 'warn' ? ' error' : ''}`;
}

async function lookupUrl() {
  const lookupId = ++urlLookupId;
  try {
    const info = await api.url(ui.startUrl.value.trim());
    if (lookupId === urlLookupId) renderUrlHint(info);
  } catch (error) {
    if (lookupId === urlLookupId) renderUrlHint({ level: 'warn', messages: [error.message] });
  }
}

/** URLs vem do env.js do projeto; a ferramenta nao guarda a URL inicial. */
async function loadStartUrls() {
  try {
    const { current, urls = [] } = await api.startUrls();
    ui.startUrlList.innerHTML = urls
      .map((item) => `<option value="${escapeHtml(item.url)}">${escapeHtml(`${item.name} · ${item.accessor}()`)}</option>`)
      .join('');
    if (!ui.startUrl.value && current) ui.startUrl.value = current;
  } catch {
    ui.startUrlList.innerHTML = '';
  }
}

function scheduleUrlLookup() {
  clearTimeout(urlTimer);
  urlTimer = setTimeout(lookupUrl, 350);
}

function scheduleFeatureLookup() {
  clearTimeout(featureTimer);
  featureTimer = setTimeout(lookupFeature, 350);
}

async function loadFeatureList() {
  try {
    const { features } = await api.features();
    ui.featureList.innerHTML = features.map((feature) => `<option value="${escapeHtml(feature.name)}">${escapeHtml(feature.file)}</option>`).join('');
  } catch {
    ui.featureList.innerHTML = '';
  }
}

function renderReport(result) {
  const target = result.target
    ? [`<div class="reused">${result.featureExisted ? 'cenario adicionado na feature existente' : 'feature criada'}: ${escapeHtml(result.target.featureFile)}</div>`]
    : [];
  const keptLabels = (result.pageMerge?.kept || []).map(
    (label) => `<div class="pending">label ja mapeado no Page mantido (confira o seletor): ${escapeHtml(label)}</div>`
  );
  const files = (result.files || []).map((file) => `<div class="file">+ ${escapeHtml(file)}</div>`);
  const reused = (result.reused || []).map(
    (item) => `<div class="reused">reaproveitado: ${escapeHtml(item.text)}</div>`
  );
  const pending = (result.pending || []).map(
    (item) => `<div class="pending">implementar manualmente: ${escapeHtml(item.text)}</div>`
  );
  const migrated = (result.migration?.moved || []).map(
    (item) => `<div class="reused">migrado da pasta generated: ${escapeHtml(item.to)}</div>`
  );
  const kept = (result.migration?.kept || []).map(
    (file) => `<div class="pending">mantido no layout antigo (revisar): ${escapeHtml(file)}</div>`
  );
  const envUrls = (result.envChanges || []).map(
    (change) => `<div class="reused">env.js: ${escapeHtml(change.status === 'variant' ? `${change.constName}.${change.envToken}` : change.status === 'recordedEnv' ? `${change.accessor}() abre ${change.envToken} por padrao` : `${change.accessor}()`)} &larr; ${escapeHtml(change.url)}</div>`
  );
  const setup = [
    ...(result.setup?.created || []).map((file) => `<div class="file">+ projeto: ${escapeHtml(file)} criado (necessario para executar)</div>`),
    ...(result.setup?.modified || []).map((file) => `<div class="reused">projeto: ${escapeHtml(file)} atualizado (itens ausentes adicionados)</div>`),
    ...(result.setup?.warnings || []).map((text) => `<div class="pending">${escapeHtml(text)}</div>`),
    ...(result.setup?.installCommand ? [`<div class="pending">Execute no projeto: <b>${escapeHtml(result.setup.installCommand)}</b> e depois <b>${result.runner === 'playwright-bdd' ? 'npx bddgen &amp;&amp; npx playwright test' : 'npx cucumber-js'}</b></div>`] : []),
  ];
  ui.report.innerHTML = [...target, ...files, ...setup, ...envUrls, ...keptLabels, ...migrated, ...kept, ...reused, ...pending].join('') || 'Sem detalhes.';
}

function bind() {
  ui.btnStart.addEventListener('click', () =>
    withLoading(
      ui.btnStart,
      'Abrindo navegador...',
      async () => {
        if (lastState) renderStatus(lastState);
        try {
          await persistProjectRoot();
          const started = await api.start({ url: ui.startUrl.value.trim(), browserChannel: ui.browserChannel.value });
          if (started.envUrl) renderUrlHint(started.envUrl);
          loadStartUrls();
          toast(started.envUrl?.written ? 'Gravacao iniciada. URL cadastrada no env.js.' : 'Gravacao iniciada. Execute o teste no navegador aberto.');
        } finally {
          busyButtons.delete(ui.btnStart);
          await refresh().catch(() => undefined);
        }
      },
      'Abrindo navegador...'
    )
  );

  ui.btnStop.addEventListener('click', () =>
    withLoading(
      ui.btnStop,
      'Parando...',
      async () => {
        const result = await api.stop();
        toast(`Gravacao encerrada com ${result.actions} acao(oes).`);
        await refresh();
        await previewNow();
      },
      'Encerrando gravacao...'
    )
  );

  ui.btnClear.addEventListener('click', () =>
    withLoading(ui.btnClear, 'Limpando...', async () => {
      const result = await api.clear();
      clearReviewState(result.review);
      ui.preview.textContent = 'Nenhuma pre-visualizacao ainda.';
      ui.report.innerHTML = '';
      await refresh();
      toast('Acoes, estado temporario e revisao anterior limpos.');
    })
  );

  for (const input of [ui.featureName, ui.scenarioName]) input.addEventListener('input', scheduleFeatureLookup);
  ui.startUrl.addEventListener('input', scheduleUrlLookup);
  ui.language.addEventListener('change', scheduleFeatureLookup);
  ui.btnBrowseRoot.addEventListener('click', () =>
    withLoading(ui.btnBrowseRoot, 'Aguardando...', async () => {
      try {
        const { path } = await api.call('/api/pick-folder', { initialPath: ui.projectRoot.value.trim() });
        if (path) {
          ui.projectRoot.value = path;
          ui.projectRoot.dispatchEvent(new Event('change'));
        }
      } catch (error) {
        toast(error.message);
      }
    })
  );
  ui.projectRoot.addEventListener('change', async () => {
    await persistProjectRoot().catch(() => undefined);
    await loadFeatureList();
    scheduleFeatureLookup();
    renderProjectCheck();
  });

  ui.runner.addEventListener('change', async () => {
    await persistProjectRoot().catch(() => undefined);
    renderProjectCheck();
  });

  ui.btnProjectCheck.addEventListener('click', () =>
    withLoading(ui.btnProjectCheck, 'Verificando...', async () => {
      await persistProjectRoot().catch(() => undefined);
      await renderProjectCheck();
    })
  );

  ui.btnPreview.addEventListener('click', () => withLoading(ui.btnPreview, 'Gerando pre-visualizacao...', previewNow));

  ui.btnGenerate.addEventListener('click', () =>
    withLoading(
      ui.btnGenerate,
      'Gerando...',
      async () => {
        await persistProjectRoot();
        const result = await api.generate(meta());
        ui.preview.textContent = result.feature;
        renderReport(result);
        lookupFeature();
        loadFeatureList();
        toast(result.featureExisted ? `Cenario adicionado em ${result.target.featureFile}.` : `${result.files.length} arquivo(s) gerado(s).`);
        if (result.review) {
          renderReview(result.review);
          if (result.review.status === 'running') watchReview();
        }
      },
      'Gerando artefatos...'
    )
  );

  ui.btnReview.addEventListener('click', () =>
    withLoading(ui.btnReview, 'Enviando a IA...', async () => {
      await persistProjectRoot();
      const job = await api.review({ mode: ui.copilotMode.value, ai: ui.copilotAi.value });
      renderReview(job);
      watchReview();
    })
  );
  ui.btnValidateReview.addEventListener('click', () =>
    withLoading(ui.btnValidateReview, 'Validando revisao...', async () => {
      const job = await api.validateReview();
      renderReview(job);
      toast(job.message, job.status !== 'done');
    }, 'Verificando contratos legados e Cucumber...')
  );
}

async function previewNow() {
  try {
    const result = await api.preview(meta());
    ui.preview.textContent = result.feature;
    renderFeatureHint(result.target);
    renderReport({ reused: result.analysis.reused.filter((i) => !i.pending), pending: result.analysis.reused.filter((i) => i.pending) });
  } catch (error) {
    toast(error.message, true);
  }
}

(async function bootstrap() {
  bind();
  const state = await refresh();
  applyConfig(state.config);
  loadFeatureList();
  await loadStartUrls();
  lookupUrl();
  const job = await api.reviewStatus().catch(() => null);
  renderReview(job);
  if (job?.status === 'running') watchReview();
  setInterval(refresh, 2000);
})();
