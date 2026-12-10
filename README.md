# BoxMaker

BoxMaker is a web application that wraps `boxes.py` to configure laser-cut box designs, display 3D box previews and 2D laser-cut SVG layouts, and export SVG files through the operating system Save dialog.

Use the hosted static build at https://tlousky.github.io/BoxMaker/ (runs `boxes.py` client-side in WebAssembly via Pyodide) or run one local Python FastAPI process on `http://127.0.0.1:8000` with zero frontend build tools. The catalog exposes 184 templates: 183 web-enabled upstream `boxes.py` generators and one custom `DividerBox` generator.

## Features

- Search and filter 184 laser-cut generators across 11 categories, with `Custom Boxes` listed first.
- Edit dimensions, edge joinery, multiline layout grids, and one-click material presets (`3mm Plywood`, `3mm Acrylic`, `4mm Birch`, `6mm MDF`) with 220 ms debounced live rendering.
- Inspect designs in **Laser Layout**, **Split**, or **3D Box** mode with pan and zoom, orbitable 3D divider and lid previews, and **Dark Blueprint** or **Light Sheet** backdrops.
- Resize the left library rail and right parameter inspector by dragging the vertical handles (`col-resize`), with double-click reset and `localStorage` persistence.
- Export unmodified `boxes.py` SVG files via **Export SVG** or `Ctrl+S` (`Cmd+S` on macOS) using the browser File System Access API (`window.showSaveFilePicker`), with an automatic Blob download fallback on browsers that do not implement it.

## Prerequisites

- Python 3.11 or newer.
- Git (required by `pip` to install `boxes` from `https://github.com/florianfesti/boxes.git`).
- A Chromium browser (Chrome, Edge, or Brave) for the native operating system Save dialog on `http://127.0.0.1:8000`. Firefox and Safari work with the built-in download fallback.
- Optional: Node.js 18 or newer if you want to run JavaScript ES module syntax checks.

## Install and run

Clone the repository and enter the project directory before choosing your platform steps below.

```bash
git clone https://github.com/Tlousky/BoxMaker.git
cd BoxMaker
```

### macOS and Linux

1. Create a local virtual environment and install BoxMaker with development dependencies.

	```bash
	python3 -m venv .venv
	.venv/bin/pip install -e ".[dev]"
	```

	On Debian or Ubuntu systems where `python3-venv` is installed without `pip`, bootstrap `pip` inside `.venv` first:

	```bash
	python3 -m venv --without-pip .venv
	curl -fsSL https://bootstrap.pypa.io/get-pip.py -o /tmp/get-pip.py
	.venv/bin/python /tmp/get-pip.py
	rm -f /tmp/get-pip.py
	.venv/bin/pip install -e ".[dev]"
	```

2. Start the server.

	```bash
	.venv/bin/boxmaker
	```

3. Open `http://127.0.0.1:8000` in your browser.

### Windows (PowerShell)

1. Create a local virtual environment and install BoxMaker with development dependencies.

	```powershell
	py -3.11 -m venv .venv
	.\.venv\Scripts\pip install -e ".[dev]"
	```

2. Start the server.

	```powershell
	.\.venv\Scripts\boxmaker
	```

3. Open `http://127.0.0.1:8000` in your browser.

### Custom host or port

Run Uvicorn directly if port `8000` is already in use.

```bash
# macOS and Linux
.venv/bin/uvicorn boxmaker.server:app --host 127.0.0.1 --port 8080
```

```powershell
# Windows PowerShell
.\.venv\Scripts\uvicorn boxmaker.server:app --host 127.0.0.1 --port 8080
```

## Repository map

