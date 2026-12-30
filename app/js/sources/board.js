// A canvas that holds several clips at once, each in its own rectangle (a "tile").
// A tile can also be a picture, which stays the same on every frame.
//
// To the rest of the app a canvas is just another clip: it has a size, a frame rate, a number
// of frames, and getFrame(i) gives the whole canvas at frame i. That is why playing, stepping,
// labelling, downloading pictures and saving as MP4 all work on a canvas with no special code.
//
// Timing: the canvas runs at the frame rate of its fastest video and lasts as long as its
// longest one. A shorter video starts again from its first frame when it runs out. When all
// the videos have the same frame rate, frame i of the canvas shows exactly frame i of each,
// unless a video has been given a start of its own: then it is that many frames ahead, and
// goes round to its first frame after its last one. That is how videos are lined up with
// each other (each has its own slider on screen). Pictures do not count towards the speed or
// the length: a canvas of pictures only is a single frame.
//
// A video can be trimmed on its own: only frames `from` to `to` of its clip are kept. It plays
// that part and starts it again when it runs out, and the canvas lasts as long as the longest
// kept part.
//
// A tile always keeps the proportions of its clip:
// { id, clip, x, y, w, h, nw, nh, start, from, to }, where clip is the clip's id, x/y/w/h are
// in canvas pixels, nw/nh are the clip's own size, from/to are the first and last frame kept
// (null: the clip's own first or last) and start is how far into the kept part the video is
// at frame 0 of the canvas.

import { FrameCache } from './cache.js';

export const CANVAS_SHAPES = [
  { id: 'wide', name: 'Wide 16:9', width: 1920, height: 1080 },
  { id: 'standard', name: 'Standard 4:3', width: 1440, height: 1080 },
  { id: 'square', name: 'Square', width: 1080, height: 1080 },
];

const MIN_SIDE = 48; // a video cannot be made smaller than this on its shorter side
const KEEP_ON = 32; // at least this much of a video always stays on the canvas
const SMALLEST_CANVAS = 64;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sum = (list) => list.reduce((a, b) => a + b, 0);

/** Moves `pos` so that an edge (or the middle) of something `size` long meets a nearby line. */
function snap(pos, size, lines, middle, reach) {
  let best = { d: reach, value: pos, guide: null };
  if (reach > 0) {
    for (const line of lines) {
      for (const offset of [0, size]) {
        const d = Math.abs(pos + offset - line);
        if (d < best.d) best = { d, value: line - offset, guide: line };
      }
    }
    const d = Math.abs(pos + size / 2 - middle);
    if (d < best.d) best = { d, value: middle - size / 2, guide: middle };
  }
  return best;
}

function nearest(value, lines, reach) {
  let best = null;
  for (const line of lines) {
    const d = Math.abs(value - line);
    if (d < reach && (!best || d < best.d)) best = { d, line };
  }
  return best ? best.line : null;
}

export class Board {
  /**
   * @param {object} o
   * @param {(clipId:string)=>object|null} o.sourceOf  the opened clip behind a tile, or null
   * @param {(clipId:string)=>string} [o.nameOf]
   * @param {number} [o.width]
   * @param {number} [o.height]
   */
  constructor({ sourceOf, nameOf = () => 'clip', width = CANVAS_SHAPES[0].width, height = CANVAS_SHAPES[0].height }) {
    this.sourceOf = sourceOf;
    this.nameOf = nameOf;
    this.width = width;
    this.height = height;
    // Label size. It is set once and stays put when the canvas is made bigger or smaller,
    // so labels keep their size next to the videos.
    this.unit = Math.min(width, height) / 100;
    this.tiles = []; // back to front
    this.auto = true; // true while the app arranges the videos; false once someone places one by hand
    this.fps = 30;
    this.frameCount = 1;
    this._nextId = 1;
    this._version = 0;
    this._pending = new Map();
    this._cache = new FrameCache(width, height, 0); // a handful of whole-canvas pictures
    this._surface = null;
    this._closed = false;
    this._preview = null; // { id, frame } while a video's trim handle is held
  }

  get kind() {
    return this.tiles.length ? `Canvas with ${this.holds()}` : 'Empty canvas';
  }

