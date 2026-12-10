import { fetchGenerators, fetchGeneratorSchema, onBackendEvent, renderGenerator } from './api.js';
import { createControlsView } from './controls.js';
import { exportSvgFile } from './export.js';
import {
  Backdrop,
  ExportStatus,
  Status,
  ViewMode,
  createStore,
  extractBoxDimensions,
  selectFilteredGenerators,
} from './state.js';
import { createBox3DViewer, createLayoutViewer } from './viewer.js';

const RENDER_DEBOUNCE_MS = 220;

const dom = {
  workbench: document.getElementById('workbench'),
  resizerLeft: document.getElementById('resizer-left'),
  resizerRight: document.getElementById('resizer-right'),

  breadcrumbGroup: document.getElementById('breadcrumb-group'),
  breadcrumbName: document.getElementById('breadcrumb-name'),
  breadcrumbSheet: document.getElementById('breadcrumb-sheet'),
  viewModeControl: document.getElementById('view-mode-control'),
  backendBadge: document.getElementById('backend-badge'),
  exportBtn: document.getElementById('export-svg-btn'),
  exportKbd: document.querySelector('#export-svg-btn .kbd-hint'),

  generatorCount: document.getElementById('generator-count'),
  generatorSearch: document.getElementById('generator-search'),
  categoryPills: document.getElementById('category-pills'),
  catScrollLeft: document.getElementById('cat-scroll-left'),
  catScrollRight: document.getElementById('cat-scroll-right'),
  generatorList: document.getElementById('generator-list'),

  stage: document.getElementById('stage'),
  hudSheet: document.getElementById('hud-sheet'),
  hudPaths: document.getElementById('hud-paths'),
  hudTime: document.getElementById('hud-time'),
  hudMaterialSep: document.getElementById('hud-material-sep'),
  hudMaterialChip: document.getElementById('hud-material-chip'),
  hudMaterial: document.getElementById('hud-material'),
  hudSpinner: document.getElementById('hud-spinner'),

  errorBanner: document.getElementById('stage-error-banner'),
  errorMessage: document.getElementById('stage-error-message'),
  errorDismiss: document.getElementById('stage-error-dismiss'),

  pane3d: document.getElementById('pane-3d'),
  canvas3d: document.getElementById('canvas-3d'),
  pane3dEmpty: document.getElementById('pane-3d-empty'),
  pane3dHint: document.getElementById('pane-3d-hint'),
  preview3dDims: document.getElementById('preview-3d-dims'),
  orbitResetBtn: document.getElementById('orbit-reset-btn'),
  switchToLayoutBtn: document.getElementById('switch-to-layout-btn'),

  pane2d: document.getElementById('pane-2d'),
  viewport2d: document.getElementById('viewport-2d'),
  stage2d: document.getElementById('canvas-2d-stage'),
  svgSheet: document.getElementById('svg-sheet'),
  pane2dEmpty: document.getElementById('pane-2d-empty'),

  zoomOutBtn: document.getElementById('zoom-out-btn'),
  zoom100Btn: document.getElementById('zoom-100-btn'),
  zoomInBtn: document.getElementById('zoom-in-btn'),
  zoomFitBtn: document.getElementById('zoom-fit-btn'),
  backdropDarkBtn: document.getElementById('backdrop-dark-btn'),
  backdropLightBtn: document.getElementById('backdrop-light-btn'),
  toggleLabelsBtn: document.getElementById('toggle-labels-btn'),
  toggleGridBtn: document.getElementById('toggle-grid-btn'),

  inspectorTitle: document.getElementById('inspector-title'),
  inspectorDesc: document.getElementById('inspector-desc'),
  resetDefaultsBtn: document.getElementById('reset-defaults-btn'),
  regenerateBtn: document.getElementById('regenerate-btn'),
  presetsBar: document.getElementById('presets-bar'),
  presetsGrid: document.getElementById('presets-grid'),
  inspectorForm: document.getElementById('inspector-form'),

  toastRegion: document.getElementById('toast-region'),
};