| Path | Role |
| :--- | :--- |
| `boxmaker/models.py` | Pydantic v2 schemas for generator catalogs, parameter fields, SVG metrics, and render results. |
| `boxmaker/engine.py` | Pure `boxes.py` adapter, generator registry, schema classifier, and in-memory SVG renderer. Has no FastAPI imports. |
| `boxmaker/custom_boxes.py` | Custom `DividerBox` generator built on `boxes.generators._TopEdge`, `SlottedEdge`, and `boxes.lids`. |
| `boxmaker/server.py` | Thin FastAPI application exposing `/api/*`, mapping domain exceptions to HTTP status codes, and serving `web/`. |
| `web/index.html` | Single-page 3-column workbench markup with resizable panel separators and zero inline scripts. |
| `web/styles.css` | Precision CAD theme, responsive panel resizer styles, and display-only Dark Blueprint SVG stroke styling. |
| `web/js/state.js` | Reducer-driven state store, explicit status enums, material presets, and pure selectors. |
| `web/js/api.js` | Dual-mode transport boundary that uses local FastAPI when `./api/health` responds and falls back to the Pyodide Web Worker on static hosts (supports `?backend=pyodide` or `?backend=http`). |
| `web/js/pyodide-worker.js` | Classic Web Worker that boots Pyodide `v0.27.5`, unpacks the bundled pure-Python wheels in parallel, and executes `boxmaker.engine` in-browser. |
| `scripts/build_pages.py` | Deterministic static GitHub Pages builder that copies `web/` and bundles the 9 pure-Python wheels plus `wheels/manifest.json` into `dist/`. |
| `.github/workflows/deploy-pages.yml` | GitHub Actions workflow that runs `scripts/build_pages.py` and deploys `dist/` to GitHub Pages on every push to `main`. |
| `web/js/controls.js` | Dynamic accordion form renderer supporting `float`, `int`, `bool`, `choice`, `string`, and `textarea` fields. |
| `web/js/viewer.js` | Interactive 2D SVG pan-and-zoom viewer and zero-dependency Canvas 3D box, divider, and lid viewer. |
| `web/js/export.js` | Native Save File Picker (`showSaveFilePicker`) exporter with `AbortError` handling and Blob download fallback. |
| `web/js/app.js` | Application bootstrap, debounced rendering, panel drag resizers, keyboard shortcuts, and toast notifications. |
| `tests/test_engine_and_api.py` | Core API, schema, error handling, and static mount behavior tests (12 tests). |
| `tests/test_parametric_verification.py` | Parametric verification across all 184 templates plus `DividerBox` Cartesian and monotonicity invariants (338 tests). |

## HTTP API reference

All endpoints are served from the same origin as the web UI (`http://127.0.0.1:8000` by default).

| Method | Endpoint | Response |
| :--- | :--- | :--- |
| `GET` | `/api/health` | `{"status": "ok", "generator_count": 184}` |
| `GET` | `/api/generators` | `GeneratorCatalog` with ordered `groups` and all `generators`. |
| `GET` | `/api/generators/{generator_id}` | `GeneratorSchema` with grouped parameter definitions and defaults. |
| `POST` | `/api/generators/{generator_id}/render` | Accepts `{"params": {...}}` and returns `RenderResult` (`svg`, `metrics`, `suggested_filename`, `cli_command`). |
| `POST` | `/api/generators/{generator_id}/svg` | Accepts `{"params": {...}}` and returns raw `image/svg+xml` with a `Content-Disposition` filename header. |

Error mapping:

- `400` when a parameter key is unknown, a choice is invalid, or a numeric bound fails validation (`InvalidParameterError`).
- `404` when `generator_id` is not registered (`GeneratorNotFoundError`).
- `422` when `boxes.py` fails to generate valid geometry for the supplied parameters (`RenderError`).

## Custom `DividerBox` generator

`DividerBox` lives in `boxmaker/custom_boxes.py` and appears under **Custom Boxes**.

- **Dimensions**: `x`, `y`, `h` (in mm), and `outside` (toggle between outside and inner measurements).
- **Dividers**: `dividers_x` (0 to 20), `dividers_y` (0 to 20), and `divider_height_ratio` (0.2 to 1.0) with half-depth interlocking cross-lap slots.
- **Joints**: `joint_type` supports `finger`, `dovetail`, and `straight`.
- **Lids**: `add_lid` toggles lid generation, and `lid_type` selects `flat`, `hinged`, `sliding`, `chest`, `overthetop`, `ontop`, `flatbrim`, or `flatfang`.

