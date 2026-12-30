// The frame ruler under the picture: one tick per frame, a marker for the frame on screen,
// and a dot above every frame that has labels. Click or drag on it to move through the clip.
//
// Along its top runs the trim bar, with a handle at each end. Dragging a handle in cuts the
// clip down to the part between the two: that part is what Play goes through and what Save as
// MP4 writes. The frames outside it are drawn faint.

const BAND = 18; // height of the trim bar
export const HANDLE = 10; // width of a handle's tab
export const MIN_KEPT = 2; // a trimmed clip keeps at least this many frames

/**
 * Draws a trim handle: an upright edge exactly on its frame at x, with a tab to hold on the
 * outer side (side -1: to the left, 1: to the right). `mid` is the middle of the bar it sits on.
 */
export function drawTrimHandle(ctx, x, side, mid, { color, strong }) {
  const edge = Math.round(x);
  const top = mid - 7;
  const height = 14;
  const left = Math.min(edge, edge + side * HANDLE);
  ctx.fillStyle = color;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(left, top, HANDLE, height, side < 0 ? [3, 0, 0, 3] : [0, 3, 3, 0]);
  else ctx.rect(left, top, HANDLE, height);
  ctx.fill();
  if (strong) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.45;
    ctx.strokeRect(left - 1.5, top - 1.5, HANDLE + 3, height + 3);
    ctx.globalAlpha = 1;
  }
  // two grip lines on the tab
  ctx.fillStyle = 'rgba(15, 24, 34, 0.75)';
  const gx = Math.round(edge + side * (HANDLE / 2));
  ctx.fillRect(gx - 2, mid - 3, 1, 6);
  ctx.fillRect(gx + 1, mid - 3, 1, 6);
}

