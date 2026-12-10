export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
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
  const data = await requestJson('/api/generators', { signal });
  if (!data || !Array.isArray(data.groups) || !Array.isArray(data.generators)) {
    throw new ApiError('Unexpected generator catalog format', 500);
  }
  return {
    groups: data.groups,
    generators: data.generators,
  };
}

export async function fetchGeneratorSchema(id, signal) {
  const data = await requestJson(`/api/generators/${encodeURIComponent(id)}`, { signal });
  if (!data || typeof data.id !== 'string' || !Array.isArray(data.parameter_groups)) {
    throw new ApiError('Unexpected generator schema format', 500);
  }
  return data;
}

export async function renderGenerator(id, params, signal) {
  const data = await requestJson(`/api/generators/${encodeURIComponent(id)}/render`, {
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
