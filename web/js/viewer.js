import { Backdrop } from './state.js';

const PX_PER_MM = 96 / 25.4;
const MIN_ZOOM = 0.12;
const MAX_ZOOM = 24;

function parseSvgLengthToMm(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^([+-]?\d*\.?\d+)\s*(mm|cm|in|px|pt)?$/i);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] || 'mm').toLowerCase();
  if (unit === 'mm') return value;
  if (unit === 'cm') return value * 10;
  if (unit === 'in') return value * 25.4;
  if (unit === 'pt') return (value * 25.4) / 72;
  if (unit === 'px') return value / PX_PER_MM;
  return value;
}

function extractSvgDimensions(svgEl, metrics) {
  const viewBoxAttr = svgEl.getAttribute('viewBox');
  if (viewBoxAttr) {
    const parts = viewBoxAttr.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      return {
        viewBox: `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}`,
        widthMm: parseSvgLengthToMm(svgEl.getAttribute('width')) || metrics?.width_mm || parts[2],
        heightMm: parseSvgLengthToMm(svgEl.getAttribute('height')) || metrics?.height_mm || parts[3],
      };
    }
  }

  const widthMm = parseSvgLengthToMm(svgEl.getAttribute('width')) || metrics?.width_mm || 200;
  const heightMm = parseSvgLengthToMm(svgEl.getAttribute('height')) || metrics?.height_mm || 200;
  return {
    viewBox: `0 0 ${widthMm} ${heightMm}`,
    widthMm,
    heightMm,
  };
}

export function createLayoutViewer({
  paneEl,
  viewportEl,
  stageEl,
  sheetEl,
  emptyEl,
  onZoomChange,
}) {
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let contentWidth = 0;
  let contentHeight = 0;
  let hasContent = false;
  let userTransformed = false;
  let lastGeneratorId = null;

  let dragging = false;
  let dragPointerId = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartTx = 0;
  let dragStartTy = 0;

  function applyTransform() {
    stageEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    onZoomChange(Math.round(scale * 100));
  }

  function clampScale(next) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  }

  function fitToView(padding = 54) {
    if (!hasContent || contentWidth <= 0 || contentHeight <= 0) return;
    const rect = viewportEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const availW = Math.max(40, rect.width - padding * 2);
    const availH = Math.max(40, rect.height - padding * 2 - 24);
    const nextScale = clampScale(Math.min(availW / contentWidth, availH / contentHeight));

    scale = nextScale;
    tx = (rect.width - contentWidth * scale) / 2;
    ty = (rect.height - contentHeight * scale) / 2 - 4;
    userTransformed = false;
    applyTransform();
  }

  function zoomAt(targetScale, anchorX, anchorY) {
    if (!hasContent) return;
    const nextScale = clampScale(targetScale);
    const ratio = nextScale / scale;
    tx = anchorX - (anchorX - tx) * ratio;
    ty = anchorY - (anchorY - ty) * ratio;
    scale = nextScale;
    userTransformed = true;
    applyTransform();
  }

  function zoomByCenter(factor) {
    const rect = viewportEl.getBoundingClientRect();
    zoomAt(scale * factor, rect.width / 2, rect.height / 2);
  }

  viewportEl.addEventListener(
    'wheel',
    (event) => {
      if (!hasContent) return;
      event.preventDefault();
      const rect = viewportEl.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0016);
      zoomAt(scale * factor, cx, cy);
    },
    { passive: false }
  );

  viewportEl.addEventListener('pointerdown', (event) => {
    if (!hasContent || event.button !== 0) return;
    dragging = true;
    dragPointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragStartTx = tx;
    dragStartTy = ty;
    viewportEl.setPointerCapture(event.pointerId);
  });

  viewportEl.addEventListener('pointermove', (event) => {
    if (!dragging || event.pointerId !== dragPointerId) return;
    tx = dragStartTx + (event.clientX - dragStartX);
    ty = dragStartTy + (event.clientY - dragStartY);
    userTransformed = true;
    applyTransform();
  });

  function stopDrag(event) {
    if (!dragging || event.pointerId !== dragPointerId) return;
    dragging = false;
    dragPointerId = null;
    if (viewportEl.hasPointerCapture(event.pointerId)) {
      viewportEl.releasePointerCapture(event.pointerId);
    }
  }

  viewportEl.addEventListener('pointerup', stopDrag);
  viewportEl.addEventListener('pointercancel', stopDrag);

  viewportEl.addEventListener('dblclick', () => {
    fitToView();
  });

  const resizeObserver = new ResizeObserver(() => {
    if (hasContent && !userTransformed) {
      fitToView();
    }
  });
  resizeObserver.observe(viewportEl);

  return {
    setSvg(svgText, metrics, generatorId) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(svgText, 'image/svg+xml');
      const parseErr = doc.querySelector('parsererror');
      const svgRoot = doc.documentElement;
      if (parseErr || !svgRoot || svgRoot.tagName.toLowerCase() !== 'svg') {
        throw new Error('Could not parse SVG markup for preview.');
      }

      const displaySvg = document.importNode(svgRoot, true);
      const dims = extractSvgDimensions(displaySvg, metrics);
      const pxWidth = Math.max(10, dims.widthMm * PX_PER_MM);
      const pxHeight = Math.max(10, dims.heightMm * PX_PER_MM);

      displaySvg.setAttribute('viewBox', dims.viewBox);
      displaySvg.setAttribute('width', `${pxWidth.toFixed(2)}px`);
      displaySvg.setAttribute('height', `${pxHeight.toFixed(2)}px`);
      displaySvg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

      sheetEl.textContent = '';
      sheetEl.appendChild(displaySvg);
      emptyEl.hidden = true;

      const isNewGenerator = generatorId !== lastGeneratorId;
      lastGeneratorId = generatorId;
      contentWidth = pxWidth;
      contentHeight = pxHeight;
      hasContent = true;

      if (isNewGenerator || !userTransformed) {
        fitToView();
      }
    },

    clear() {
      sheetEl.textContent = '';
      emptyEl.hidden = false;
      hasContent = false;
    },

    fitToView,
    zoomIn() {
      zoomByCenter(1.25);
    },
    zoomOut() {
      zoomByCenter(0.8);
    },
    zoomReset100() {
      if (!hasContent) return;
      const rect = viewportEl.getBoundingClientRect();
      scale = 1;
      tx = (rect.width - contentWidth) / 2;
      ty = (rect.height - contentHeight) / 2;
      userTransformed = true;
      applyTransform();
    },

    setBackdrop(backdrop) {
      const isDark = backdrop === Backdrop.DARK;
      paneEl.classList.toggle('is-dark', isDark);
      paneEl.classList.toggle('is-light', !isDark);
    },

    setShowGrid(show) {
      paneEl.classList.toggle('show-grid', show);
    },

    setShowLabels(show) {
      paneEl.classList.toggle('hide-labels', !show);
    },
  };
}