To add another custom generator, subclass `boxes.Boxes` (or `boxes.generators._TopEdge`) in `boxmaker/custom_boxes.py`, define `ui_group = "Custom"` and `webinterface = True`, and append the class to `_CUSTOM_GENERATORS` in `boxmaker/engine.py`.

## Verification commands

Run these checks after modifying code. Counts below match `HEAD` (350 pytest tests across 184 templates).

### Fast backend tests (about 1.5 seconds)

```bash
# macOS and Linux
.venv/bin/pytest tests/test_engine_and_api.py -v
```

```powershell
# Windows PowerShell
.\.venv\Scripts\pytest tests/test_engine_and_api.py -v
```

### Full parametric verification suite (350 tests, about 60 seconds)

Verifies every registered template for schema soundness, `{}` and default SVG rendering, well-formed XML, finite positive `viewBox` and mm dimensions, non-zero path counts, zero `NaN` or `Inf` path coordinates, safe `.svg` filenames, and zero stray files on disk. Also verifies the `DividerBox` Cartesian parameter matrix, geometric monotonicity, and boundary rejections.

```bash
# macOS and Linux
.venv/bin/pytest -q
```

```powershell
# Windows PowerShell
.\.venv\Scripts\pytest -q
```

### Static GitHub Pages build

Build the self-contained static bundle (including all 9 pure-Python wheels in `dist/wheels/`):

```bash
# macOS and Linux
.venv/bin/python scripts/build_pages.py --out dist
```

```powershell
# Windows PowerShell
.\.venv\Scripts\python scripts/build_pages.py --out dist
```

### Frontend ES module syntax check

```bash
# macOS and Linux
node --check web/js/pyodide-worker.js
for f in web/js/api.js web/js/app.js web/js/controls.js web/js/export.js web/js/state.js web/js/viewer.js; do node --input-type=module --check < "$f"; done
```

```powershell
# Windows PowerShell
node --check web\js\pyodide-worker.js
@("api.js","app.js","controls.js","export.js","state.js","viewer.js") | ForEach-Object { Get-Content "web\js\$_" -Raw | node --input-type=module --check }
```

### Live API smoke check

Start the server first, then run:

```bash
curl -sf http://127.0.0.1:8000/api/health
curl -sf -X POST http://127.0.0.1:8000/api/generators/DividerBox/render \
  -H "Content-Type: application/json" \
  -d '{"params":{"x":180,"y":120,"h":70,"dividers_x":2,"dividers_y":1,"joint_type":"finger","add_lid":true,"lid_type":"flat"}}'
```

## Guide for coding agents

Follow these repository invariants when editing BoxMaker:

1. **Keep `boxmaker/engine.py` framework-free.** Do not import FastAPI or Starlette in `engine.py` or `custom_boxes.py`. Map domain exceptions to HTTP responses only in `boxmaker/server.py`.
2. **Keep `boxes.Boxes.UI = "web"` and filter `webinterface = True`.** Upstream `boxes.py` relies on `UI == "web"` to switch CLI file arguments to web text inputs and marks non-SVG helper classes with `webinterface = False`.
3. **Never write temporary files during rendering.** Keep `boxes.py` SVG generation strictly in memory (`box.close()` returns a `BytesIO` stream).
4. **Never mutate exported SVG text.** Apply Dark Blueprint stroke remapping and `vector-effect: non-scaling-stroke` only through CSS in `web/styles.css`. `export.js` must write the exact `result.svg` returned by the API.
5. **Keep `web/` zero-build.** Use standard browser ES modules under `web/js/` with no bundler, no `package.json`, and no external runtime JavaScript dependencies.
6. **Keep state and geometry declarative.** Add new UI state through the reducer in `web/js/state.js`, keep multiline parameters mapped to `kind = "textarea"`, and keep `DividerBox` joint and lid options in dispatch tables rather than scattered conditionals.
7. **Re-run parametric verification before committing.** Run `.venv/bin/pytest -q` (or `.\.venv\Scripts\pytest -q` on Windows) whenever you change `boxmaker/` or add a generator, and check `web/js/*.js` syntax whenever you change frontend modules.