const store = createStore();

let schemaAbort = null;
let renderAbort = null;
let renderTimer = null;
let toastTimer = null;
let toastCounter = 0;
let catalogLoadingMessage = 'Loading generator library…';

if (dom.exportKbd && !/Mac|iPhone|iPad/i.test(navigator.platform || '')) {
  dom.exportKbd.textContent = 'Ctrl+S';
}

function showToast(message, tone = 'info', durationMs = 3600) {
  toastCounter += 1;
  const id = toastCounter;
  store.dispatch({ type: 'SET_TOAST', toast: { id, tone, message } });

  if (toastTimer) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    const current = store.getState().toast;
    if (current && current.id === id) {
      store.dispatch({ type: 'SET_TOAST', toast: null });
    }
  }, durationMs);
}

const layoutViewer = createLayoutViewer({
  paneEl: dom.pane2d,
  viewportEl: dom.viewport2d,
  stageEl: dom.stage2d,
  sheetEl: dom.svgSheet,
  emptyEl: dom.pane2dEmpty,
  onZoomChange(percent) {
    dom.zoom100Btn.textContent = `${percent}%`;
  },
});

const box3dViewer = createBox3DViewer({
  paneEl: dom.pane3d,
  canvasEl: dom.canvas3d,
  emptyEl: dom.pane3dEmpty,
  hintEl: dom.pane3dHint,
  dimsBadgeEl: dom.preview3dDims,
  resetBtnEl: dom.orbitResetBtn,
  switchLayoutBtnEl: dom.switchToLayoutBtn,
  onSwitchToLayout() {
    store.dispatch({ type: 'SET_VIEW_MODE', viewMode: ViewMode.LAYOUT });
  },
});

const controlsView = createControlsView({
  formEl: dom.inspectorForm,
  presetsBarEl: dom.presetsBar,
  presetsGridEl: dom.presetsGrid,
  titleEl: dom.inspectorTitle,
  descEl: dom.inspectorDesc,
  resetBtnEl: dom.resetDefaultsBtn,
  regenBtnEl: dom.regenerateBtn,
  onParamChange(name, value) {
    store.dispatch({ type: 'UPDATE_PARAM', name, value });
    scheduleRender();
  },
  onBatchChange(updates) {
    store.dispatch({ type: 'UPDATE_PARAMS_BATCH', updates });
    scheduleRender(80);
  },
  onResetDefaults() {
    store.dispatch({ type: 'RESET_PARAMS' });
    scheduleRender(0);
  },
  onRegenerate() {
    runRenderNow();
  },
});

function isAbortError(err) {
  return Boolean(err && err.name === 'AbortError');
}

function cancelPendingRender() {
  if (renderTimer) {
    window.clearTimeout(renderTimer);
    renderTimer = null;
  }
  if (renderAbort) {
    renderAbort.abort();
    renderAbort = null;
  }
}

function scheduleRender(delayMs = RENDER_DEBOUNCE_MS) {
  if (renderTimer) {
    window.clearTimeout(renderTimer);
    renderTimer = null;
  }
  if (delayMs <= 0) {
    runRenderNow();
    return;
  }
  renderTimer = window.setTimeout(() => {
    renderTimer = null;
    runRenderNow();
  }, delayMs);
}

async function runRenderNow() {
  const { selectedGeneratorId, params, schemaStatus } = store.getState();
  if (!selectedGeneratorId || schemaStatus !== Status.READY) return;

  cancelPendingRender();
  const controller = new AbortController();
  renderAbort = controller;

  store.dispatch({ type: 'RENDER_LOADING' });

  try {
    const result = await renderGenerator(selectedGeneratorId, params, controller.signal);
    if (controller.signal.aborted) return;
    store.dispatch({ type: 'RENDER_READY', result });
  } catch (err) {
    if (isAbortError(err) || controller.signal.aborted) return;
    store.dispatch({
      type: 'RENDER_ERROR',
      error: err instanceof Error ? err.message : 'Failed to render SVG layout.',
    });
  } finally {
    if (renderAbort === controller) {
      renderAbort = null;
    }
  }
}

