function normalizeSvgFilename(suggestedName) {
  const trimmed = typeof suggestedName === 'string' ? suggestedName.trim() : '';
  if (!trimmed) {
    return 'boxmaker-layout.svg';
  }
  return trimmed.toLowerCase().endsWith('.svg') ? trimmed : `${trimmed}.svg`;
}

function triggerDownloadFallback(svgText, filename) {
  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { outcome: 'saved', filename, method: 'download-fallback' };
}

export async function exportSvgFile(svgText, suggestedName) {
  if (typeof svgText !== 'string' || !svgText.trim()) {
    throw new Error('No SVG layout is ready to export.');
  }

  const filename = normalizeSvgFilename(suggestedName);

  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [
          {
            description: 'SVG Laser Cut Layout',
            accept: { 'image/svg+xml': ['.svg'] },
          },
        ],
      });

      const writable = await handle.createWritable();
      try {
        await writable.write(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
      } finally {
        await writable.close();
      }

      return {
        outcome: 'saved',
        filename: handle.name || filename,
        method: 'native-picker',
      };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { outcome: 'cancelled', method: 'native-picker' };
      }
      if (!err || err.name !== 'SecurityError') {
        throw err;
      }
    }
  }

  return triggerDownloadFallback(svgText, filename);
}
