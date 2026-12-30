// Labels: what they are, how they are drawn, and how a click finds them.
//
// All positions are in the clip's own pixels, so a label sits on the same spot of the
// picture whatever size it is shown at, and the downloaded image matches the screen.
//
//   arrow: { id, type: 'arrow', x1, y1, x2, y2, color, size }      (x2,y2 is the pointed end)
//   text:  { id, type: 'text',  x, y, text, color, size, box, boxColor, boxAlpha }
//          (x,y is the left-middle of the text; box says whether the area behind the text is
//           filled, boxColor is the fill colour and boxAlpha how solid it is, 0 to 1)

export const COLORS = [
  { name: 'Yellow', value: '#FFD84A' },
  { name: 'White', value: '#FFFFFF' },
  { name: 'Cyan', value: '#4FE3F0' },
  { name: 'Green', value: '#6EE787' },
  { name: 'Red', value: '#FF5D5D' },
  { name: 'Magenta', value: '#FF7AE0' },
  { name: 'Black', value: '#000000' }, // for text on a light background fill
];

/** The background fill a new text label starts with. */
export const BOX_DEFAULT = { color: '#000000', alpha: 0.6 };

const HEX = /^#[0-9a-f]{6}$/i;

function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

/** The fill behind a text label: { alpha, css }. Labels made before fills could be chosen get the default. */
export function boxFill(t) {
  const hex = HEX.test(t.boxColor || '') ? t.boxColor : BOX_DEFAULT.color;
  const alpha = typeof t.boxAlpha === 'number' ? Math.max(0, Math.min(1, t.boxAlpha)) : BOX_DEFAULT.alpha;
  const [r, g, b] = rgbOf(hex);
  return { alpha, css: `rgba(${r}, ${g}, ${b}, ${alpha})` };
}

/** A thin edge that keeps a label visible on any tissue: dark around light colours, light around dark ones. */
function edgeFor(color, alpha) {
  if (!HEX.test(color || '')) return `rgba(0, 0, 0, ${alpha})`;
  const [r, g, b] = rgbOf(color);
  const dark = 0.299 * r + 0.587 * g + 0.114 * b < 76;
  return dark ? `rgba(255, 255, 255, ${alpha})` : `rgba(0, 0, 0, ${alpha})`;
}

export const SIZES = ['s', 'm', 'l'];
const STROKE = { s: 0.42, m: 0.66, l: 1.0 }; // arrow line width, in units
const FONT = { s: 3.1, m: 4.4, l: 6.2 }; // text height, in units
export const FONT_STACK = '"IBM Plex Sans", "Segoe UI", Arial, sans-serif';

let nextId = 1;
export function newId() {
  return `a${Date.now().toString(36)}${(nextId++).toString(36)}`;
}

/** One "unit" is 1% of the shorter side of the picture, so labels scale with the clip. */
export function unitFor(width, height) {
  return Math.max(1, Math.min(width, height) / 100);
}

/** The unit for a clip. A canvas of several videos carries its own, which stays the same when the canvas is resized. */
export function unitOf(source) {
  return source.unit || unitFor(source.width, source.height);
}

export function arrowStroke(a, unit) {
  return Math.max(1.5, STROKE[a.size] * unit);
}

export function fontPx(t, unit) {
  return Math.max(9, FONT[t.size] * unit);
}

export function fontFor(t, unit) {
  return `600 ${fontPx(t, unit)}px ${FONT_STACK}`;
}

let measureCtx = null;
function measurer() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}