async function selectGenerator(id) {
  if (!id) return;
  if (schemaAbort) {
    schemaAbort.abort();
  }
  cancelPendingRender();

  const controller = new AbortController();
  schemaAbort = controller;

  store.dispatch({ type: 'SELECT_GENERATOR', id });
  controlsView.setLoading(`Loading ${id} parameters…`);

  try {
    const schema = await fetchGeneratorSchema(id, controller.signal);
    if (controller.signal.aborted) return;
    store.dispatch({ type: 'SCHEMA_READY', schema });
    await runRenderNow();
  } catch (err) {
    if (isAbortError(err) || controller.signal.aborted) return;
    const message = err instanceof Error ? err.message : 'Failed to load generator schema.';
    store.dispatch({ type: 'SCHEMA_ERROR', error: message });
    controlsView.setLoading(message);
    showToast(message, 'error');
  } finally {
    if (schemaAbort === controller) {
      schemaAbort = null;
    }
  }
}

async function handleExportSvg() {
  const { renderResult, exportStatus } = store.getState();
  if (!renderResult || !renderResult.svg || exportStatus === ExportStatus.SAVING) {
    return;
  }

  store.dispatch({ type: 'SET_EXPORT_STATUS', status: ExportStatus.SAVING });

  try {
    const outcome = await exportSvgFile(renderResult.svg, renderResult.suggested_filename);
    if (outcome.outcome === 'cancelled') {
      store.dispatch({ type: 'SET_EXPORT_STATUS', status: ExportStatus.CANCELLED });
      showToast('Export cancelled', 'info', 2400);
      return;
    }

    store.dispatch({ type: 'SET_EXPORT_STATUS', status: ExportStatus.SAVED });
    const via = outcome.method === 'native-picker' ? 'via Save dialog' : '(browser download)';
    showToast(`Saved ${outcome.filename} ${via}`, 'success', 4000);
  } catch (err) {
    store.dispatch({ type: 'SET_EXPORT_STATUS', status: ExportStatus.ERROR });
    const message = err instanceof Error ? err.message : 'Unable to save SVG file.';
    showToast(`Export failed: ${message}`, 'error', 4500);
  }
}

let syncCategoryScroll = () => {};

function renderCategoryPills(state) {
  const prevScrollLeft = dom.categoryPills.scrollLeft;
  dom.categoryPills.textContent = '';
  const fragment = document.createDocumentFragment();

  const allPill = document.createElement('button');
  allPill.type = 'button';
  allPill.className = 'cat-pill';
  allPill.classList.toggle('is-active', state.activeGroup === 'all');
  allPill.textContent = `All (${state.generators.length})`;
  allPill.addEventListener('click', () => {
    store.dispatch({ type: 'SET_ACTIVE_GROUP', group: 'all' });
  });
  fragment.appendChild(allPill);

  for (const group of state.groups) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-pill';
    btn.classList.toggle('is-active', state.activeGroup === group.id);
    btn.textContent = group.title;
    btn.title = `${group.title} (${group.count})`;
    btn.addEventListener('click', () => {
      store.dispatch({ type: 'SET_ACTIVE_GROUP', group: group.id });
    });
    fragment.appendChild(btn);
  }

  dom.categoryPills.appendChild(fragment);
  dom.categoryPills.scrollLeft = prevScrollLeft;
  const activePill = dom.categoryPills.querySelector('.cat-pill.is-active');
  if (activePill) {
    activePill.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  syncCategoryScroll();
}