  /** How many videos and how many pictures are on the canvas. */
  counts() {
    let videos = 0;
    let pictures = 0;
    for (const t of this.tiles) {
      if (this.sourceOf(t.clip)?.still) pictures++;
      else videos++;
    }
    return { videos, pictures };
  }

  /** What is on the canvas, in words: "2 videos and 1 picture". */
  holds() {
    const { videos, pictures } = this.counts();
    const parts = [];
    if (videos) parts.push(`${videos} ${videos === 1 ? 'video' : 'videos'}`);
    if (pictures) parts.push(`${pictures} ${pictures === 1 ? 'picture' : 'pictures'}`);
    return parts.join(' and ') || 'nothing';
  }

  /* ---------- finding things ---------- */

  tile(id) {
    return this.tiles.find((t) => t.id === id) || null;
  }

  /** The video on top at a point, or null. */
  tileAt(x, y) {
    for (let i = this.tiles.length - 1; i >= 0; i--) {
      const t = this.tiles[i];
      if (x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h) return t;
    }
    return null;
  }

  /** Which corner of a tile is within `reach` of a point: 'nw', 'ne', 'se', 'sw' or null. */
  cornerAt(t, x, y, reach) {
    const corners = { nw: [t.x, t.y], ne: [t.x + t.w, t.y], se: [t.x + t.w, t.y + t.h], sw: [t.x, t.y + t.h] };
    for (const [name, [cx, cy]] of Object.entries(corners)) {
      if (Math.abs(x - cx) <= reach && Math.abs(y - cy) <= reach) return name;
    }
    return null;
  }

  /** Which ready-made shape the canvas has now: its id, or 'custom'. */
  shape() {
    const s = CANVAS_SHAPES.find((c) => c.width === this.width && c.height === this.height);
    return s ? s.id : 'custom';
  }

  /* ---------- changing the arrangement ---------- */

  /**
   * Puts a clip on the canvas. With `at` (a point on the canvas) it is centred there and the
   * arrangement counts as made by hand; without, it goes near the middle.
   */
  add(clipId, at = null) {
    const source = this.sourceOf(clipId);
    if (!source) return null;
    const nw = source.width;
    const nh = source.height;
    // Its real size when that leaves room for others, smaller when it does not.
    const k = Math.min(1, (this.width * 0.5) / nw, (this.height * 0.6) / nh);
    const w = Math.max(1, Math.round(nw * k));
    const h = Math.max(1, Math.round(nh * k));
    const step = 28 * (this.tiles.length % 6);
    const cx = at ? at.x : this.width / 2 + step;
    const cy = at ? at.y : this.height / 2 + step;
    const tile = {
      id: `v${this._nextId++}`,
      clip: clipId,
      x: clamp(Math.round(cx - w / 2), 0, Math.max(0, this.width - w)),
      y: clamp(Math.round(cy - h / 2), 0, Math.max(0, this.height - h)),
      w,
      h,
      nw,
      nh,
      start: 0,
      from: null,
      to: null,
    };
    this.tiles.push(tile);
    if (at) this.auto = false;
    this._changed();
    return tile;
  }

  remove(id) {
    const before = this.tiles.length;
    this.tiles = this.tiles.filter((t) => t.id !== id);
    if (this.tiles.length !== before) this._changed();
  }

  toFront(id) {
    const t = this.tile(id);
    if (!t || this.tiles[this.tiles.length - 1] === t) return;
    this.tiles = [...this.tiles.filter((o) => o !== t), t];
    this._changed();
  }

  _lines(axis, except) {
    const lines = axis === 'x' ? [0, this.width] : [0, this.height];
    for (const o of this.tiles) {
      if (o === except) continue;
      if (axis === 'x') lines.push(o.x, o.x + o.w);
      else lines.push(o.y, o.y + o.h);
    }
    return lines;
  }

  _keepOn(t) {
    t.x = clamp(t.x, KEEP_ON - t.w, this.width - KEEP_ON);
    t.y = clamp(t.y, KEEP_ON - t.h, this.height - KEEP_ON);
  }