const DEFAULT_YAW = -0.62;
const DEFAULT_PITCH = 0.44;
const MIN_PITCH = -1.25;
const MAX_PITCH = 1.35;

function rotatePoint(p, yaw, pitch) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const x1 = p[0] * cy - p[2] * sy;
  const z1 = p[0] * sy + p[2] * cy;

  const y2 = p[1] * cp - z1 * sp;
  const z2 = p[1] * sp + z1 * cp;

  return [x1, y2, z2];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

const CORNER = Object.freeze({
  BACK_BOTTOM_LEFT: 0,
  BACK_BOTTOM_RIGHT: 1,
  BACK_TOP_RIGHT: 2,
  BACK_TOP_LEFT: 3,
  FRONT_BOTTOM_LEFT: 4,
  FRONT_BOTTOM_RIGHT: 5,
  FRONT_TOP_RIGHT: 6,
  FRONT_TOP_LEFT: 7,
});

const BOX_FACES = Object.freeze([
  { id: 'front', idx: [CORNER.FRONT_BOTTOM_LEFT, CORNER.FRONT_BOTTOM_RIGHT, CORNER.FRONT_TOP_RIGHT, CORNER.FRONT_TOP_LEFT] },
  { id: 'back', idx: [CORNER.BACK_BOTTOM_RIGHT, CORNER.BACK_BOTTOM_LEFT, CORNER.BACK_TOP_LEFT, CORNER.BACK_TOP_RIGHT] },
  { id: 'right', idx: [CORNER.FRONT_BOTTOM_RIGHT, CORNER.BACK_BOTTOM_RIGHT, CORNER.BACK_TOP_RIGHT, CORNER.FRONT_TOP_RIGHT] },
  { id: 'left', idx: [CORNER.BACK_BOTTOM_LEFT, CORNER.FRONT_BOTTOM_LEFT, CORNER.FRONT_TOP_LEFT, CORNER.BACK_TOP_LEFT] },
  { id: 'top', idx: [CORNER.FRONT_TOP_LEFT, CORNER.FRONT_TOP_RIGHT, CORNER.BACK_TOP_RIGHT, CORNER.BACK_TOP_LEFT] },
  { id: 'bottom', idx: [CORNER.BACK_BOTTOM_LEFT, CORNER.BACK_BOTTOM_RIGHT, CORNER.FRONT_BOTTOM_RIGHT, CORNER.FRONT_BOTTOM_LEFT] },
]);