/** The rectangle a text label occupies (including its background box). */
export function textRect(t, unit) {
  const ctx = measurer();
  ctx.font = fontFor(t, unit);
  const size = fontPx(t, unit);
  const w = ctx.measureText(t.text || ' ').width;
  const padX = size * 0.32;
  const padY = size * 0.2;
  const h = size * 1.16 + padY * 2;
  return { x: t.x - padX, y: t.y - h / 2, w: w + padX * 2, h, padX, size };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawArrow(ctx, a, unit) {
  const dx = a.x2 - a.x1;
  const dy = a.y2 - a.y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return;
  const ux = dx / len;
  const uy = dy / len;
  const w = arrowStroke(a, unit);
  const headLen = Math.min(len * 0.6, w * 4.6);
  const headHalf = headLen * 0.42;
  const bx = a.x2 - ux * headLen; // base of the head
  const by = a.y2 - uy * headLen;
  const edge = Math.max(1, w * 0.45); // dark edge so the arrow shows on bright tissue

  const shaft = () => {
    ctx.beginPath();
    ctx.moveTo(a.x1, a.y1);
    ctx.lineTo(bx + ux * 0.5, by + uy * 0.5);
  };
  const head = () => {
    ctx.beginPath();
    ctx.moveTo(a.x2, a.y2);
    ctx.lineTo(bx - uy * headHalf, by + ux * headHalf);
    ctx.lineTo(bx + uy * headHalf, by - ux * headHalf);
    ctx.closePath();
  };

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // contrasting edge first
  ctx.strokeStyle = edgeFor(a.color, 0.72);
  ctx.lineWidth = w + edge * 2;
  shaft();
  ctx.stroke();
  ctx.lineWidth = edge * 2;
  head();
  ctx.stroke();
  // colour on top
  ctx.strokeStyle = a.color;
  ctx.fillStyle = a.color;
  ctx.lineWidth = w;
  shaft();
  ctx.stroke();
  head();
  ctx.fill();
  ctx.restore();
}

function drawText(ctx, t, unit) {
  if (!t.text) return;
  const r = textRect(t, unit);
  ctx.save();
  ctx.font = fontFor(t, unit);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const fill = t.box ? boxFill(t) : null;
  if (fill && fill.alpha > 0.01) {
    ctx.fillStyle = fill.css;
    roundRect(ctx, r.x, r.y, r.w, r.h, r.size * 0.16);
    ctx.fill();
  }
  // With no fill, or one that is mostly see-through, an edge around the letters keeps them readable.
  if (!fill || fill.alpha < 0.3) {
    ctx.lineJoin = 'round';
    ctx.strokeStyle = edgeFor(t.color, 0.8);
    ctx.lineWidth = Math.max(2, r.size * 0.16);
    ctx.strokeText(t.text, t.x, t.y);
  }
  ctx.fillStyle = t.color;
  ctx.fillText(t.text, t.x, t.y);
  ctx.restore();
}

/**
 * Draws labels. The context must already be set up so that 1 unit = 1 clip pixel.
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array} items
 * @param {number} unit            from unitFor()
 * @param {{ skipId?: string }} [opts]
 */
export function drawAnnotations(ctx, items, unit, { skipId } = {}) {
  for (const a of items) {
    if (a.id === skipId) continue;
    if (a.type === 'arrow') drawArrow(ctx, a, unit);
    else if (a.type === 'text') drawText(ctx, a, unit);
  }
}

/**
 * Draws the selection outline and drag handles (screen only, never in downloads).
 * @param {number} px  size of one screen pixel in clip pixels
 */
export function drawSelection(ctx, a, unit, px) {
  ctx.save();
  if (a.type === 'arrow') {
    for (const [x, y] of [
      [a.x1, a.y1],
      [a.x2, a.y2],
    ]) {
      ctx.beginPath();
      ctx.arc(x, y, 5.5 * px, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 1.5 * px;
      ctx.strokeStyle = '#10161d';
      ctx.stroke();
    }
  } else {
    const r = textRect(a, unit);
    const m = 3 * px;
    ctx.setLineDash([5 * px, 4 * px]);
    ctx.lineWidth = 1.5 * px;
    ctx.strokeStyle = '#10161d';
    ctx.strokeRect(r.x - m, r.y - m, r.w + m * 2, r.h + m * 2);
    ctx.lineDashOffset = 4.5 * px;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(r.x - m, r.y - m, r.w + m * 2, r.h + m * 2);
  }
  ctx.restore();
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** The topmost label under a point, or null. `slack` is extra reach in clip pixels. */
export function hitTest(items, x, y, unit, slack) {
  for (let i = items.length - 1; i >= 0; i--) {
    const a = items[i];
    if (a.type === 'arrow') {
      const reach = arrowStroke(a, unit) * 1.6 + slack;
      if (distToSegment(x, y, a.x1, a.y1, a.x2, a.y2) <= reach) return a;
    } else {
      const r = textRect(a, unit);
      if (x >= r.x - slack && x <= r.x + r.w + slack && y >= r.y - slack && y <= r.y + r.h + slack) return a;
    }
  }
  return null;
}

/** Which end of an arrow is under a point: 'tail', 'head' or null. */
export function hitArrowEnd(a, x, y, reach) {
  if (a.type !== 'arrow') return null;
  if (Math.hypot(x - a.x2, y - a.y2) <= reach) return 'head';
  if (Math.hypot(x - a.x1, y - a.y1) <= reach) return 'tail';
  return null;
}

/* ---------- per-clip label store with undo ---------- */

export class LabelStore {
  /**
   * @param {{ extra?: { get: () => any, set: (value: any) => void } }} [o]
   *   extra: something else that is saved and undone together with the labels. A canvas of
   *   several videos keeps its arrangement here, so one Undo takes back a move or a resize.
   */
  constructor({ extra = null } = {}) {
    this.byFrame = new Map(); // frame number -> array of labels
    this.extra = extra;
    this._undo = [];
    this._redo = [];
    this._saved = this._snapshot();
  }

  get(frame) {
    return this.byFrame.get(frame) || [];
  }

  /** Frames that have at least one label, in order. */
  frames() {
    return [...this.byFrame.keys()].filter((f) => this.byFrame.get(f).length > 0).sort((a, b) => a - b);
  }

  count() {
    let n = 0;
    for (const list of this.byFrame.values()) n += list.length;
    return n;
  }

  add(frame, item) {
    const list = this.byFrame.get(frame) || [];
    list.push(item);
    this.byFrame.set(frame, list);
  }

  remove(frame, id) {
    const list = this.get(frame).filter((a) => a.id !== id);
    if (list.length) this.byFrame.set(frame, list);
    else this.byFrame.delete(frame);
  }

  find(frame, id) {
    return this.get(frame).find((a) => a.id === id) || null;
  }

  /** Moves every frame's labels to another frame number. Labels that land on the same frame are kept together. */
  remap(toFrame) {
    const moved = new Map();
    for (const [frame, list] of this.byFrame) {
      const f = toFrame(frame);
      moved.set(f, [...(moved.get(f) || []), ...list]);
    }
    this.byFrame = moved;
  }

  /** Calls fn with every label, on every frame, so it can change them in place. */
  each(fn) {
    for (const list of this.byFrame.values()) for (const item of list) fn(item);
  }

  _snapshot() {
    return JSON.stringify({ frames: [...this.byFrame.entries()], extra: this.extra ? this.extra.get() : null });
  }

  _restore(json) {
    const saved = JSON.parse(json);
    this.byFrame = new Map(saved.frames);
    if (this.extra) this.extra.set(saved.extra);
  }

  /** Call after every finished change. Records an undo step if anything differs. */
  commit() {
    const now = this._snapshot();
    if (now === this._saved) return false;
    this._undo.push(this._saved);
    if (this._undo.length > 200) this._undo.shift();
    this._redo.length = 0;
    this._saved = now;
    return true;
  }

  /** Throw away changes made since the last commit (e.g. a cancelled drag). */
  revert() {
    this._restore(this._saved);
  }

  /** The extra as it was at the last commit. */
  savedExtra() {
    return JSON.parse(this._saved).extra;
  }

  /** Which frame every label was on at the last commit: label id -> frame number. */
  savedPlaces() {
    const places = new Map();
    for (const [frame, list] of JSON.parse(this._saved).frames) for (const a of list) places.set(a.id, frame);
    return places;
  }

  /** Puts the labels back as they were at the last commit, and leaves the extra as it is now. */
  revertLabels() {
    this.byFrame = new Map(JSON.parse(this._saved).frames);
  }

  canUndo() {
    return this._undo.length > 0;
  }

  canRedo() {
    return this._redo.length > 0;
  }

  /**
   * @returns {number|null} the frame whose labels changed, LabelStore.LAYOUT if the arrangement
   *   of a canvas changed (its labels may have too), or null if there was nothing to undo
   */
  undo() {
    if (!this._undo.length) return null;
    const before = this._saved;
    this._redo.push(before);
    this._saved = this._undo.pop();
    this._restore(this._saved);
    return changedFrame(before, this._saved);
  }

  redo() {
    if (!this._redo.length) return null;
    const before = this._saved;
    this._undo.push(before);
    this._saved = this._redo.pop();
    this._restore(this._saved);
    return changedFrame(before, this._saved);
  }
}

LabelStore.LAYOUT = -1;

function changedFrame(a, b) {
  const sa = JSON.parse(a);
  const sb = JSON.parse(b);
  if (JSON.stringify(sa.extra) !== JSON.stringify(sb.extra)) return LabelStore.LAYOUT;
  const ma = new Map(sa.frames.map(([f, list]) => [f, JSON.stringify(list)]));
  const mb = new Map(sb.frames.map(([f, list]) => [f, JSON.stringify(list)]));
  for (const f of new Set([...ma.keys(), ...mb.keys()])) {
    if (ma.get(f) !== mb.get(f)) return f;
  }
  return null;
}
