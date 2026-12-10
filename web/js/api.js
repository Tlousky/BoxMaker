const HEALTH_PROBE_TIMEOUT_MS = 1500;

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const backendListeners = new Set();
let lastBackendEvent = null;
let backendPromise = null;
let worker = null;
let nextRequestId = 1;
const pendingRequests = new Map();

function createAbortError() {
  return new DOMException('Aborted', 'AbortError');
}

function emitBackendEvent(mode, stage, message) {
  const event = { mode, stage, message };
  lastBackendEvent = event;
  for (const listener of backendListeners) {
    try {
      listener(event);
    } catch {
    }
  }
}

export function onBackendEvent(listener) {
  if (typeof listener !== 'function') {
    return () => {};
  }
  backendListeners.add(listener);
  if (lastBackendEvent) {
    try {
      listener(lastBackendEvent);
    } catch {
    }
  }
  return () => {
    backendListeners.delete(listener);
  };
}

function raceWithSignal(promise, signal) {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function resetWorkerState(errorMessage) {
  const err = new ApiError(errorMessage || 'WebAssembly worker failed', 500);
  for (const entry of pendingRequests.values()) {
    entry.cleanup();
    entry.reject(err);
  }
  pendingRequests.clear();
  if (worker) {
    worker.terminate();
    worker = null;
  }
  backendPromise = null;
}

function startPyodideWorker() {
  const instance = new Worker(new URL('./pyodide-worker.js', import.meta.url));
  instance.onmessage = (event) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'progress') {
      emitBackendEvent('pyodide', msg.stage, msg.message);
      return;
    }

    const pending = pendingRequests.get(msg.id);
    if (!pending) return;
    pendingRequests.delete(msg.id);
    pending.cleanup();

    if (msg.ok) {
      pending.resolve(msg.data);
    } else {
      pending.reject(new ApiError(msg.detail || 'WebAssembly engine error', Number(msg.status) || 500));
    }
  };

  instance.onerror = (event) => {
    const message = event && event.message ? event.message : 'WebAssembly worker crashed';
    resetWorkerState(message);
  };

  worker = instance;
  return instance;
}

function callWorker(payload, signal) {
  if (signal && signal.aborted) {
    return Promise.reject(createAbortError());
  }
  if (!worker) {
    return Promise.reject(new ApiError('WebAssembly worker is not running', 500));
  }

  const id = nextRequestId;
  nextRequestId += 1;

  return new Promise((resolve, reject) => {
    let onAbort = null;
    const cleanup = () => {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    if (signal) {
      onAbort = () => {
        pendingRequests.delete(id);
        cleanup();
        reject(createAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingRequests.set(id, { resolve, reject, cleanup });
    worker.postMessage({ id, ...payload });
  });
}

async function probeHttpBackend() {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch('./api/health', {
      signal: controller.signal,
      cache: 'no-store',
    });
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !contentType.includes('application/json')) {
      return false;
    }
    const data = await response.json();
    return Boolean(data && data.status === 'ok');
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

async function initBackend() {
  const forced = (new URLSearchParams(window.location.search).get('backend') || '').trim().toLowerCase();

  let mode;
  if (forced === 'pyodide') {
    mode = 'pyodide';
  } else if (forced === 'http') {
    mode = 'http';
  } else {
    const hasHttp = await probeHttpBackend();
    mode = hasHttp ? 'http' : 'pyodide';
  }

  if (mode === 'http') {
    emitBackendEvent('http', 'ready', 'Connected to local BoxMaker API');
    return 'http';
  }

  emitBackendEvent('pyodide', 'boot', 'Starting WebAssembly Python engine…');
  startPyodideWorker();
  const manifestUrl = new URL('../wheels/manifest.json', import.meta.url).href;
  try {
    await callWorker({ type: 'init', manifestUrl });
    return 'pyodide';
  } catch (err) {
    resetWorkerState(err instanceof Error ? err.message : 'Failed to initialize WebAssembly engine');
    throw err;
  }
}

function resolveBackend(signal) {
  if (!backendPromise) {
    backendPromise = initBackend().catch((err) => {
      backendPromise = null;
      throw err;
    });
  }
  return raceWithSignal(backendPromise, signal);
}

async function parseErrorDetail(response) {
  try {
    const body = await response.json();
    if (body && typeof body.detail === 'string' && body.detail.trim()) {
      return body.detail.trim();
    }
  } catch {
  }
  return `Request failed (${response.status} ${response.statusText || 'Error'})`;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new ApiError(detail, response.status);
  }
  return response.json();
}

export async function fetchGenerators(signal) {
  const mode = await resolveBackend(signal);
  const data =
    mode === 'pyodide'
      ? await callWorker({ type: 'list_generators' }, signal)
      : await requestJson('./api/generators', { signal });

  if (!data || !Array.isArray(data.groups) || !Array.isArray(data.generators)) {
    throw new ApiError('Unexpected generator catalog format', 500);
  }
  return {
    groups: data.groups,
    generators: data.generators,
  };
}

export async function fetchGeneratorSchema(id, signal) {
  const mode = await resolveBackend(signal);
  const data =
    mode === 'pyodide'
      ? await callWorker({ type: 'get_schema', generatorId: id }, signal)
      : await requestJson(`./api/generators/${encodeURIComponent(id)}`, { signal });

  if (!data || typeof data.id !== 'string' || !Array.isArray(data.parameter_groups)) {
    throw new ApiError('Unexpected generator schema format', 500);
  }
  return data;
}

export async function renderGenerator(id, params, signal) {
  const mode = await resolveBackend(signal);
  const data =
    mode === 'pyodide'
      ? await callWorker({ type: 'render', generatorId: id, params }, signal)
      : await requestJson(`./api/generators/${encodeURIComponent(id)}/render`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ params }),
          signal,
        });

  if (!data || typeof data.svg !== 'string' || !data.svg.includes('<svg')) {
    throw new ApiError('Backend returned an invalid SVG response', 500);
  }
  return {
    generator_id: data.generator_id || id,
    svg: data.svg,
    metrics: data.metrics || {
      width_mm: 0,
      height_mm: 0,
      path_count: 0,
      group_count: 0,
      render_ms: 0,
    },
    suggested_filename: data.suggested_filename || `${id.toLowerCase()}.svg`,
    cli_command: data.cli_command || '',
  };
}