  /**
   * Moves a tile so its top-left corner is at x, y. Within `reach` of the canvas edges, the
   * canvas middle or another video's edges it clicks into line.
   * @returns {{ x:number|null, y:number|null }} the lines it clicked to, for drawing guides
   */
  moveTo(t, x, y, reach = 0) {
    const sx = snap(x, t.w, this._lines('x', t), this.width / 2, reach);
    const sy = snap(y, t.h, this._lines('y', t), this.height / 2, reach);
    t.x = Math.round(sx.value);
    t.y = Math.round(sy.value);
    this._keepOn(t);
    this.touch();
    return { x: sx.guide, y: sy.guide };
  }

  /**
   * Resizes a tile by pulling one corner to px, py. The opposite corner stays where it is, the
   * video keeps its proportions, and the corner stops at the edge of the canvas.
   */
  resize(t, corner, px, py, reach = 0) {
    const left = corner[1] === 'w';
    const top = corner[0] === 'n';
    const ax = left ? t.x + t.w : t.x; // the corner that stays put
    const ay = top ? t.y + t.h : t.y;
    const ratio = t.nw / t.nh;
    // How far the pulled corner may go: to the edge of the canvas, or no further out than it is now.
    const cx = left ? t.x : t.x + t.w;
    const cy = top ? t.y : t.y + t.h;
    const roomX = left ? ax - Math.min(0, cx) : Math.max(this.width, cx) - ax;
    const roomY = top ? ay - Math.min(0, cy) : Math.max(this.height, cy) - ay;

    const lineX = reach > 0 ? nearest(px, this._lines('x', t), reach) : null;
    const lineY = reach > 0 ? nearest(py, this._lines('y', t), reach) : null;
    const ex = lineX ?? px;
    const ey = lineY ?? py;
    let w = Math.max(0, left ? ax - ex : ex - ax);
    let h = Math.max(0, top ? ay - ey : ey - ay);
    // One direction decides the size: the one that clicked to a line, else the one pulled further.
    if (lineX != null && lineY == null) h = w / ratio;
    else if (lineY != null && lineX == null) w = h * ratio;
    else if (w / ratio >= h) h = w / ratio;
    else w = h * ratio;

    const smallest = MIN_SIDE / Math.min(t.nw, t.nh);
    const largest = Math.min(roomX / t.nw, roomY / t.nh);
    const k = clamp(w / t.nw, smallest, Math.max(smallest, largest));
    t.w = Math.max(1, Math.round(t.nw * k));
    t.h = Math.max(1, Math.round(t.nh * k));
    t.x = left ? ax - t.w : ax;
    t.y = top ? ay - t.h : ay;
    this.touch();
    const edgeX = left ? t.x : t.x + t.w;
    const edgeY = top ? t.y : t.y + t.h;
    return {
      x: lineX != null && Math.abs(edgeX - lineX) < 1 ? lineX : null,
      y: lineY != null && Math.abs(edgeY - lineY) < 1 ? lineY : null,
    };
  }

  /**
   * Arranges the videos in neat rows, touching each other, as large as the canvas allows.
   * Every full row is as wide as the others and its videos share one height; no video is
   * stretched out of shape. Of all the ways to split the videos into rows, the one that leaves
   * the smallest video largest is used, so no video ends up tiny beside the others.
   */
  tidy() {
    const n = this.tiles.length;
    if (!n) return;
    let best = null;
    for (let across = 1; across <= n; across++) {
      // Sizes here are for a group one pixel wide; the whole group is scaled to the canvas after.
      const rows = [];
      for (let i = 0; i < n; i += across) {
        const row = this.tiles.slice(i, i + across);
        const shapes = row.map((t) => t.nw / t.nh);
        rows.push({ row, shapes, h: 1 / sum(shapes) });
      }
      const last = rows[rows.length - 1];
      if (rows.length > 1 && last.row.length < across) {
        // A last row with fewer videos is not blown up to the full width: it gets the height of the rows above.
        const usual = sum(rows.slice(0, -1).map((r) => r.h)) / (rows.length - 1);
        last.h = Math.min(usual, last.h);
      }
      const width = Math.min(this.width, this.height / sum(rows.map((r) => r.h)));
      const smallest = Math.min(...rows.map((r) => r.h * r.h * Math.min(...r.shapes))) * width * width;
      if (!best || smallest > best.smallest * 1.001) best = { rows, width, smallest };
    }
    const { rows, width } = best;
    let top = (this.height - width * sum(rows.map((r) => r.h))) / 2;
    for (const r of rows) {
      const h = r.h * width;
      const y = Math.round(top);
      const bottom = Math.round(top + h);
      let left = (this.width - h * sum(r.shapes)) / 2;
      r.row.forEach((t, i) => {
        const w = h * r.shapes[i];
        t.x = Math.round(left);
        t.y = y;
        t.w = Math.max(1, Math.round(left + w) - t.x);
        t.h = Math.max(1, bottom - y);
        left += w;
      });
      top += h;
    }
    this.auto = true;
    this.touch();
  }