function renderGeneratorList(state) {
  if (state.catalogStatus === Status.LOADING) {
    dom.generatorList.textContent = '';
    const statusEl = document.createElement('div');
    statusEl.className = 'rail-status';
    statusEl.textContent = catalogLoadingMessage;
    dom.generatorList.appendChild(statusEl);
    return;
  }
  if (state.catalogStatus === Status.ERROR) {
    dom.generatorList.textContent = '';
    const errDiv = document.createElement('div');
    errDiv.className = 'rail-status';
    errDiv.textContent = state.catalogError || 'Unable to load generators.';
    dom.generatorList.appendChild(errDiv);
    return;
  }

  const filtered = selectFilteredGenerators(state);
  dom.generatorCount.textContent = `${filtered.length} / ${state.generators.length}`;

  dom.generatorList.textContent = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'rail-status';
    empty.textContent = 'No matching generators.';
    dom.generatorList.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const gen of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gen-card';
    btn.setAttribute('role', 'option');
    const selected = gen.id === state.selectedGeneratorId;
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-selected', String(selected));
    btn.dataset.generatorId = gen.id;

    const top = document.createElement('div');
    top.className = 'gen-card-top';

    const name = document.createElement('span');
    name.className = 'gen-card-name';
    name.textContent = gen.name;
    top.appendChild(name);

    if (gen.has_dimensions) {
      const badge = document.createElement('span');
      badge.className = 'badge-3d';
      badge.textContent = '3D';
      top.appendChild(badge);
    }

    const desc = document.createElement('span');
    desc.className = 'gen-card-desc';
    desc.textContent = gen.description || gen.group_title || '';

    btn.append(top, desc);
    btn.addEventListener('click', () => {
      if (store.getState().selectedGeneratorId !== gen.id) {
        selectGenerator(gen.id);
      }
    });
    fragment.appendChild(btn);
  }

  dom.generatorList.appendChild(fragment);
}

function updateHudAndHeader(state) {
  const activeGen = state.generators.find((g) => g.id === state.selectedGeneratorId);
  const groupTitle = state.schema?.group_title || activeGen?.group_title || 'Library';
  const genName = state.schema?.name || activeGen?.name || 'BoxMaker';

  dom.breadcrumbGroup.textContent = groupTitle;
  dom.breadcrumbName.textContent = genName;

  const metrics = state.renderResult?.metrics;
  if (metrics && Number.isFinite(metrics.width_mm) && Number.isFinite(metrics.height_mm)) {
    const sizeText = `${metrics.width_mm.toFixed(1)} × ${metrics.height_mm.toFixed(1)} mm`;
    dom.hudSheet.textContent = sizeText;
    dom.breadcrumbSheet.textContent = sizeText;
    dom.breadcrumbSheet.hidden = false;
    dom.hudPaths.textContent = String(metrics.path_count ?? '—');
    dom.hudTime.textContent = Number.isFinite(metrics.render_ms) ? `${Math.round(metrics.render_ms)} ms` : '—';
  } else {
    dom.hudSheet.textContent = '—';
    dom.breadcrumbSheet.hidden = true;
    dom.hudPaths.textContent = '—';
    dom.hudTime.textContent = '—';
  }

  const dims = extractBoxDimensions(state);
  const matParts = [];
  if (dims.hasThickness) matParts.push(`${dims.thickness}mm`);
  if (dims.burn !== null) matParts.push(`burn ${dims.burn}`);
  if (matParts.length > 0) {
    dom.hudMaterial.textContent = matParts.join(' · ');
    dom.hudMaterialChip.hidden = false;
    dom.hudMaterialSep.hidden = false;
  } else {
    dom.hudMaterialChip.hidden = true;
    dom.hudMaterialSep.hidden = true;
  }

  dom.hudSpinner.hidden =
    state.catalogStatus !== Status.LOADING &&
    state.renderStatus !== Status.LOADING &&
    state.schemaStatus !== Status.LOADING;

  const canExport = Boolean(state.renderResult && state.renderResult.svg) && state.exportStatus !== ExportStatus.SAVING;
  dom.exportBtn.disabled = !canExport;
}

function renderToast(toast) {
  dom.toastRegion.textContent = '';
  if (!toast) return;

  const el = document.createElement('div');
  el.className = 'toast';
  el.dataset.tone = toast.tone;

  const dot = document.createElement('span');
  dot.className = 'toast-dot';
  dot.setAttribute('aria-hidden', 'true');

  const text = document.createElement('span');
  text.textContent = toast.message;

  el.append(dot, text);
  dom.toastRegion.appendChild(el);
}

