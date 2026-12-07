'use strict';

/**
 * Codigo executado DENTRO da pagina (browser context).
 *
 * Restricoes importantes:
 * - A funcao e serializada por `page.addInitScript`, portanto nao pode capturar
 *   variaveis do escopo do Node. Tudo o que precisa vem por `config`.
 * - Roda em todos os frames; o HUD e renderizado apenas no frame principal.
 */
function installRecorder(config) {
  if (window.__qaSkillInstalled) return;
  window.__qaSkillInstalled = true;

  const HUD_ID = config.hudId || 'qa-skill-hud';
  const IGNORE = (config.ignoreSelectors || []).concat([`#${HUD_ID}`]);
  const HTML_MAX = config.htmlSnippetMaxChars || 800;
  const TEST_ID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];
  const PASSWORD_FIELDS = 'input[type="password" i], input[autocomplete~="current-password" i], input[autocomplete~="new-password" i]';
  const PASSWORD_REFERENCE = config.passwordReference || '${ENV:QA_SKILL_PASSWORD}';

  const state = { mode: 'record', paused: false, count: 0 };
  const pending = [];

  // ---------------------------------------------------------------- transporte
  function emit(action) {
    if (state.paused) return;
    state.count += 1;
    renderCount();
    if (typeof window.__qaSkillEmit === 'function') {
      try {
        window.__qaSkillEmit(action);
        return;
      } catch (_) {
        /* binding ainda nao disponivel: cai para o buffer */
      }
    }
    pending.push(action);
  }

  setInterval(() => {
    if (!pending.length || typeof window.__qaSkillEmit !== 'function') return;
    while (pending.length) {
      try {
        window.__qaSkillEmit(pending.shift());
      } catch (_) {
        break;
      }
    }
  }, 500);

  // ------------------------------------------------------------ selector engine
  function isUnique(root, selector) {
    try {
      return root.querySelectorAll(selector).length === 1;
    } catch (_) {
      return false;
    }
  }

  function looksGenerated(value) {
    return !value || /^[0-9]/.test(value) || /(\d{4,}|:r[0-9a-z]+:|^ember|^ext-gen|^mat-|^cdk-)/i.test(value);
  }

  function cssEscape(value) {
    return window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&');
  }

  function stableAttributeCandidates(el) {
    const out = [];
    for (const attr of TEST_ID_ATTRS) {
      const v = el.getAttribute(attr);
      if (v) out.push(`[${attr}="${cssEscape(v)}"]`);
    }
    if (el.tagName.includes('-')) {
      const label = el.getAttribute('label');
      if (label) out.push(`${el.tagName.toLowerCase()}[label="${cssEscape(label)}"]`);
    }
    const id = el.getAttribute('id');
    if (id && !looksGenerated(id)) out.push(`#${cssEscape(id)}`);
    const name = el.getAttribute('name');
    if (name) out.push(`${el.tagName.toLowerCase()}[name="${cssEscape(name)}"]`);
    return out;
  }

  function attributeCandidates(el) {
    const tag = el.tagName.toLowerCase();
    const out = stableAttributeCandidates(el);
    if (el.matches(PASSWORD_FIELDS)) return out;
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) out.push(`${tag}[aria-label="${cssEscape(ariaLabel)}"]`);
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) out.push(`${tag}[placeholder="${cssEscape(placeholder)}"]`);
    const type = el.getAttribute('type');
    const value = el.getAttribute('value');
    if (tag === 'input' && type && value && !el.matches(PASSWORD_FIELDS)) out.push(`input[type="${cssEscape(type)}"][value="${cssEscape(value)}"]`);
    const title = el.getAttribute('title');
    if (title) out.push(`${tag}[title="${cssEscape(title)}"]`);
    return out;
  }

  function structuralSelector(el, root = document) {
    const parts = [];
    let current = el;
    while (current && current.nodeType === 1 && parts.length < 6) {
      const tag = current.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      const parent = current.parentElement;
      if (!parent) break;
      const siblings = Array.from(parent.children).filter((c) => c.tagName === current.tagName);
      const part = siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})` : tag;
      parts.unshift(part);
      const scoped = parts.join(' > ');
      if (isUnique(root, scoped)) return scoped;
      current = parent;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function localSelector(el, root) {
    for (const candidate of [...stableAttributeCandidates(el), ...attributeCandidates(el)]) {
      if (isUnique(root, candidate)) return candidate;
    }
    return structuralSelector(el, root);
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const root = typeof el.getRootNode === 'function' ? el.getRootNode() : document;
    if (root && root.host) {
      const parts = [];
      let current = el;
      while (current) {
        const currentRoot = typeof current.getRootNode === 'function' ? current.getRootNode() : document;
        parts.unshift(localSelector(current, currentRoot && currentRoot.host ? currentRoot : document));
        if (!currentRoot || !currentRoot.host) break;
        current = currentRoot.host;
      }
      return parts.join(' ');
    }
    const role = el.getAttribute('role');
    const stable = stableAttributeCandidates(el);
    for (const candidate of stable) {
      if (role === 'option' && candidate.startsWith('#') && /_\d+$/.test(el.getAttribute('id') || '')) continue;
      if (isUnique(document, candidate)) return candidate;
    }
    if (role === 'option') {
      const list = el.closest('[role="listbox"]');
      if (list) {
        for (const anchor of stableAttributeCandidates(list)) {
          for (const attr of ['data-value', 'value', 'aria-label']) {
            const value = el.getAttribute(attr);
            if (!value) continue;
            const selector = `${anchor} [role="option"][${attr}="${cssEscape(value)}"]`;
            if (isUnique(document, selector)) return selector;
          }
        }
      }
    }
    for (const candidate of stable) {
      if (isUnique(document, candidate)) return candidate;
    }
    const target = role ? `[role="${cssEscape(role)}"]` : el.tagName.toLowerCase();
    for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
      for (const anchor of stableAttributeCandidates(ancestor)) {
        if (isFormControl(el) && ancestor.tagName.includes('-') && anchor.startsWith(`${ancestor.tagName.toLowerCase()}[label=`)) continue;
        const selector = `${anchor} ${target}`;
        if (isUnique(document, selector)) return selector;
      }
    }
    for (const candidate of attributeCandidates(el)) {
      if (isUnique(document, candidate)) return candidate;
    }
    const parent = el.parentElement;
    if (parent) {
      for (const candidate of attributeCandidates(el)) {
        const parentSel = attributeCandidates(parent)[0];
        if (parentSel && isUnique(document, `${parentSel} ${candidate}`)) {
          return `${parentSel} ${candidate}`;
        }
      }
    }
    return structuralSelector(el);
  }

  // -------------------------------------------------------------- rotulos / html
  function visibleText(el) {
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    return text.length > 80 ? `${text.slice(0, 80)}...` : text;
  }

  function isFormControl(el) {
    const tag = el.tagName.toLowerCase();
    return tag === 'input' || tag === 'select' || tag === 'textarea' || el.isContentEditable;
  }

  function isButtonLike(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'button') return true;
    if (tag !== 'input') return false;
    return ['submit', 'button', 'reset', 'image'].includes((el.getAttribute('type') || '').toLowerCase());
  }

  /** Texto de um <label> associado, por "for" ou por aninhamento. */
  function associatedLabelText(el) {
    if (el.id) {
      const forLabel = document.querySelector(`label[for="${cssEscape(el.id)}"]`);
      if (forLabel) return visibleText(forLabel);
    }
    const wrapping = el.closest ? el.closest('label') : null;
    return wrapping ? visibleText(wrapping) : '';
  }

  /**
   * Coleta candidatos a rotulo em ordem de preferencia.
   * O Node decide qual usar (ver LabelHumanizer), aqui apenas coletamos.
   */
  function labelCandidates(el) {
    if (!el) return [];
    let componentLabel = '';
    let current = el;
    while (current) {
      const root = typeof current.getRootNode === 'function' ? current.getRootNode() : document;
      if (!root || !root.host) break;
      componentLabel = root.host.getAttribute('label') || componentLabel;
      current = root.host;
    }
    const candidates = [el.getAttribute('aria-label'), componentLabel, associatedLabelText(el)];

    if (isButtonLike(el)) {
      // Botoes do tipo <input type="submit" value="Sim" id="idSIButton9">:
      // o "value" e o texto que o QA enxerga; o "id" e ruido.
      candidates.push(visibleText(el), el.getAttribute('value'), el.getAttribute('title'));
    } else if (isFormControl(el)) {
      candidates.push(el.getAttribute('placeholder'), el.getAttribute('title'), el.getAttribute('name'));
    } else {
      candidates.push(visibleText(el), el.getAttribute('title'), el.getAttribute('alt'));
    }

    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const target = document.getElementById(labelledBy);
      if (target) candidates.push(visibleText(target));
    }

    for (const attr of TEST_ID_ATTRS) candidates.push(el.getAttribute(attr));
    candidates.push(el.getAttribute('name'), el.getAttribute('id'), el.tagName.toLowerCase());
    return candidates.filter(Boolean).map((item) => String(item).replace(/\s+/g, ' ').trim());
  }

  function labelOf(el) {
    const candidates = labelCandidates(el);
    return candidates.length ? candidates[0] : '';
  }

  function htmlSnippet(el) {
    try {
      const clone = el.cloneNode(true);
      for (const password of clone.querySelectorAll(PASSWORD_FIELDS)) password.remove();
      const html = clone.outerHTML || '';
      return html.length > HTML_MAX ? `${html.slice(0, HTML_MAX)}...` : html;
    } catch (_) {
      return '';
    }
  }

  function roleOf(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'submit' || type === 'button') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      return 'textbox';
    }
    return '';
  }

  function describe(el, extra) {
    if (el.matches(PASSWORD_FIELDS)) {
      return {
        selector: buildSelector(el),
        label: 'Senha',
        labelCandidates: ['Senha'],
        tagName: 'input',
        inputType: 'password',
        role: 'textbox',
        url: location.href,
        html: '',
        timestamp: Date.now(),
        ...extra,
      };
    }
    const base = {
      selector: buildSelector(el),
      label: labelOf(el),
      labelCandidates: labelCandidates(el).slice(0, 8),
      tagName: el.tagName.toLowerCase(),
      inputType: (el.getAttribute('type') || '').toLowerCase(),
      role: roleOf(el),
      url: location.href,
      html: htmlSnippet(el),
      timestamp: Date.now(),
    };
    return Object.assign(base, extra || {});
  }

  function shouldIgnore(el) {
    if (!el || el.nodeType !== 1) return true;
    return IGNORE.some((selector) => {
      try {
        return el.closest(selector) !== null;
      } catch (_) {
        return false;
      }
    });
  }

  // ------------------------------------------------------------------- listeners
  const fillTimers = new WeakMap();
  const lastFillValues = new WeakMap();
  const pendingFills = new Set();
  const FILL_DEBOUNCE_MS = 600;

  function isTextInput(el) {
    const tag = el.tagName.toLowerCase();
    if (el.isContentEditable) return true;
    if (tag === 'textarea') return true;
    if (tag !== 'input') return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image'].includes(type);
  }

  function currentValue(el) {
    return el.isContentEditable ? visibleText(el) : el.value;
  }

  function eventElement(event) {
    if (typeof event.composedPath === 'function') {
      const target = event.composedPath().find((node) => node && node.nodeType === 1);
      if (target) return target;
    }
    return event.target;
  }

  /** Emite o preenchimento uma unica vez por valor, seja por digitacao ou por blur. */
  function emitFill(el) {
    clearTimeout(fillTimers.get(el));
    pendingFills.delete(el);
    if (shouldIgnore(el)) return;
    const value = el.matches(PASSWORD_FIELDS) ? PASSWORD_REFERENCE : currentValue(el);
    const previousValue = lastFillValues.get(el);
    if (!value || previousValue?.has(value)) return;
    lastFillValues.set(el, new Set([value]));
    emit(describe(el, { type: 'fill', value }));
  }

  /** Descarrega preenchimentos pendentes para preservar a ordem cronologica. */
  function flushPendingFills() {
    for (const el of [...pendingFills]) emitFill(el);
  }

  document.addEventListener(
    'input',
    (event) => {
      const el = eventElement(event);
      if (shouldIgnore(el) || state.mode === 'assert' || !isTextInput(el)) return;
      clearTimeout(fillTimers.get(el));
      pendingFills.add(el);
      fillTimers.set(el, setTimeout(() => emitFill(el), FILL_DEBOUNCE_MS));
    },
    true
  );

  document.addEventListener('blur', (event) => {
    const el = eventElement(event);
    if (isTextInput(el) && pendingFills.has(el)) emitFill(el);
  }, true);

  document.addEventListener(
    'click',
    (event) => {
      const el = eventElement(event);
      if (shouldIgnore(el)) return;
      flushPendingFills();

      if (state.mode === 'assert') {
        event.preventDefault();
        event.stopPropagation();
        const text = visibleText(el);
        emit(describe(el, text ? { type: 'assertText', value: text } : { type: 'assertVisible' }));
        flash(el, '#16a34a');
        return;
      }

      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'input' && (type === 'checkbox' || type === 'radio')) return; // tratado no change
      const target = el.closest('button, a[href], [role="combobox"], [role="button"], [role="option"], [role="menuitem"]') || el;
      emit(describe(target, { type: 'click' }));
      flash(el, '#2563eb');
    },
    true
  );

  document.addEventListener(
    'change',
    (event) => {
      const el = eventElement(event);
      if (shouldIgnore(el) || state.mode === 'assert') return;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();

      if (tag === 'select') {
        flushPendingFills();
        const option = el.options[el.selectedIndex];
        emit(describe(el, { type: 'select', value: el.value, optionText: option ? option.text.trim() : '' }));
        return;
      }
      if (type === 'checkbox' || type === 'radio') {
        flushPendingFills();
        emit(describe(el, { type: el.checked ? 'check' : 'uncheck' }));
        return;
      }
      if (tag === 'input' || tag === 'textarea' || el.isContentEditable) {
        emitFill(el);
      }
    },
    true
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (state.mode === 'assert') return;
      const key = event.key;
      if (key !== 'Enter' && key !== 'Escape') return;
      const el = eventElement(event);
      if (shouldIgnore(el)) return;
      flushPendingFills();
      emit(describe(el, { type: 'press', value: key }));
    },
    true
  );

  // ------------------------------------------------------------------------ HUD
  function flash(el, color) {
    try {
      const previous = el.style.outline;
      el.style.outline = `2px solid ${color}`;
      setTimeout(() => {
        el.style.outline = previous;
      }, 350);
    } catch (_) {
      /* elementos sem style (svg em alguns navegadores) */
    }
  }

  function renderCount() {
    const badge = document.getElementById(`${HUD_ID}-count`);
    if (badge) badge.textContent = String(state.count);
  }

  function buildHud() {
    if (window.top !== window.self) return; // HUD apenas no frame principal
    if (document.getElementById(HUD_ID)) return;

    const hud = document.createElement('div');
    hud.id = HUD_ID;
    hud.setAttribute('style', [
      'position:fixed', 'z-index:2147483647', 'right:16px', 'bottom:16px',
      'background:#0f172a', 'color:#f8fafc', 'font:12px/1.4 Segoe UI,Arial,sans-serif',
      'border-radius:10px', 'padding:10px 12px', 'box-shadow:0 8px 24px rgba(0,0,0,.35)',
      'display:flex', 'gap:8px', 'align-items:center', 'user-select:none',
    ].join(';'));

    hud.innerHTML = [
      '<span style="font-weight:700;letter-spacing:.4px">QA SKILL</span>',
      `<span id="${HUD_ID}-count" style="background:#1e293b;border-radius:999px;padding:2px 8px">0</span>`,
      `<button id="${HUD_ID}-mode" type="button" style="cursor:pointer;border:0;border-radius:6px;padding:4px 8px;background:#2563eb;color:#fff">Gravando</button>`,
      `<button id="${HUD_ID}-pause" type="button" style="cursor:pointer;border:0;border-radius:6px;padding:4px 8px;background:#334155;color:#fff">Pausar</button>`,
      `<button id="${HUD_ID}-url" type="button" style="cursor:pointer;border:0;border-radius:6px;padding:4px 8px;background:#334155;color:#fff">Validar URL</button>`,
    ].join('');

    document.documentElement.appendChild(hud);

    const modeBtn = document.getElementById(`${HUD_ID}-mode`);
    const pauseBtn = document.getElementById(`${HUD_ID}-pause`);
    const urlBtn = document.getElementById(`${HUD_ID}-url`);

    modeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mode = state.mode === 'record' ? 'assert' : 'record';
      modeBtn.textContent = state.mode === 'record' ? 'Gravando' : 'Validando';
      modeBtn.style.background = state.mode === 'record' ? '#2563eb' : '#16a34a';
    });

    pauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.paused = !state.paused;
      pauseBtn.textContent = state.paused ? 'Retomar' : 'Pausar';
      pauseBtn.style.background = state.paused ? '#b45309' : '#334155';
    });

    urlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasPaused = state.paused;
      state.paused = false;
      emit({ type: 'assertUrl', value: location.href, url: location.href, label: document.title, timestamp: Date.now() });
      state.paused = wasPaused;
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildHud);
  } else {
    buildHud();
  }
  setInterval(buildHud, 2000); // sobrevive a re-renders de SPA
}

module.exports = { installRecorder };