  _bounds(extra = []) {
    const rects = [...this.tiles, ...extra];
    if (!rects.length) return null;
    const x0 = Math.min(...rects.map((r) => r.x));
    const y0 = Math.min(...rects.map((r) => r.y));
    const x1 = Math.max(...rects.map((r) => r.x + r.w));
    const y1 = Math.max(...rects.map((r) => r.y + r.h));
    return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  }

  _resizeTo(width, height) {
    this.width = width;
    this.height = height;
    this._cache.clear();
    this._cache.resize(width, height, 0);
    this._surface = null;
  }

  /**
   * Gives the canvas another size. The videos keep their arrangement and move as a group to
   * the middle; if the group is too big for the new canvas it is made smaller to fit. (If the
   * app was still arranging the videos, it arranges them again.)
   * @returns {{ cx:number, cy:number, k:number, dx:number, dy:number }|null} what happened to
   *   the group: it was scaled by k about its middle (cx, cy) and then moved by dx, dy. Labels
   *   that are on no video can be moved the same way.
   */
  setSize(width, height) {
    const before = this._bounds();
    this._resizeTo(width, height);
    if (!before) {
      this.touch();
      return null;
    }
    if (this.auto) {
      this.tidy();
    } else {
      const k = Math.min(1, width / (before.x1 - before.x0), height / (before.y1 - before.y0));
      const toX = (x) => Math.round(width / 2 + (x - before.cx) * k);
      const toY = (y) => Math.round(height / 2 + (y - before.cy) * k);
      for (const t of this.tiles) {
        // Both edges are placed, so videos that touched still touch.
        const x1 = toX(t.x + t.w);
        const y1 = toY(t.y + t.h);
        t.x = toX(t.x);
        t.y = toY(t.y);
        t.w = Math.max(1, x1 - t.x);
        t.h = Math.max(1, y1 - t.y);
      }
      this.touch();
    }
    const after = this._bounds();
    return {
      cx: before.cx,
      cy: before.cy,
      k: (after.x1 - after.x0) / (before.x1 - before.x0),
      dx: after.cx - before.cx,
      dy: after.cy - before.cy,
    };
  }

  /**
   * Cuts the canvas down (or grows it) to hold exactly the videos, plus any `extra`
   * rectangles such as labels, with nothing left over around them.
   * @returns {{ dx:number, dy:number }|null} how far everything moved
   */
  fit(extra = []) {
    const b = this._bounds(extra);
    if (!b) return null;
    const x0 = Math.floor(b.x0);
    const y0 = Math.floor(b.y0);
    const width = Math.max(SMALLEST_CANVAS, Math.ceil(b.x1) - x0);
    const height = Math.max(SMALLEST_CANVAS, Math.ceil(b.y1) - y0);
    for (const t of this.tiles) {
      t.x -= x0;
      t.y -= y0;
    }
    this._resizeTo(width, height);
    this.touch();
    return { dx: -x0, dy: -y0 };
  }

  /** Everything needed to put the arrangement back later (used for undo). */
  layout() {
    return {
      width: this.width,
      height: this.height,
      unit: this.unit,
      auto: this.auto,
      tiles: this.tiles.map(({ id, clip, x, y, w, h, nw, nh, start, from, to }) => ({
        id,
        clip,
        x,
        y,
        w,
        h,
        nw,
        nh,
        start: start || 0,
        from: from ?? null,
        to: to ?? null,
      })),
    };
  }