const BOX_EDGES = Object.freeze([
  [CORNER.BACK_BOTTOM_LEFT, CORNER.BACK_BOTTOM_RIGHT],
  [CORNER.BACK_BOTTOM_RIGHT, CORNER.BACK_TOP_RIGHT],
  [CORNER.BACK_TOP_RIGHT, CORNER.BACK_TOP_LEFT],
  [CORNER.BACK_TOP_LEFT, CORNER.BACK_BOTTOM_LEFT],
  [CORNER.FRONT_BOTTOM_LEFT, CORNER.FRONT_BOTTOM_RIGHT],
  [CORNER.FRONT_BOTTOM_RIGHT, CORNER.FRONT_TOP_RIGHT],
  [CORNER.FRONT_TOP_RIGHT, CORNER.FRONT_TOP_LEFT],
  [CORNER.FRONT_TOP_LEFT, CORNER.FRONT_BOTTOM_LEFT],
  [CORNER.BACK_BOTTOM_LEFT, CORNER.FRONT_BOTTOM_LEFT],
  [CORNER.BACK_BOTTOM_RIGHT, CORNER.FRONT_BOTTOM_RIGHT],
  [CORNER.BACK_TOP_RIGHT, CORNER.FRONT_TOP_RIGHT],
  [CORNER.BACK_TOP_LEFT, CORNER.FRONT_TOP_LEFT],
]);

function formatMm(value) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