function renderErrorBanner(errorMessage) {
  if (errorMessage) {
    dom.errorMessage.textContent = errorMessage;
    dom.errorBanner.hidden = false;
  } else {
    dom.errorBanner.hidden = true;
  }
}

function syncViewControls(state) {
  dom.stage.dataset.viewMode = state.viewMode;

  for (const btn of dom.viewModeControl.querySelectorAll('.seg-btn')) {
    const active = btn.dataset.viewMode === state.viewMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }

  const isDark = state.backdrop === Backdrop.DARK;
  dom.backdropDarkBtn.classList.toggle('is-active', isDark);
  dom.backdropLightBtn.classList.toggle('is-active', !isDark);

  dom.toggleLabelsBtn.classList.toggle('is-active', state.showLabels);
  dom.toggleLabelsBtn.setAttribute('aria-pressed', String(state.showLabels));

  dom.toggleGridBtn.classList.toggle('is-active', state.showGrid);
  dom.toggleGridBtn.setAttribute('aria-pressed', String(state.showGrid));

  layoutViewer.setBackdrop(state.backdrop);
  layoutViewer.setShowLabels(state.showLabels);
  layoutViewer.setShowGrid(state.showGrid);
  box3dViewer.setBackdrop(state.backdrop);
}

store.subscribe((state, prev, actionType) => {
  if (
    actionType === 'CATALOG_READY' ||
    actionType === 'SET_ACTIVE_GROUP'
  ) {
    renderCategoryPills(state);
  }

  if (
    actionType === 'CATALOG_LOADING' ||
    actionType === 'CATALOG_READY' ||
    actionType === 'CATALOG_ERROR' ||
    actionType === 'SET_SEARCH' ||
    actionType === 'SET_ACTIVE_GROUP' ||
    actionType === 'SELECT_GENERATOR'
  ) {
    renderGeneratorList(state);
  }

  if (actionType === 'SCHEMA_READY' && state.schema) {
    controlsView.renderSchema(state.schema, state.params, state.defaultParams);
    box3dViewer.update(extractBoxDimensions(state));
  }

  if (
    actionType === 'UPDATE_PARAM' ||
    actionType === 'UPDATE_PARAMS_BATCH' ||
    actionType === 'RESET_PARAMS'
  ) {
    controlsView.syncValues(state.params, state.defaultParams);
    box3dViewer.update(extractBoxDimensions(state));
  }

  if (actionType === 'RENDER_READY' && state.renderResult) {
    try {
      layoutViewer.setSvg(state.renderResult.svg, state.renderResult.metrics, state.renderResult.generator_id);
    } catch (err) {
      store.dispatch({
        type: 'RENDER_ERROR',
        error: err instanceof Error ? err.message : 'Unable to display SVG layout.',
      });
    }
  }

  if (
    actionType === 'SET_VIEW_MODE' ||
    actionType === 'SET_BACKDROP' ||
    actionType === 'TOGGLE_LABELS' ||
    actionType === 'TOGGLE_GRID'
  ) {
    syncViewControls(state);
    if (actionType === 'SET_VIEW_MODE') {
      window.requestAnimationFrame(() => {
        if (state.viewMode !== ViewMode.THREE_D) {
          layoutViewer.fitToView();
        }
        if (state.viewMode !== ViewMode.LAYOUT) {
          box3dViewer.requestRedraw();
        }
      });
    }
  }

  if (state.renderError !== prev.renderError) {
    renderErrorBanner(state.renderError);
  }

  if (state.toast !== prev.toast) {
    renderToast(state.toast);
  }

  updateHudAndHeader(state);
});

dom.generatorSearch.addEventListener('input', (event) => {
  store.dispatch({ type: 'SET_SEARCH', query: event.target.value });
});

