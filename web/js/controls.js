import { MATERIAL_PRESETS, getSchemaFieldMap } from './state.js';

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function valuesEqual(a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) < 1e-9;
  }
  return a === b;
}

function getNumericStep(field) {
  if (field.kind === 'int') return 1;
  if (field.name === 'burn') return 0.01;
  if (field.name === 'thickness') return 0.5;
  const def = Number(field.default);
  if (Number.isFinite(def) && Math.abs(def) > 0 && Math.abs(def) < 2) {
    return 0.1;
  }
  return 1;
}

function formatNumberForInput(value) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '';
  }
  return String(value);
}

export function createControlsView({
  formEl,
  presetsBarEl,
  presetsGridEl,
  titleEl,
  descEl,
  resetBtnEl,
  regenBtnEl,
  onParamChange,
  onBatchChange,
  onResetDefaults,
  onRegenerate,
}) {
  const fieldControls = new Map();
  const fieldRows = new Map();
  let activeSchema = null;
  let presetButtons = [];

  resetBtnEl.addEventListener('click', () => onResetDefaults());
  regenBtnEl.addEventListener('click', () => onRegenerate());

  formEl.addEventListener('submit', (event) => {
    event.preventDefault();
    onRegenerate();
  });

  function renderPresets(schema, params) {
    const fieldMap = getSchemaFieldMap(schema);
    const hasThickness = fieldMap.has('thickness');
    const hasBurn = fieldMap.has('burn');

    presetsGridEl.textContent = '';
    presetButtons = [];

    if (!hasThickness && !hasBurn) {
      presetsBarEl.hidden = true;
      return;
    }

    presetsBarEl.hidden = false;
    for (const preset of MATERIAL_PRESETS) {
      const btn = createEl('button', 'preset-btn');
      btn.type = 'button';
      btn.dataset.presetId = preset.id;

      const nameEl = createEl('span', 'preset-name', preset.name);
      const parts = [];
      if (hasThickness) parts.push(`${preset.thickness}mm`);
      if (hasBurn) parts.push(`burn ${preset.burn}`);
      const metaEl = createEl('span', 'preset-meta mono', parts.join(' · '));

      btn.append(nameEl, metaEl);
      btn.addEventListener('click', () => {
        const updates = {};
        if (hasThickness) updates.thickness = preset.thickness;
        if (hasBurn) updates.burn = preset.burn;
        onBatchChange(updates);
      });

      presetsGridEl.appendChild(btn);
      presetButtons.push({ btn, preset, hasThickness, hasBurn });
    }

    syncPresetHighlight(params);
  }

  function syncPresetHighlight(params) {
    for (const item of presetButtons) {
      const thicknessMatch = !item.hasThickness || valuesEqual(Number(params.thickness), item.preset.thickness);
      const burnMatch = !item.hasBurn || valuesEqual(Number(params.burn), item.preset.burn);
      item.btn.classList.toggle('is-active', thicknessMatch && burnMatch);
    }
  }

  function buildFieldRow(field, value, defaultValue) {
    const row = createEl('div', 'field-row');
    row.dataset.fieldName = field.name;
    const isModified = !valuesEqual(value, defaultValue);
    row.classList.toggle('is-modified', isModified);

    const inputId = `param-${field.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

    if (field.kind === 'bool') {
      const toggleRow = createEl('div', 'toggle-row');

      const label = createEl('label', 'field-label');
      label.htmlFor = inputId;
      const dot = createEl('span', 'field-modified-dot');
      label.append(document.createTextNode(field.label || field.name), dot);

      const switchLabel = createEl('label', 'toggle-switch');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = inputId;
      input.checked = Boolean(value);
      const track = createEl('span', 'toggle-track');
      track.appendChild(createEl('span', 'toggle-thumb'));
      switchLabel.append(input, track);

      input.addEventListener('change', () => {
        onParamChange(field.name, input.checked);
      });

      toggleRow.append(label, switchLabel);
      row.appendChild(toggleRow);

      if (field.help) {
        row.appendChild(createEl('p', 'field-help', field.help));
      }

      fieldControls.set(field.name, { kind: 'bool', input });
      fieldRows.set(field.name, row);
      return row;
    }

    const header = createEl('div', 'field-header');
    const label = createEl('label', 'field-label');
    label.htmlFor = inputId;
    const dot = createEl('span', 'field-modified-dot');
    label.append(document.createTextNode(field.label || field.name), dot);
    header.appendChild(label);
    row.appendChild(header);

    const controlWrap = createEl('div', 'field-control-wrap');

    if (field.kind === 'choice' && Array.isArray(field.choices) && field.choices.length > 0) {
      const select = createEl('select', 'field-select');
      select.id = inputId;
      for (const choice of field.choices) {
        const option = document.createElement('option');
        option.value = String(choice.value);
        option.textContent = choice.label || String(choice.value);
        select.appendChild(option);
      }
      select.value = String(value ?? '');
      select.addEventListener('change', () => {
        onParamChange(field.name, select.value);
      });
      controlWrap.appendChild(select);
      fieldControls.set(field.name, { kind: 'choice', input: select });
    } else if (field.kind === 'float' || field.kind === 'int') {
      const input = createEl('input', 'field-input is-number');
      input.type = 'number';
      input.id = inputId;
      input.step = 'any';
      input.value = formatNumberForInput(value);
      if (field.unit) {
        input.classList.add('has-unit');
      }

      const baseStep = getNumericStep(field);
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const current = Number.parseFloat(input.value);
        const start = Number.isFinite(current) ? current : Number(field.default) || 0;
        const delta = baseStep * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
        const next = field.kind === 'int'
          ? Math.round(start + delta)
          : Number((start + delta).toFixed(4));
        input.value = String(next);
        onParamChange(field.name, next);
      });

      input.addEventListener('input', () => {
        const raw = input.value.trim();
        if (raw === '' || raw === '-' || raw === '.') return;
        const parsed = field.kind === 'int' ? Number.parseInt(raw, 10) : Number.parseFloat(raw);
        if (Number.isFinite(parsed)) {
          onParamChange(field.name, parsed);
        }
      });

      controlWrap.appendChild(input);
      if (field.unit) {
        controlWrap.appendChild(createEl('span', 'field-unit', field.unit));
      }
      fieldControls.set(field.name, { kind: field.kind, input });
    } else if (field.kind === 'textarea') {
      const textarea = createEl('textarea', 'field-textarea mono');
      textarea.id = inputId;
      textarea.name = field.name;
      textarea.rows = 6;
      textarea.spellcheck = false;
      textarea.dataset.fieldName = field.name;
      textarea.dataset.fieldKind = 'textarea';
      textarea.value = value === null || value === undefined ? '' : String(value);
      textarea.addEventListener('input', () => {
        onParamChange(field.name, textarea.value);
      });
      controlWrap.appendChild(textarea);
      fieldControls.set(field.name, { kind: 'textarea', input: textarea });
    } else {
      const input = createEl('input', 'field-input');
      input.type = 'text';
      input.id = inputId;
      input.name = field.name;
      input.dataset.fieldName = field.name;
      input.dataset.fieldKind = 'string';
      input.value = value === null || value === undefined ? '' : String(value);
      input.addEventListener('input', () => {
        onParamChange(field.name, input.value);
      });
      controlWrap.appendChild(input);
      fieldControls.set(field.name, { kind: 'string', input });
    }

    row.appendChild(controlWrap);

    if (field.help) {
      row.appendChild(createEl('p', 'field-help', field.help));
    }

    fieldRows.set(field.name, row);
    return row;
  }

  function buildChevronSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('param-chevron');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4 2.5L8 6L4 9.5');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  return {
    setLoading(message) {
      activeSchema = null;
      fieldControls.clear();
      fieldRows.clear();
      presetsBarEl.hidden = true;
      resetBtnEl.disabled = true;
      regenBtnEl.disabled = true;
      formEl.textContent = '';
      formEl.appendChild(createEl('div', 'inspector-loading', message || 'Loading parameters…'));
    },

    renderSchema(schema, params, defaultParams) {
      activeSchema = schema;
      fieldControls.clear();
      fieldRows.clear();

      titleEl.textContent = schema.name || schema.id;
      descEl.textContent = schema.description || schema.long_description || 'Configure box dimensions and laser settings.';
      resetBtnEl.disabled = false;
      regenBtnEl.disabled = false;

      renderPresets(schema, params);

      formEl.textContent = '';
      const fragment = document.createDocumentFragment();

      for (const group of schema.parameter_groups || []) {
        if (!Array.isArray(group.fields) || group.fields.length === 0) continue;

        const details = createEl('details', 'param-group');
        details.open = !group.collapsed_by_default;

        const summary = createEl('summary', 'param-group-summary');
        const titleWrap = createEl('span', 'param-group-title-wrap');
        titleWrap.append(buildChevronSvg(), createEl('span', 'param-group-title', group.title));
        const count = createEl('span', 'param-group-count mono', String(group.fields.length));
        summary.append(titleWrap, count);
        details.appendChild(summary);

        const body = createEl('div', 'param-group-body');
        for (const field of group.fields) {
          body.appendChild(buildFieldRow(field, params[field.name], defaultParams[field.name]));
        }
        details.appendChild(body);
        fragment.appendChild(details);
      }

      formEl.appendChild(fragment);
    },

    syncValues(params, defaultParams) {
      if (!activeSchema) return;

      for (const [name, entry] of fieldControls) {
        const value = params[name];
        const row = fieldRows.get(name);
        if (row) {
          row.classList.toggle('is-modified', !valuesEqual(value, defaultParams[name]));
        }

        if (document.activeElement === entry.input) continue;

        if (entry.kind === 'bool') {
          entry.input.checked = Boolean(value);
        } else if (entry.kind === 'choice') {
          entry.input.value = String(value ?? '');
        } else if (entry.kind === 'float' || entry.kind === 'int') {
          entry.input.value = formatNumberForInput(value);
        } else {
          entry.input.value = value === null || value === undefined ? '' : String(value);
        }
      }

      syncPresetHighlight(params);
    },
  };
}