  setLayout(o) {
    if (!o) return;
    if (o.width !== this.width || o.height !== this.height) this._resizeTo(o.width, o.height);
    this.unit = o.unit || this.unit;
    this.auto = !!o.auto;
    this.tiles = o.tiles.map((t) => ({ ...t }));
    this._changed();
  }

  /* ---------- timing ---------- */

  /** The speed a canvas holding these tiles plays at: that of its fastest video. */
  speedOf(tiles) {
    let fps = 0;
    for (const t of tiles) {
      const s = this.sourceOf(t.clip);
      if (s && !s.still) fps = Math.max(fps, s.fps);
    }
    return fps || 30;
  }

  _changed() {
    let fps = 0;
    let seconds = 0;
    for (const t of this.tiles) {
      const s = this.sourceOf(t.clip);
      if (!s || s.still) continue; // a picture has no speed and no length of its own
      fps = Math.max(fps, s.fps);
      seconds = Math.max(seconds, this.keptOf(t).len / s.fps);
    }
    this.fps = fps || 30;
    this.frameCount = fps ? Math.max(1, Math.round(seconds * fps)) : 1;
    this.shareMemory();
    this.touch();
  }

  /** The videos on the canvas split the memory for decoded frames between them. */
  shareMemory() {
    const sources = new Set(this.tiles.map((t) => this.sourceOf(t.clip)).filter((s) => s && !s.still));
    for (const s of sources) s.shareMemory?.(sources.size);
  }

  /** How many frames of its own clip have gone by for a tile at frame i of the canvas. */
  _elapsed(s, i) {
    return Math.floor((i * s.fps) / this.fps + 1e-6);
  }

  /** Which frame of a tile's own clip is on screen at frame i of the canvas. */
  frameFor(t, i) {
    const s = this.sourceOf(t.clip);
    if (!s) return 0;
    if (this._preview && this._preview.id === t.id) return clamp(this._preview.frame, 0, s.frameCount - 1);
    return this.frameOf(t, i);
  }

  /**
   * The same for any timing ({ clip, start, from, to }), such as the one a tile had before a
   * change: which frame of the clip a video timed like that shows at frame i of the canvas.
   */
  frameOf(t, i) {
    const s = this.sourceOf(t.clip);
    if (!s) return 0;
    const { from, len } = this.keptOf(t);
    return from + (((((t.start || 0) + this._elapsed(s, i)) % len) + len) % len);
  }

  /**
   * The frame of the canvas, nearest to `near`, on which a tile shows `frame` of its own clip.
   * Null if it never does (that frame has been trimmed away).
   */
  whereShown(t, frame, near) {
    let best = null;
    for (let i = 0; i < this.frameCount; i++) {
      if (this.frameOf(t, i) !== frame) continue;
      if (best == null || Math.abs(i - near) < Math.abs(best - near)) best = i;
    }
    return best;
  }

  /** How many frames a tile's own clip has. */
  framesOf(t) {
    return this.sourceOf(t.clip)?.frameCount || 1;
  }

  /**
   * The part of a tile's clip that is played: its first frame, its last frame and how many
   * that is. An untrimmed video keeps everything.
   */
  keptOf(t) {
    const last = this.framesOf(t) - 1;
    const to = Math.max(Math.min(1, last), Math.min(last, t.to ?? last));
    const wanted = Math.max(0, t.from ?? 0);
    const from = wanted < to ? wanted : 0;
    return { from, to, len: to - from + 1, trimmed: from > 0 || to < last };
  }

  /**
   * Keeps only frames `from` to `to` of a tile's own clip. Leave both out, or give the clip's
   * own ends, to keep all of it again.
   *
   * A video that begins with the first frame it keeps goes on doing so. One that was given
   * another frame to begin with (with its own slider) keeps that frame on the first frame of
   * the canvas, as long as the frame is still kept.
   */
  setKept(t, from = null, to = null) {
    const s = this.sourceOf(t.clip);
    if (!s) return;
    this._preview = null;
    const last = s.frameCount - 1;
    const first = this.frameFor(t, 0);
    const fromItsStart = !t.start;
    t.from = from != null && from > 0 ? Math.min(Math.round(from), last) : null;
    t.to = to != null && to < last ? Math.max(0, Math.round(to)) : null;
    const kept = this.keptOf(t);
    t.start = !fromItsStart && first >= kept.from && first <= kept.to ? first - kept.from : 0;
    this._changed();
  }