dom.viewModeControl.addEventListener('click', (event) => {
  const btn = event.target.closest('.seg-btn');
  if (!btn || !btn.dataset.viewMode) return;
  store.dispatch({ type: 'SET_VIEW_MODE', viewMode: btn.dataset.viewMode });
});

dom.exportBtn.addEventListener('click', () => {
  handleExportSvg();
});

dom.errorDismiss.addEventListener('click', () => {
  store.dispatch({ type: 'DISMISS_RENDER_ERROR' });
});

dom.zoomInBtn.addEventListener('click', () => layoutViewer.zoomIn());
dom.zoomOutBtn.addEventListener('click', () => layoutViewer.zoomOut());
dom.zoom100Btn.addEventListener('click', () => layoutViewer.zoomReset100());
dom.zoomFitBtn.addEventListener('click', () => layoutViewer.fitToView());

dom.backdropDarkBtn.addEventListener('click', () => {
  store.dispatch({ type: 'SET_BACKDROP', backdrop: Backdrop.DARK });
});
dom.backdropLightBtn.addEventListener('click', () => {
  store.dispatch({ type: 'SET_BACKDROP', backdrop: Backdrop.LIGHT });
});

dom.toggleLabelsBtn.addEventListener('click', () => {
  store.dispatch({ type: 'TOGGLE_LABELS' });
});
dom.toggleGridBtn.addEventListener('click', () => {
  store.dispatch({ type: 'TOGGLE_GRID' });
});

window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    handleExportSvg();
    return;
  }

  const activeTag = document.activeElement ? document.activeElement.tagName : '';
  const inField = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';
  if (inField) return;

  if (event.key === '/') {
    event.preventDefault();
    dom.generatorSearch.focus();
    dom.generatorSearch.select();
  } else if (event.key === '0') {
    layoutViewer.fitToView();
  }
});