export class Ruler {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} o
   * @param {(frame:number, phase:'start'|'move'|'end')=>void} o.onScrub
   * @param {(which:'start'|'end', frame:number, phase:'start'|'move'|'end')=>void} [o.onTrim]
   *   a trim handle is being dragged: `frame` is the first (or last) frame to keep
   */
  constructor(canvas, { onScrub, onTrim = () => {} }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onScrub = onScrub;
    this.onTrim = onTrim;
    this.count = 0;
    this.frame = 0;
    this.marks = [];
    this.trimStart = 0; // first and last frame of the part that is kept
    this.trimEnd = 0;
    this.dragging = false;
    this.grab = null; // { which, dx } while a trim handle is held
    this.hover = null; // the trim handle under the mouse: 'start', 'end' or null
    this.pad = 14;

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.count < 1) return;
      const which = this._handleAt(e);
      if (which) {
        const rect = canvas.getBoundingClientRect();
        const at = this._x(which === 'start' ? this.trimStart : this.trimEnd);
        this.grab = { which, dx: e.clientX - rect.left - at };
        canvas.setPointerCapture(e.pointerId);
        this.onTrim(which, which === 'start' ? this.trimStart : this.trimEnd, 'start');
        this.draw();
        return;
      }
      this.dragging = true;
      canvas.setPointerCapture(e.pointerId);
      this.onScrub(this._frameAt(e), 'start');
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.grab) {
        this._dragTrim(e, 'move');
        return;
      }
      if (this.dragging) {
        this.onScrub(this._frameAt(e), 'move');
        return;
      }
      this._setHover(this._handleAt(e));
    });
    const end = (e) => {
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (this.grab) {
        this._dragTrim(e, 'end');
        this.grab = null;
        this._setHover(this._handleAt(e));
        this.draw();
        return;
      }
      if (!this.dragging) return;
      this.dragging = false;
      this.onScrub(this._frameAt(e), 'end');
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', () => {
      if (!this.grab) this._setHover(null);
    });

    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  setClip(count) {
    this.count = count;
    this.frame = 0;
    this.marks = [];
    this.trimStart = 0;
    this.trimEnd = Math.max(0, count - 1);
    this.grab = null;
    this.draw();
  }

  setFrame(frame) {
    this.frame = frame;
    this.canvas.setAttribute('aria-valuenow', String(frame + 1));
    this.canvas.setAttribute('aria-valuetext', `Frame ${frame + 1} of ${this.count}`);
    this.draw();
  }

  setMarks(frames) {
    this.marks = frames;
    this.draw();
  }

  /** The part of the clip that is kept: its first and last frame. The whole clip is 0 and count - 1. */
  setTrim(start, end) {
    const last = Math.max(0, this.count - 1);
    const s = Math.max(0, Math.min(last, start));
    const e = Math.max(s, Math.min(last, end));
    if (s === this.trimStart && e === this.trimEnd) return;
    this.trimStart = s;
    this.trimEnd = e;
    this.draw();
  }

  get trimmed() {
    return this.count > 1 && (this.trimStart > 0 || this.trimEnd < this.count - 1);
  }

  _span() {
    return Math.max(1, this.canvas.clientWidth - this.pad * 2);
  }

  _x(frame) {
    if (this.count <= 1) return this.pad + this._span() / 2;
    return this.pad + (frame / (this.count - 1)) * this._span();
  }

  _frameAtX(x) {
    if (this.count <= 1) return 0;
    const t = (x - this.pad) / this._span();
    return Math.max(0, Math.min(this.count - 1, Math.round(t * (this.count - 1))));
  }

  _frameAt(e) {
    return this._frameAtX(e.clientX - this.canvas.getBoundingClientRect().left);
  }

  /** Which trim handle is under the pointer: 'start', 'end' or null. */
  _handleAt(e) {
    if (this.count < MIN_KEPT + 1) return null; // too short to trim
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (y > BAND + 3) return null;
    const xs = this._x(this.trimStart);
    const xe = this._x(this.trimEnd);
    // The start handle's tab hangs to the left of its frame, the end handle's to the right.
    const onStart = x >= xs - HANDLE - 5 && x <= xs + 4;
    const onEnd = x >= xe - 4 && x <= xe + HANDLE + 5;
    if (onStart && onEnd) return x < (xs + xe) / 2 ? 'start' : 'end';
    return onStart ? 'start' : onEnd ? 'end' : null;
  }

  _setHover(which) {
    if (which === this.hover) return;
    this.hover = which;
    this.canvas.style.cursor = which ? 'col-resize' : '';
    this.canvas.title =
      which === 'start'
        ? 'Start of the part to keep. Drag it to trim the beginning.'
        : which === 'end'
          ? 'End of the part to keep. Drag it to trim the end.'
          : '';
    this.draw();
  }

  _dragTrim(e, phase) {
    const { which, dx } = this.grab;
    const rect = this.canvas.getBoundingClientRect();
    let frame = this._frameAtX(e.clientX - rect.left - dx);
    const gap = MIN_KEPT - 1;
    if (which === 'start') {
      frame = Math.max(0, Math.min(this.trimEnd - gap, frame));
      this.trimStart = frame;
    } else {
      frame = Math.min(this.count - 1, Math.max(this.trimStart + gap, frame));
      this.trimEnd = frame;
    }
    this.draw();
    this.onTrim(which, frame, phase);
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const css = getComputedStyle(canvas);
    const tickColor = css.getPropertyValue('--ruler-tick').trim() || '#3a4d62';
    const strongColor = css.getPropertyValue('--ruler-strong').trim() || '#6f8397';
    const textColor = css.getPropertyValue('--ruler-text').trim() || '#9fb1c3';
    const headColor = css.getPropertyValue('--ruler-head').trim() || '#f4b942';
    const markColor = css.getPropertyValue('--ruler-mark').trim() || '#58c7d8';
    const keepColor = css.getPropertyValue('--ruler-keep').trim() || '#e9eff5';

    const base = h - 15; // ticks hang down from here; numbers sit below
    const n = this.count;
    if (n < 1) {
      ctx.fillStyle = tickColor;
      ctx.fillRect(this.pad, base, this._span(), 1);
      return;
    }

    const trimmed = this.trimmed;
    const xs = this._x(this.trimStart);
    const xe = this._x(this.trimEnd);
    const kept = (f) => f >= this.trimStart && f <= this.trimEnd;
    const FAINT = 0.32; // how strongly the frames that are cut off are drawn

    // Choose how many frames each tick stands for, so ticks never crowd.
    const perFrame = n > 1 ? this._span() / (n - 1) : this._span();
    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
    const tickStep = steps.find((s) => s * perFrame >= 5) || 1000;
    const labelStep = steps.find((s) => s >= tickStep && s * perFrame >= 46) || tickStep * 10;

    ctx.fillStyle = tickColor;
    if (trimmed) {
      ctx.globalAlpha = FAINT;
      ctx.fillRect(this.pad, base, this._span(), 1);
      ctx.globalAlpha = 1;
      ctx.fillRect(xs, base, xe - xs, 1);
    } else {
      ctx.fillRect(this.pad, base, this._span(), 1);
    }

    ctx.font = '500 11px "IBM Plex Sans", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (let f = 0; f < n; f += tickStep) {
      const number = f + 1; // frames are counted from 1 on screen
      const major = number === 1 || number % labelStep === 0;
      const x = Math.round(this._x(f)) + 0.5;
      ctx.globalAlpha = kept(f) ? 1 : FAINT;
      ctx.fillStyle = major ? strongColor : tickColor;
      ctx.fillRect(x - 0.5, base - (major ? 11 : 6), 1, major ? 11 : 6);
      // Frame 1 is always numbered; skip a number that would sit right next to it.
      const crowdsFirst = number !== 1 && f * perFrame < 34;
      if (major && !crowdsFirst) {
        ctx.fillStyle = textColor;
        ctx.fillText(String(number), x, h - 2);
      }
    }

    // Labelled frames
    ctx.fillStyle = markColor;
    for (const f of this.marks) {
      if (f < 0 || f >= n) continue;
      ctx.globalAlpha = kept(f) ? 1 : FAINT;
      const x = this._x(f);
      ctx.beginPath();
      ctx.arc(x, base - 17, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // The trim bar: the whole clip as a thin line, the kept part as a bar, a handle at each end.
    if (n > MIN_KEPT) {
      const mid = Math.round(BAND / 2);
      ctx.fillStyle = tickColor;
      ctx.fillRect(this.pad, mid - 1, this._span(), 2);
      ctx.fillStyle = keepColor;
      ctx.globalAlpha = trimmed ? 0.5 : 0.16;
      ctx.fillRect(xs, mid - 3, Math.max(1, xe - xs), 6);
      ctx.globalAlpha = 1;
      drawTrimHandle(ctx, xs, -1, mid, this._handleLook('start', trimmed, keepColor, strongColor));
      drawTrimHandle(ctx, xe, 1, mid, this._handleLook('end', trimmed, keepColor, strongColor));
    }

    // Frame on screen
    const x = Math.round(this._x(this.frame)) + 0.5;
    const top = n > MIN_KEPT ? BAND : 0;
    ctx.fillStyle = headColor;
    ctx.fillRect(x - 1, top + 3, 2, base - top - 3);
    ctx.beginPath();
    ctx.moveTo(x - 6, top + 2);
    ctx.lineTo(x + 6, top + 2);
    ctx.lineTo(x, top + 10);
    ctx.closePath();
    ctx.fill();
  }

  _handleLook(which, trimmed, keepColor, quietColor) {
    const held = this.grab?.which === which;
    const moved = which === 'start' ? this.trimStart > 0 : this.trimEnd < this.count - 1;
    // Quiet while the whole clip is kept; bright once it has been moved, or the mouse is on it.
    return { color: held || this.hover === which || moved ? keepColor : quietColor, strong: held || this.hover === which };
  }
}