export function createBox3DViewer({
  paneEl,
  canvasEl,
  emptyEl,
  hintEl,
  dimsBadgeEl,
  resetBtnEl,
  switchLayoutBtnEl,
  onSwitchToLayout,
}) {
  const ctx = canvasEl.getContext('2d');
  let yaw = DEFAULT_YAW;
  let pitch = DEFAULT_PITCH;
  let zoom = 1;
  let backdrop = Backdrop.DARK;
  let model = {
    available: false,
    x: 100,
    y: 100,
    h: 100,
    thickness: 3,
    outside: false,
    dividersX: 0,
    dividersY: 0,
    dividerHeightRatio: 1,
    addLid: false,
    lidType: '',
  };

  let dragging = false;
  let pointerId = null;
  let lastX = 0;
  let lastY = 0;

  function drawPill(x, y, text, isDark, accentColor) {
    ctx.save();
    ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
    const textWidth = ctx.measureText(text).width;
    const padX = 7;
    const h = 20;
    const w = textWidth + padX * 2;
    const rx = x - w / 2;
    const ry = y - h / 2;

    ctx.beginPath();
    ctx.roundRect(rx, ry, w, h, 5);
    ctx.fillStyle = isDark ? 'rgba(13, 16, 21, 0.88)' : 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = accentColor;
    ctx.stroke();

    ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function drawArrowHead(x, y, angle, size, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-size, -size * 0.45);
    ctx.lineTo(-size, size * 0.45);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  function render() {
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !model.available) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
      canvasEl.width = targetW;
      canvasEl.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    const width = rect.width;
    const height = rect.height;
    ctx.clearRect(0, 0, width, height);

    const isDark = backdrop === Backdrop.DARK;
    const t = Math.max(0.5, model.thickness || 3);
    const outerW = model.outside ? model.x : model.x + 2 * t;
    const outerD = model.outside ? model.y : model.y + 2 * t;
    const outerH = model.outside ? model.h : model.h + 2 * t;

    const dividersX = Math.max(0, Math.floor(model.dividersX || 0));
    const dividersY = Math.max(0, Math.floor(model.dividersY || 0));
    const dividerHeightRatio = Math.min(1, Math.max(0.2, Number(model.dividerHeightRatio) || 1));
    const hasDividers = dividersX > 0 || dividersY > 0;
    const addLid = Boolean(model.addLid);
    const openTop = hasDividers || addLid;
    const lidGap = addLid ? Math.max(t * 2.4, outerH * 0.16) : 0;
    const lidThick = addLid ? Math.min(t, outerH * 0.12) : 0;

    const maxExtent = Math.hypot(outerW, outerD, outerH + lidGap + lidThick);
    const baseScale = (Math.min(width, height) * 0.58 * zoom) / Math.max(maxExtent, 1);
    const cx = width * 0.5;
    const cy = height * (addLid ? 0.55 : 0.52);
    const focal = maxExtent * 3.4;

    function project(p3) {
      const r = rotatePoint(p3, yaw, pitch);
      const perspective = focal / (focal - r[2]);
      return {
        x: cx + r[0] * baseScale * perspective,
        y: cy - r[1] * baseScale * perspective,
        z: r[2],
        r,
      };
    }

    function tracePoly(pts) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.closePath();
    }

    const hw = outerW / 2;
    const hh = outerH / 2;
    const hd = outerD / 2;
    const innerW = Math.max(2, outerW - 2 * t);
    const innerD = Math.max(2, outerD - 2 * t);
    const ihw = innerW / 2;
    const ihd = innerD / 2;
    const topFacingCamera = rotatePoint([0, 1, 0], yaw, pitch)[2] > 0;

    function drawDividers() {
      const floorInset = Math.min(t, outerH * 0.2);
      const y0 = -hh + floorInset;
      const y1 = y0 + (hh - y0) * dividerHeightRatio;
      const planes = [];
      const xPositions = [];
      const zPositions = [];

      for (let i = 1; i <= dividersX; i += 1) {
        const dx = -ihw + (innerW * i) / (dividersX + 1);
        xPositions.push(dx);
        const corners = [
          [dx, y0, -ihd],
          [dx, y0, ihd],
          [dx, y1, ihd],
          [dx, y1, -ihd],
        ].map(project);
        const avgZ = corners.reduce((sum, pt) => sum + pt.z, 0) / 4;
        planes.push({ axis: 'x', pts: corners, avgZ });
      }

      for (let j = 1; j <= dividersY; j += 1) {
        const dz = -ihd + (innerD * j) / (dividersY + 1);
        zPositions.push(dz);
        const corners = [
          [-ihw, y0, dz],
          [ihw, y0, dz],
          [ihw, y1, dz],
          [-ihw, y1, dz],
        ].map(project);
        const avgZ = corners.reduce((sum, pt) => sum + pt.z, 0) / 4;
        planes.push({ axis: 'y', pts: corners, avgZ });
      }

      planes.sort((a, b) => a.avgZ - b.avgZ);

      ctx.save();
      for (const plane of planes) {
        const isX = plane.axis === 'x';
        tracePoly(plane.pts);
        ctx.fillStyle = isX
          ? (isDark ? 'rgba(56, 189, 248, 0.22)' : 'rgba(2, 132, 199, 0.17)')
          : (isDark ? 'rgba(245, 158, 11, 0.20)' : 'rgba(180, 83, 9, 0.16)');
        ctx.fill();

        ctx.lineWidth = 0.85;
        ctx.strokeStyle = isX
          ? (isDark ? 'rgba(56, 189, 248, 0.45)' : 'rgba(2, 132, 199, 0.42)')
          : (isDark ? 'rgba(251, 191, 36, 0.45)' : 'rgba(180, 83, 9, 0.42)');
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(plane.pts[3].x, plane.pts[3].y);
        ctx.lineTo(plane.pts[2].x, plane.pts[2].y);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = isX
          ? (isDark ? '#38bdf8' : '#0284c7')
          : (isDark ? '#fbbf24' : '#b45309');
        ctx.stroke();
      }

      if (xPositions.length > 0 && zPositions.length > 0) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = isDark ? 'rgba(226, 232, 240, 0.48)' : 'rgba(15, 23, 42, 0.36)';
        for (const dx of xPositions) {
          for (const dz of zPositions) {
            const pBot = project([dx, y0, dz]);
            const pTop = project([dx, y1, dz]);
            ctx.beginPath();
            ctx.moveTo(pBot.x, pBot.y);
            ctx.lineTo(pTop.x, pTop.y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    function drawLid() {
      const isInsetLid = typeof model.lidType === 'string' && model.lidType.toLowerCase().includes('inset');
      const lhw = isInsetLid ? ihw : hw;
      const lhd = isInsetLid ? ihd : hd;
      const yBot = hh + lidGap;
      const yTop = yBot + lidThick;

      const lidVerts3 = [
        [-lhw, yBot, -lhd],
        [lhw, yBot, -lhd],
        [lhw, yTop, -lhd],
        [-lhw, yTop, -lhd],
        [-lhw, yBot, lhd],
        [lhw, yBot, lhd],
        [lhw, yTop, lhd],
        [-lhw, yTop, lhd],
      ];
      const lidProj = lidVerts3.map(project);

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = isDark ? 'rgba(245, 158, 11, 0.24)' : 'rgba(146, 64, 14, 0.22)';
      const boxTopCorners = [
        [-hw, hh, -hd],
        [hw, hh, -hd],
        [hw, hh, hd],
        [-hw, hh, hd],
      ].map(project);
      const lidBotIdx = [
        CORNER.BACK_BOTTOM_LEFT,
        CORNER.BACK_BOTTOM_RIGHT,
        CORNER.FRONT_BOTTOM_RIGHT,
        CORNER.FRONT_BOTTOM_LEFT,
      ];
      for (let i = 0; i < 4; i += 1) {
        const lidCorner = lidProj[lidBotIdx[i]];
        ctx.beginPath();
        ctx.moveTo(boxTopCorners[i].x, boxTopCorners[i].y);
        ctx.lineTo(lidCorner.x, lidCorner.y);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      const lidFaces = [];
      const lidVisibleEdges = new Set();
      for (const face of BOX_FACES) {
        const p0 = lidProj[face.idx[0]].r;
        const p1 = lidProj[face.idx[1]].r;
        const p2 = lidProj[face.idx[2]].r;
        const normal = normalize3(cross3(sub3(p1, p0), sub3(p2, p0)));
        if (normal[2] <= 0) continue;
        const avgZ = face.idx.reduce((sum, idx) => sum + lidProj[idx].z, 0) / 4;
        lidFaces.push({ ...face, avgZ });
        for (let i = 0; i < 4; i += 1) {
          const a = face.idx[i];
          const b = face.idx[(i + 1) % 4];
          lidVisibleEdges.add(a < b ? `${a}-${b}` : `${b}-${a}`);
        }
      }

      lidFaces.sort((a, b) => a.avgZ - b.avgZ);
      for (const face of lidFaces) {
        const pts = face.idx.map((idx) => lidProj[idx]);
        tracePoly(pts);
        const isRim = face.id !== 'top' && face.id !== 'bottom';
        ctx.fillStyle = isRim
          ? (isDark ? 'rgba(245, 158, 11, 0.28)' : 'rgba(180, 83, 9, 0.24)')
          : (isDark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.15)');
        ctx.fill();
      }

      if (!isInsetLid) {
        const innerLipPts = [
          [-ihw, yBot, -ihd],
          [ihw, yBot, -ihd],
          [ihw, yBot, ihd],
          [-ihw, yBot, ihd],
        ].map(project);
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.45)' : 'rgba(2, 132, 199, 0.45)';
        tracePoly(innerLipPts);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.lineWidth = 1.35;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = isDark ? 'rgba(251, 191, 36, 0.88)' : 'rgba(146, 64, 14, 0.85)';
      for (const [a, b] of BOX_EDGES) {
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        if (!lidVisibleEdges.has(key)) continue;
        ctx.beginPath();
        ctx.moveTo(lidProj[a].x, lidProj[a].y);
        ctx.lineTo(lidProj[b].x, lidProj[b].y);
        ctx.stroke();
      }
      ctx.restore();
    }

    const floorY = -hh - maxExtent * 0.04;
    const gridRadius = Math.max(outerW, outerD) * 0.95;
    const gridSteps = 6;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.09)' : 'rgba(15, 23, 42, 0.08)';
    for (let i = -gridSteps; i <= gridSteps; i += 1) {
      const offset = (i / gridSteps) * gridRadius;
      const a1 = project([-gridRadius, floorY, offset]);
      const b1 = project([gridRadius, floorY, offset]);
      ctx.beginPath();
      ctx.moveTo(a1.x, a1.y);
      ctx.lineTo(b1.x, b1.y);
      ctx.stroke();

      const a2 = project([offset, floorY, -gridRadius]);
      const b2 = project([offset, floorY, gridRadius]);
      ctx.beginPath();
      ctx.moveTo(a2.x, a2.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.stroke();
    }
    ctx.restore();

    const shadowVerts = [
      [-hw * 1.04, floorY, -hd * 1.04],
      [hw * 1.04, floorY, -hd * 1.04],
      [hw * 1.04, floorY, hd * 1.04],
      [-hw * 1.04, floorY, hd * 1.04],
    ].map(project);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(shadowVerts[0].x, shadowVerts[0].y);
    for (let i = 1; i < shadowVerts.length; i += 1) {
      ctx.lineTo(shadowVerts[i].x, shadowVerts[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.42)' : 'rgba(15, 23, 42, 0.14)';
    ctx.fill();
    ctx.restore();

    const verts3 = [
      [-hw, -hh, -hd],
      [hw, -hh, -hd],
      [hw, hh, -hd],
      [-hw, hh, -hd],
      [-hw, -hh, hd],
      [hw, -hh, hd],
      [hw, hh, hd],
      [-hw, hh, hd],
    ];
    const projected = verts3.map(project);

    const lightDir = normalize3([-0.42, 0.82, 0.55]);
    const visibleFaces = [];
    const interiorFaces = [];
    const visibleEdgeKeys = new Set();

    for (const face of BOX_FACES) {
      const p0 = projected[face.idx[0]].r;
      const p1 = projected[face.idx[1]].r;
      const p2 = projected[face.idx[2]].r;
      const normal = normalize3(cross3(sub3(p1, p0), sub3(p2, p0)));
      const avgZ = face.idx.reduce((sum, idx) => sum + projected[idx].z, 0) / 4;
      const isFrontFacing = normal[2] > 0;
      if (isFrontFacing) {
        for (let i = 0; i < 4; i += 1) {
          const a = face.idx[i];
          const b = face.idx[(i + 1) % 4];
          visibleEdgeKeys.add(a < b ? `${a}-${b}` : `${b}-${a}`);
        }
        if (openTop && face.id === 'top') continue;
        const shade = Math.max(0.25, Math.min(1, 0.48 + 0.52 * dot3(normal, lightDir)));
        visibleFaces.push({ ...face, avgZ, shade });
      } else if (openTop && face.id !== 'top') {
        const innerNormal = [-normal[0], -normal[1], -normal[2]];
        const shade = Math.max(0.2, Math.min(0.85, 0.35 + 0.45 * dot3(innerNormal, lightDir)));
        interiorFaces.push({ ...face, avgZ, shade });
      }
    }

    if (addLid && !topFacingCamera) {
      drawLid();
    }

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.22)' : 'rgba(51, 65, 85, 0.18)';
    for (const [a, b] of BOX_EDGES) {
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (visibleEdgeKeys.has(key)) continue;
      ctx.beginPath();
      ctx.moveTo(projected[a].x, projected[a].y);
      ctx.lineTo(projected[b].x, projected[b].y);
      ctx.stroke();
    }
    ctx.restore();

    if (openTop && interiorFaces.length > 0) {
      interiorFaces.sort((a, b) => a.avgZ - b.avgZ);
      for (const face of interiorFaces) {
        const pts = face.idx.map((i) => projected[i]);
        tracePoly(pts);
        if (isDark) {
          const l = Math.round(9 + face.shade * 12);
          ctx.fillStyle = `rgba(${Math.round(l * 0.9)}, ${Math.round(l * 1.15)}, ${Math.round(l * 1.5)}, 0.88)`;
        } else {
          const r = Math.round(154 + face.shade * 42);
          const g = Math.round(118 + face.shade * 40);
          const b = Math.round(78 + face.shade * 36);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        }
        ctx.fill();
      }
    }

    if (hasDividers) {
      drawDividers();
    }

    visibleFaces.sort((a, b) => a.avgZ - b.avgZ);
    const frontWallAlpha = hasDividers ? (isDark ? 0.78 : 0.82) : (isDark ? 0.92 : 1);

    for (const face of visibleFaces) {
      const pts = face.idx.map((i) => projected[i]);
      tracePoly(pts);

      if (isDark) {
        const l = Math.round(14 + face.shade * 16);
        const r = Math.round(l * 0.92);
        const g = Math.round(l * 1.18);
        const b = Math.round(l * 1.55);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${frontWallAlpha})`;
      } else {
        const r = Math.round(182 + face.shade * 52);
        const g = Math.round(144 + face.shade * 52);
        const b = Math.round(98 + face.shade * 48);
        ctx.fillStyle = frontWallAlpha < 1
          ? `rgba(${r}, ${g}, ${b}, ${frontWallAlpha})`
          : `rgb(${r}, ${g}, ${b})`;
      }
      ctx.fill();

      ctx.save();
      ctx.strokeStyle = isDark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(92, 54, 22, 0.18)';
      ctx.lineWidth = 1;
      const center3 = [0, 0, 0];
      for (const idx of face.idx) {
        center3[0] += verts3[idx][0] / 4;
        center3[1] += verts3[idx][1] / 4;
        center3[2] += verts3[idx][2] / 4;
      }
      const insetRatio = Math.min(0.18, Math.max(0.03, (t * 2) / Math.max(outerW, outerD, outerH)));
      const innerPts = face.idx.map((idx) => project(lerp3(verts3[idx], center3, insetRatio)));
      ctx.beginPath();
      ctx.moveTo(innerPts[0].x, innerPts[0].y);
      for (let i = 1; i < innerPts.length; i += 1) {
        ctx.lineTo(innerPts[i].x, innerPts[i].y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();

      ctx.save();
      for (let e = 0; e < 4; e += 1) {
        const idxA = face.idx[e];
        const idxB = face.idx[(e + 1) % 4];
        const pA3 = verts3[idxA];
        const pB3 = verts3[idxB];
        const edgeLen = Math.hypot(pB3[0] - pA3[0], pB3[1] - pA3[1], pB3[2] - pA3[2]);
        const fingerLen = Math.max(t * 2.2, edgeLen / 11);
        const count = Math.max(3, Math.min(13, Math.floor(edgeLen / fingerLen) | 1));

        const mid3 = lerp3(pA3, pB3, 0.5);
        const inwardDir = normalize3(sub3(center3, mid3));
        const depth = Math.min(t, edgeLen * 0.14);

        ctx.fillStyle = isDark ? 'rgba(245, 158, 11, 0.22)' : 'rgba(84, 48, 20, 0.22)';
        for (let k = 1; k < count - 1; k += 2) {
          const t0 = k / count;
          const t1 = (k + 1) / count;
          const q0 = lerp3(pA3, pB3, t0);
          const q1 = lerp3(pA3, pB3, t1);
          const q2 = [
            q1[0] + inwardDir[0] * depth,
            q1[1] + inwardDir[1] * depth,
            q1[2] + inwardDir[2] * depth,
          ];
          const q3 = [
            q0[0] + inwardDir[0] * depth,
            q0[1] + inwardDir[1] * depth,
            q0[2] + inwardDir[2] * depth,
          ];
          const s0 = project(q0);
          const s1 = project(q1);
          const s2 = project(q2);
          const s3 = project(q3);

          ctx.beginPath();
          ctx.moveTo(s0.x, s0.y);
          ctx.lineTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.lineTo(s3.x, s3.y);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    }

    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isDark ? '#f59e0b' : '#573619';
    for (const [a, b] of BOX_EDGES) {
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (!visibleEdgeKeys.has(key)) continue;
      ctx.beginPath();
      ctx.moveTo(projected[a].x, projected[a].y);
      ctx.lineTo(projected[b].x, projected[b].y);
      ctx.stroke();
    }
    ctx.restore();

    if (addLid && topFacingCamera) {
      drawLid();
    }

    const offsetDist = Math.max(12, maxExtent * 0.14);
    const callouts = [
      {
        a: [-hw, -hh, hd],
        b: [hw, -hh, hd],
        dir: [0, -0.55, 0.85],
        label: `X ${formatMm(model.x)} mm`,
        color: isDark ? '#38bdf8' : '#0284c7',
      },
      {
        a: [hw, -hh, hd],
        b: [hw, -hh, -hd],
        dir: [0.85, -0.45, 0],
        label: `Y ${formatMm(model.y)} mm`,
        color: isDark ? '#f59e0b' : '#b45309',
      },
      {
        a: [-hw, -hh, hd],
        b: [-hw, hh, hd],
        dir: [-0.85, 0, 0.45],
        label: `H ${formatMm(model.h)} mm`,
        color: isDark ? '#34d399' : '#047857',
      },
    ];

    for (const c of callouts) {
      const dir = normalize3(c.dir);
      const extA = [c.a[0] + dir[0] * offsetDist, c.a[1] + dir[1] * offsetDist, c.a[2] + dir[2] * offsetDist];
      const extB = [c.b[0] + dir[0] * offsetDist, c.b[1] + dir[1] * offsetDist, c.b[2] + dir[2] * offsetDist];
      const pa = project(c.a);
      const pb = project(c.b);
      const ea = project(extA);
      const eb = project(extB);

      ctx.save();
      ctx.strokeStyle = c.color;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(ea.x, ea.y);
      ctx.moveTo(pb.x, pb.y);
      ctx.lineTo(eb.x, eb.y);
      ctx.stroke();

      ctx.setLineDash([]);
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(ea.x, ea.y);
      ctx.lineTo(eb.x, eb.y);
      ctx.stroke();

      const angle = Math.atan2(eb.y - ea.y, eb.x - ea.x);
      drawArrowHead(eb.x, eb.y, angle, 6, c.color);
      drawArrowHead(ea.x, ea.y, angle + Math.PI, 6, c.color);
      ctx.restore();

      const midX = (ea.x + eb.x) / 2;
      const midY = (ea.y + eb.y) / 2;
      drawPill(midX, midY, c.label, isDark, c.color);
    }

    ctx.save();
    ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.78)' : 'rgba(51, 65, 85, 0.78)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    const specParts = [`t ${formatMm(t)}mm`];
    if (hasDividers) {
      specParts.push(`${dividersX + 1}×${dividersY + 1} cells`);
    } else {
      specParts.push(model.outside ? 'outer dims' : 'inner dims');
    }
    if (addLid) {
      const lidLabel = model.lidType ? `${model.lidType.replace(/_/g, ' ')} lid` : 'lid';
      specParts.push(lidLabel);
    }
    ctx.fillText(specParts.join(' · '), width - 14, height - 62);
    ctx.restore();

    ctx.restore();
  }

  canvasEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !model.available) return;
    dragging = true;
    pointerId = event.pointerId;
    lastX = event.clientX;
    lastY = event.clientY;
    canvasEl.setPointerCapture(event.pointerId);
  });

  canvasEl.addEventListener('pointermove', (event) => {
    if (!dragging || event.pointerId !== pointerId) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    yaw += dx * 0.009;
    pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, pitch + dy * 0.008));
    render();
  });

  function stopDrag(event) {
    if (!dragging || event.pointerId !== pointerId) return;
    dragging = false;
    pointerId = null;
    if (canvasEl.hasPointerCapture(event.pointerId)) {
      canvasEl.releasePointerCapture(event.pointerId);
    }
  }

  canvasEl.addEventListener('pointerup', stopDrag);
  canvasEl.addEventListener('pointercancel', stopDrag);

  canvasEl.addEventListener(
    'wheel',
    (event) => {
      if (!model.available) return;
      event.preventDefault();
      zoom = Math.max(0.55, Math.min(2.2, zoom * Math.exp(-event.deltaY * 0.0012)));
      render();
    },
    { passive: false }
  );

  resetBtnEl.addEventListener('click', () => {
    yaw = DEFAULT_YAW;
    pitch = DEFAULT_PITCH;
    zoom = 1;
    render();
  });

  switchLayoutBtnEl.addEventListener('click', () => {
    onSwitchToLayout();
  });

  const resizeObserver = new ResizeObserver(() => render());
  resizeObserver.observe(canvasEl);

  return {
    update(dims) {
      model = dims;
      const show3d = Boolean(dims && dims.available);
      emptyEl.hidden = show3d;
      canvasEl.hidden = !show3d;
      hintEl.hidden = !show3d;
      resetBtnEl.hidden = !show3d;
      dimsBadgeEl.textContent = show3d
        ? `${formatMm(dims.x)}×${formatMm(dims.y)}×${formatMm(dims.h)}mm`
        : '';
      if (show3d) {
        render();
      }
    },

    setBackdrop(nextBackdrop) {
      backdrop = nextBackdrop;
      const isDark = backdrop === Backdrop.DARK;
      paneEl.classList.toggle('is-dark', isDark);
      paneEl.classList.toggle('is-light', !isDark);
      render();
    },

    requestRedraw() {
      render();
    },
  };
}