function initPanelResizers(workbenchEl, leftHandleEl, rightHandleEl) {
  if (!workbenchEl || !leftHandleEl || !rightHandleEl) return;

  const STORAGE_KEY = 'boxmaker.panelWidths';
  const LEFT = { default: 270, min: 180, max: 480 };
  const RIGHT = { default: 340, min: 250, max: 560 };
  const RESIZER_TOTAL_PX = 12;
  const MIN_CENTER_PX = 320;
  const KEY_STEP_PX = 16;
  const KEY_STEP_SHIFT_PX = 48;

  function loadSavedWidths() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const left = Number(parsed?.left);
      const right = Number(parsed?.right);
      if (Number.isFinite(left) && Number.isFinite(right)) {
        return { left, right };
      }
    } catch {
    }
    return null;
  }

  function saveWidths(left, right) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ left, right }));
    } catch {
    }
  }

  function getBudget() {
    const totalW = workbenchEl.getBoundingClientRect().width || window.innerWidth;
    return Math.max(0, Math.floor(totalW - RESIZER_TOTAL_PX - MIN_CENTER_PX));
  }

  function clampWidths(nextLeft, nextRight, activeSide = null) {
    const budget = getBudget();
    let left = Math.round(Math.min(LEFT.max, Math.max(LEFT.min, nextLeft)));
    let right = Math.round(Math.min(RIGHT.max, Math.max(RIGHT.min, nextRight)));

    if (left + right > budget) {
      if (activeSide === 'left') {
        left = Math.max(LEFT.min, Math.min(left, budget - right));
        if (left + right > budget) {
          right = Math.max(RIGHT.min, budget - left);
        }
      } else if (activeSide === 'right') {
        right = Math.max(RIGHT.min, Math.min(right, budget - left));
        if (left + right > budget) {
          left = Math.max(LEFT.min, budget - right);
        }
      } else {
        const excess = left + right - budget;
        const leftSlack = Math.max(0, left - LEFT.min);
        const rightSlack = Math.max(0, right - RIGHT.min);
        const totalSlack = leftSlack + rightSlack;
        if (totalSlack > 0) {
          const take = Math.min(excess, totalSlack);
          const takeLeft = Math.round((take * leftSlack) / totalSlack);
          left -= takeLeft;
          right -= take - takeLeft;
        }
      }

      if (left + right > budget && budget > 0) {
        const scale = budget / (left + right);
        left = Math.max(120, Math.floor(left * scale));
        right = Math.max(160, Math.floor(budget - left));
      }
    }

    return { left, right };
  }

  function applyWidths(widths) {
    const budget = getBudget();
    const effectiveLeftMax = Math.max(LEFT.min, Math.min(LEFT.max, budget - widths.right));
    const effectiveRightMax = Math.max(RIGHT.min, Math.min(RIGHT.max, budget - widths.left));

    workbenchEl.style.setProperty('--left-panel-width', `${widths.left}px`);
    workbenchEl.style.setProperty('--right-panel-width', `${widths.right}px`);

    leftHandleEl.setAttribute('aria-valuemin', String(LEFT.min));
    leftHandleEl.setAttribute('aria-valuemax', String(effectiveLeftMax));
    leftHandleEl.setAttribute('aria-valuenow', String(widths.left));

    rightHandleEl.setAttribute('aria-valuemin', String(RIGHT.min));
    rightHandleEl.setAttribute('aria-valuemax', String(effectiveRightMax));
    rightHandleEl.setAttribute('aria-valuenow', String(widths.right));
  }

  let preferred = loadSavedWidths() || { left: LEFT.default, right: RIGHT.default };
  let current = clampWidths(preferred.left, preferred.right);
  applyWidths(current);

  function commitWidths(nextLeft, nextRight, activeSide, persist = true) {
    current = clampWidths(nextLeft, nextRight, activeSide);
    preferred = { ...current };
    applyWidths(current);
    if (persist) {
      saveWidths(current.left, current.right);
    }
  }

  function bindHandle(handleEl, side) {
    let dragging = false;
    let pointerId = null;
    let startX = 0;
    let startWidth = 0;

    handleEl.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = true;
      pointerId = event.pointerId;
      startX = event.clientX;
      startWidth = side === 'left' ? current.left : current.right;
      handleEl.setPointerCapture(event.pointerId);
      handleEl.classList.add('is-dragging');
      document.body.classList.add('is-resizing-panels');
    });

    handleEl.addEventListener('pointermove', (event) => {
      if (!dragging || event.pointerId !== pointerId) return;
      const delta = event.clientX - startX;
      const candidate = side === 'left' ? startWidth + delta : startWidth - delta;
      if (side === 'left') {
        commitWidths(candidate, current.right, 'left', false);
      } else {
        commitWidths(current.left, candidate, 'right', false);
      }
    });

    function finishDrag(event) {
      if (!dragging || event.pointerId !== pointerId) return;
      dragging = false;
      pointerId = null;
      handleEl.classList.remove('is-dragging');
      document.body.classList.remove('is-resizing-panels');
      if (handleEl.hasPointerCapture(event.pointerId)) {
        handleEl.releasePointerCapture(event.pointerId);
      }
      saveWidths(current.left, current.right);
    }

    handleEl.addEventListener('pointerup', finishDrag);
    handleEl.addEventListener('pointercancel', finishDrag);

    handleEl.addEventListener('dblclick', () => {
      if (side === 'left') {
        commitWidths(LEFT.default, current.right, 'left', true);
      } else {
        commitWidths(current.left, RIGHT.default, 'right', true);
      }
    });

    handleEl.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? KEY_STEP_SHIFT_PX : KEY_STEP_PX;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (side === 'left') {
          commitWidths(current.left - step, current.right, 'left', true);
        } else {
          commitWidths(current.left, current.right + step, 'right', true);
        }
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (side === 'left') {
          commitWidths(current.left + step, current.right, 'left', true);
        } else {
          commitWidths(current.left, current.right - step, 'right', true);
        }
      } else if (event.key === 'Home') {
        event.preventDefault();
        if (side === 'left') {
          commitWidths(LEFT.default, current.right, 'left', true);
        } else {
          commitWidths(current.left, RIGHT.default, 'right', true);
        }
      }
    });
  }

  bindHandle(leftHandleEl, 'left');
  bindHandle(rightHandleEl, 'right');

  window.addEventListener('resize', () => {
    current = clampWidths(preferred.left, preferred.right);
    applyWidths(current);
  });
}

