export const Status = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  ERROR: 'error',
});

export const ViewMode = Object.freeze({
  LAYOUT: 'layout',
  SPLIT: 'split',
  THREE_D: '3d',
});

export const Backdrop = Object.freeze({
  DARK: 'dark',
  LIGHT: 'light',
});

export const ExportStatus = Object.freeze({
  IDLE: 'idle',
  SAVING: 'saving',
  SAVED: 'saved',
  CANCELLED: 'cancelled',
  ERROR: 'error',
});

export const MATERIAL_PRESETS = Object.freeze([
  Object.freeze({ id: 'plywood-3', name: '3mm Plywood', thickness: 3.0, burn: 0.1 }),
  Object.freeze({ id: 'acrylic-3', name: '3mm Acrylic', thickness: 3.0, burn: 0.15 }),
  Object.freeze({ id: 'birch-4', name: '4mm Birch', thickness: 4.0, burn: 0.12 }),
  Object.freeze({ id: 'mdf-6', name: '6mm MDF', thickness: 6.0, burn: 0.18 }),
]);

export function extractDefaultParams(schema) {
  const defaults = {};
  if (!schema || !Array.isArray(schema.parameter_groups)) {
    return defaults;
  }
  for (const group of schema.parameter_groups) {
    if (!Array.isArray(group.fields)) continue;
    for (const field of group.fields) {
      defaults[field.name] = field.default;
    }
  }
  return defaults;
}

