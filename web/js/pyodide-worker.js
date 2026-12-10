'use strict';

let pyodide = null;
let initialized = false;
let initFailure = null;
let queue = Promise.resolve();

const PYTHON_BRIDGE_CODE = `
import json
import boxmaker.engine as _bm_engine


def _bm_wrap(fn):
    try:
        payload_json = fn()
        return '{"ok":true,"data":' + payload_json + '}'
    except _bm_engine.GeneratorNotFoundError as exc:
        return json.dumps({"ok": False, "status": 404, "detail": str(exc)})
    except _bm_engine.InvalidParameterError as exc:
        return json.dumps({"ok": False, "status": 400, "detail": str(exc)})
    except _bm_engine.RenderError as exc:
        return json.dumps({"ok": False, "status": 422, "detail": str(exc)})
    except Exception as exc:
        return json.dumps({"ok": False, "status": 500, "detail": str(exc)})


def _bm_list_generators():
    return _bm_wrap(lambda: _bm_engine.list_generators().model_dump_json())


def _bm_get_schema(generator_id):
    return _bm_wrap(lambda: _bm_engine.get_generator_schema(generator_id).model_dump_json())


def _bm_render(generator_id, params_json):
    return _bm_wrap(lambda: _bm_engine.render_svg(generator_id, json.loads(params_json)).model_dump_json())
`;

function postProgress(stage, message) {
  self.postMessage({ type: 'progress', stage, message });
}

function normalizeError(err) {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return String(err || 'WebAssembly engine error');
}

function parseBridgeResponse(rawJson) {
  const parsed = JSON.parse(rawJson);
  if (parsed && parsed.ok) {
    return { ok: true, data: parsed.data };
  }
  return {
    ok: false,
    status: Number(parsed?.status) || 500,
    detail: String(parsed?.detail || 'WebAssembly engine error'),
  };
}

function invokePythonBridge(expr, bindings) {
  const keys = bindings ? Object.keys(bindings) : [];
  for (const key of keys) {
    pyodide.globals.set(key, bindings[key]);
  }
  try {
    return pyodide.runPython(expr);
  } finally {
    for (const key of keys) {
      pyodide.globals.delete(key);
    }
  }
}

async function initEngine(manifestUrl) {
  if (initialized) {
    return { ready: true };
  }

  initFailure = null;

  try {
    postProgress('manifest', 'Loading WebAssembly manifest…');
    const manifestResponse = await fetch(manifestUrl, { cache: 'no-store' });
    if (!manifestResponse.ok) {
      throw new Error(`Failed to load WebAssembly manifest (${manifestResponse.status})`);
    }
    const manifest = await manifestResponse.json();
    if (
      !manifest ||
      typeof manifest.pyodideIndexUrl !== 'string' ||
      !Array.isArray(manifest.pyodidePackages) ||
      !Array.isArray(manifest.wheels)
    ) {
      throw new Error('Invalid WebAssembly manifest format');
    }

    const indexUrl = manifest.pyodideIndexUrl.endsWith('/')
      ? manifest.pyodideIndexUrl
      : `${manifest.pyodideIndexUrl}/`;

    postProgress('runtime', 'Downloading Python WebAssembly runtime…');
    self.importScripts(`${indexUrl}pyodide.js`);
    if (typeof self.loadPyodide !== 'function') {
      throw new Error('Pyodide runtime failed to initialize');
    }
    pyodide = await self.loadPyodide({ indexURL: indexUrl });

    postProgress('packages', 'Loading geometry packages (numpy, shapely, pillow)…');
    if (manifest.pyodidePackages.length > 0) {
      await pyodide.loadPackage(manifest.pyodidePackages);
    }

    postProgress('wheels', 'Installing boxes.py and DividerBox…');
    const wheelsBaseUrl = new URL('./', manifestUrl).href;
    const wheelUrls = manifest.wheels.map((filename) => new URL(filename, wheelsBaseUrl).href);
    if (wheelUrls.length > 0) {
      const wheelBuffers = await Promise.all(
        wheelUrls.map(async (url) => {
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error(`Failed to fetch wheel ${url} (${response.status})`);
          }
          return new Uint8Array(await response.arrayBuffer());
        })
      );
      const sitePackages = pyodide.runPython('import site; site.getsitepackages()[0]');
      for (const buffer of wheelBuffers) {
        pyodide.unpackArchive(buffer, 'zip', { extractDir: sitePackages });
      }
      pyodide.runPython('import importlib; importlib.invalidate_caches()');
    }

    postProgress('catalog', 'Indexing box generator catalog…');
    pyodide.runPython(PYTHON_BRIDGE_CODE);
    const warmup = parseBridgeResponse(pyodide.runPython('_bm_list_generators()'));
    if (!warmup.ok) {
      throw new Error(warmup.detail);
    }

    initialized = true;
    postProgress('ready', 'WebAssembly engine ready');
    return { ready: true };
  } catch (err) {
    initFailure = normalizeError(err);
    throw err;
  }
}

async function handleMessage(message) {
  if (!message || typeof message.id === 'undefined') {
    return;
  }
  const { id, type } = message;

  try {
    if (type === 'init') {
      const data = await initEngine(message.manifestUrl);
      self.postMessage({ id, ok: true, data });
      return;
    }

    if (!initialized || !pyodide) {
      self.postMessage({
        id,
        ok: false,
        status: 500,
        detail: initFailure || 'WebAssembly engine is not initialized',
      });
      return;
    }

    if (type === 'list_generators') {
      const raw = invokePythonBridge('_bm_list_generators()');
      self.postMessage({ id, ...parseBridgeResponse(raw) });
      return;
    }

    if (type === 'get_schema') {
      const raw = invokePythonBridge('_bm_get_schema(_bm_arg_id)', {
        _bm_arg_id: String(message.generatorId || ''),
      });
      self.postMessage({ id, ...parseBridgeResponse(raw) });
      return;
    }

    if (type === 'render') {
      const raw = invokePythonBridge('_bm_render(_bm_arg_id, _bm_arg_params)', {
        _bm_arg_id: String(message.generatorId || ''),
        _bm_arg_params: JSON.stringify(message.params || {}),
      });
      self.postMessage({ id, ...parseBridgeResponse(raw) });
      return;
    }

    self.postMessage({
      id,
      ok: false,
      status: 400,
      detail: `Unknown worker message type: ${String(type)}`,
    });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      status: 500,
      detail: normalizeError(err),
    });
  }
}

self.onmessage = (event) => {
  queue = queue.then(() => handleMessage(event.data));
};