function chooseInitialGenerator(generators) {
  const closedBox = generators.find((g) => g.id === 'ClosedBox');
  if (closedBox) return closedBox.id;
  const firstBox = generators.find((g) => g.group === 'Box' && g.has_dimensions);
  if (firstBox) return firstBox.id;
  const firstDimensional = generators.find((g) => g.has_dimensions);
  if (firstDimensional) return firstDimensional.id;
  return generators[0]?.id || null;
}

function initCategoryScroll(pillsEl, leftBtn, rightBtn) {
  if (!pillsEl || !leftBtn || !rightBtn) return () => {};

  function updateButtons() {
    const maxScroll = Math.max(0, pillsEl.scrollWidth - pillsEl.clientWidth);
    leftBtn.hidden = pillsEl.scrollLeft <= 1;
    rightBtn.hidden = maxScroll - pillsEl.scrollLeft <= 1;
  }

  function stepScroll(direction) {
    const step = Math.max(120, Math.round(pillsEl.clientWidth * 0.72));
    pillsEl.scrollBy({ left: direction * step, behavior: 'smooth' });
  }

  leftBtn.addEventListener('click', () => stepScroll(-1));
  rightBtn.addEventListener('click', () => stepScroll(1));

  pillsEl.addEventListener(
    'wheel',
    (event) => {
      if (pillsEl.scrollWidth <= pillsEl.clientWidth) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        pillsEl.scrollLeft += event.deltaY;
      }
    },
    { passive: false }
  );

  pillsEl.addEventListener('scroll', updateButtons, { passive: true });
  const observer = new ResizeObserver(updateButtons);
  observer.observe(pillsEl);
  updateButtons();
  return updateButtons;
}

function updateBootProgress(message) {
  catalogLoadingMessage = message;
  const state = store.getState();
  if (state.catalogStatus === Status.LOADING) {
    const statusEl = dom.generatorList.querySelector('.rail-status');
    if (statusEl) {
      statusEl.textContent = message;
    } else {
      renderGeneratorList(state);
    }
  }
  if (state.schemaStatus === Status.IDLE) {
    controlsView.setLoading(message);
  }
}

async function init() {
  initPanelResizers(dom.workbench, dom.resizerLeft, dom.resizerRight);
  syncCategoryScroll = initCategoryScroll(dom.categoryPills, dom.catScrollLeft, dom.catScrollRight);
  syncViewControls(store.getState());

  onBackendEvent((event) => {
    if (!event) return;
    if (event.mode === 'pyodide') {
      if (event.stage === 'ready') {
        if (dom.backendBadge) {
          dom.backendBadge.textContent = 'WASM';
          dom.backendBadge.title = 'Client-side boxes.py running in WebAssembly (Pyodide)';
          dom.backendBadge.hidden = false;
        }
      } else if (event.message) {
        updateBootProgress(event.message);
      }
    } else if (event.mode === 'http' && dom.backendBadge) {
      dom.backendBadge.hidden = true;
    }
  });

  store.dispatch({ type: 'CATALOG_LOADING' });

  try {
    const catalog = await fetchGenerators();
    store.dispatch({
      type: 'CATALOG_READY',
      groups: catalog.groups,
      generators: catalog.generators,
    });

    const initialId = chooseInitialGenerator(catalog.generators);
    if (initialId) {
      await selectGenerator(initialId);
      const selectedCard = dom.generatorList.querySelector('.gen-card.is-selected');
      if (selectedCard) {
        selectedCard.scrollIntoView({ block: 'nearest' });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach BoxMaker API.';
    store.dispatch({ type: 'CATALOG_ERROR', error: message });
    controlsView.setLoading(message);
    showToast(message, 'error', 5000);
  }
}

init();