export function selectFilteredGenerators(state) {
  const query = state.searchQuery.trim().toLowerCase();
  const group = state.activeGroup;
  return state.generators.filter((gen) => {
    if (group !== 'all' && gen.group !== group) {
      return false;
    }
    if (!query) {
      return true;
    }
    return (
      gen.name.toLowerCase().includes(query) ||
      gen.id.toLowerCase().includes(query) ||
      (gen.description && gen.description.toLowerCase().includes(query)) ||
      (gen.group_title && gen.group_title.toLowerCase().includes(query))
    );
  });
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toNonNegativeInt(value) {
  const n = toFiniteNumber(value);
  if (n === null || n <= 0) return 0;
  return Math.floor(n);
}

export function extractBoxDimensions(state) {
  const { schema, params } = state;
  const x = toFiniteNumber(params.x);
  const y = toFiniteNumber(params.y);
  const h = toFiniteNumber(params.h);
  const thickness = toFiniteNumber(params.thickness);
  const burn = toFiniteNumber(params.burn);
  const outside = Boolean(params.outside);
  const dividersX = toNonNegativeInt(params.dividers_x);
  const dividersY = toNonNegativeInt(params.dividers_y);
  const rawDividerRatio = toFiniteNumber(params.divider_height_ratio);
  const dividerHeightRatio = rawDividerRatio === null
    ? 1.0
    : Math.min(1.0, Math.max(0.2, rawDividerRatio));
  const addLid = 'add_lid' in params && Boolean(params.add_lid);
  const lidType = typeof params.lid_type === 'string' ? params.lid_type.trim() : '';

  const hasValidDims =
    Boolean(schema && schema.has_dimensions) &&
    x !== null && x > 0 &&
    y !== null && y > 0 &&
    h !== null && h > 0;

  return {
    available: hasValidDims,
    x: hasValidDims ? x : null,
    y: hasValidDims ? y : null,
    h: hasValidDims ? h : null,
    thickness: thickness !== null && thickness > 0 ? thickness : 3.0,
    hasThickness: 'thickness' in params && thickness !== null,
    burn: burn !== null && burn >= 0 ? burn : null,
    outside,
    dividersX,
    dividersY,
    dividerHeightRatio,
    addLid,
    lidType,
  };
}

export function getSchemaFieldMap(schema) {
  const map = new Map();
  if (!schema || !Array.isArray(schema.parameter_groups)) {
    return map;
  }
  for (const group of schema.parameter_groups) {
    if (!Array.isArray(group.fields)) continue;
    for (const field of group.fields) {
      map.set(field.name, field);
    }
  }
  return map;
}

function createInitialState() {
  return {
    catalogStatus: Status.IDLE,
    catalogError: null,
    groups: [],
    generators: [],
    searchQuery: '',
    activeGroup: 'all',

    selectedGeneratorId: null,
    schemaStatus: Status.IDLE,
    schemaError: null,
    schema: null,
    params: {},
    defaultParams: {},

    renderStatus: Status.IDLE,
    renderError: null,
    renderResult: null,

    viewMode: ViewMode.SPLIT,
    backdrop: Backdrop.DARK,
    showLabels: true,
    showGrid: true,

    exportStatus: ExportStatus.IDLE,
    toast: null,
  };
}

function reduce(state, action) {
  switch (action.type) {
    case 'CATALOG_LOADING':
      return { ...state, catalogStatus: Status.LOADING, catalogError: null };

    case 'CATALOG_READY':
      return {
        ...state,
        catalogStatus: Status.READY,
        catalogError: null,
        groups: action.groups,
        generators: action.generators,
      };

    case 'CATALOG_ERROR':
      return { ...state, catalogStatus: Status.ERROR, catalogError: action.error };

    case 'SET_SEARCH':
      return { ...state, searchQuery: action.query };

    case 'SET_ACTIVE_GROUP':
      return { ...state, activeGroup: action.group };

    case 'SELECT_GENERATOR':
      return {
        ...state,
        selectedGeneratorId: action.id,
        schemaStatus: Status.LOADING,
        schemaError: null,
        renderError: null,
      };

    case 'SCHEMA_READY': {
      const defaults = extractDefaultParams(action.schema);
      return {
        ...state,
        schemaStatus: Status.READY,
        schemaError: null,
        schema: action.schema,
        defaultParams: defaults,
        params: { ...defaults },
        renderError: null,
      };
    }

    case 'SCHEMA_ERROR':
      return { ...state, schemaStatus: Status.ERROR, schemaError: action.error };

    case 'UPDATE_PARAM':
      return {
        ...state,
        params: { ...state.params, [action.name]: action.value },
      };

    case 'UPDATE_PARAMS_BATCH':
      return {
        ...state,
        params: { ...state.params, ...action.updates },
      };

    case 'RESET_PARAMS':
      return {
        ...state,
        params: { ...state.defaultParams },
      };

    case 'RENDER_LOADING':
      return {
        ...state,
        renderStatus: Status.LOADING,
        renderError: null,
      };

    case 'RENDER_READY':
      return {
        ...state,
        renderStatus: Status.READY,
        renderError: null,
        renderResult: action.result,
      };

    case 'RENDER_ERROR':
      return {
        ...state,
        renderStatus: Status.ERROR,
        renderError: action.error,
      };

    case 'DISMISS_RENDER_ERROR':
      return { ...state, renderError: null };

    case 'SET_VIEW_MODE':
      return { ...state, viewMode: action.viewMode };

    case 'SET_BACKDROP':
      return { ...state, backdrop: action.backdrop };

    case 'TOGGLE_LABELS':
      return { ...state, showLabels: !state.showLabels };

    case 'TOGGLE_GRID':
      return { ...state, showGrid: !state.showGrid };

    case 'SET_EXPORT_STATUS':
      return { ...state, exportStatus: action.status };

    case 'SET_TOAST':
      return { ...state, toast: action.toast };

    default:
      return state;
  }
}

export function createStore() {
  let state = createInitialState();
  const listeners = new Set();

  return {
    getState() {
      return state;
    },
    dispatch(action) {
      const prev = state;
      const next = reduce(prev, action);
      if (next === prev) {
        return state;
      }
      state = next;
      for (const listener of listeners) {
        listener(state, prev, action.type);
      }
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