  /**
   * While a trim handle of one video is held, that video shows `frame` of its clip whatever
   * the canvas frame is, so the cut can be seen before it is made.
   */
  setPreview(id, frame) {
    this._preview = { id, frame };
    this.touch();
  }

  clearPreview() {
    if (!this._preview) return;
    this._preview = null;
    this.touch();
  }

  /**
   * Makes a tile show `frame` of its own clip at frame i of the canvas. The other videos stay
   * as they are, and from there all of them carry on together. A frame just past the kept
   * part goes round to its other end.
   */
  setFrameAt(t, i, frame) {
    const s = this.sourceOf(t.clip);
    if (!s) return;
    const { from, len } = this.keptOf(t);
    t.start = (((frame - from - this._elapsed(s, i)) % len) + len) % len;
    this.touch();
  }

  /** The pictures have changed: forget the ones that were kept. */
  touch() {
    this._version++;
    this._cache.clear();
  }

  /* ---------- being a clip ---------- */

  getFrame(i) {
    const hit = this._cache.get(i);
    if (hit) return Promise.resolve(hit);
    let p = this._pending.get(i);
    if (!p) {
      p = this._compose(i).finally(() => this._pending.delete(i));
      this._pending.set(i, p);
    }
    return p;
  }

  async _compose(i) {
    for (let attempt = 0; ; attempt++) {
      const version = this._version;
      const tiles = [...this.tiles];
      const pictures = await Promise.all(
        tiles.map(async (t) => {
          const s = this.sourceOf(t.clip);
          if (!s) return null;
          try {
            return await s.getFrame(this.frameFor(t, i));
          } catch (err) {
            console.warn(`A video on the canvas could not be read at frame ${i + 1}:`, err);
            return null;
          }
        }),
      );
      if (this._closed) throw new Error('Canvas was closed');
      // The arrangement changed while the pictures were being fetched: start again with the new one.
      if (version !== this._version && attempt < 20) continue;
      let bitmap;
      try {
        bitmap = this._draw(tiles, pictures);
      } catch (err) {
        // A picture was dropped from memory between fetching and drawing: fetch again.
        if (attempt < 3) continue;
        throw err;
      }
      if (bitmap instanceof Promise) bitmap = await bitmap;
      if (version === this._version) this._cache.set(i, bitmap);
      return bitmap;
    }
  }

  _draw(tiles, pictures) {
    if (!this._surface) {
      this._surface =
        typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(this.width, this.height)
          : Object.assign(document.createElement('canvas'), { width: this.width, height: this.height });
    }
    const surface = this._surface;
    const ctx = surface.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    tiles.forEach((t, k) => {
      const picture = pictures[k];
      if (picture) {
        ctx.drawImage(picture, t.x, t.y, t.w, t.h);
      } else {
        // Say so in the picture itself, so a missing video is never mistaken for a black one.
        ctx.fillStyle = '#1f2d3c';
        ctx.fillRect(t.x, t.y, t.w, t.h);
        ctx.fillStyle = '#a6b7c8';
        ctx.font = `500 ${Math.max(12, Math.min(t.h / 8, this.unit * 2.6))}px "IBM Plex Sans", "Segoe UI", Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${this.nameOf(t.clip)} could not be read here`, t.x + t.w / 2, t.y + t.h / 2, t.w * 0.9);
      }
    });
    return surface.transferToImageBitmap ? surface.transferToImageBitmap() : createImageBitmap(surface);
  }

  prefetch(i) {
    for (const t of this.tiles) this.sourceOf(t.clip)?.prefetch?.(this.frameFor(t, i));
  }

  /** Free the kept pictures, of the canvas and of its videos; everything stays ready to use again. */
  release() {
    this._cache.clear();
    for (const id of new Set(this.tiles.map((t) => t.clip))) this.sourceOf(id)?.release?.();
  }

  close() {
    this._closed = true;
    this._cache.clear();
  }
}
