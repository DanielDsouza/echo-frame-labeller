// The bar beside each video's name on a canvas: that video's own clip, first frame to last.
//
// The amber dot is the frame of the video that is on screen now: drag it, or click the bar,
// to give the video another frame. The two handles mark the part of the video that is kept;
// dragging one in trims the video, which then plays only what lies between them. The handles
// stand just outside the first and the last kept frame, so the dot can rest on either of
// those frames with both still in view.

import { drawTrimHandle, HANDLE, MIN_KEPT } from './ruler.js';

const DOT = 6; // radius of the dot
const GAP = DOT + 2; // a handle stands this far outside its frame, so the dot on that frame never covers it
const PAD = GAP + HANDLE + 4; // room at each end for a handle
const HELP = 'The frame of this video only: drag the dot, or click the bar. The handles at the two ends trim this video.';

export class ClipBar {
  /**
   * @param {object} o
   * @param {string} o.label  what the bar is, for screen readers
   * @param {(frame:number, phase:'start'|'move'|'end')=>void} o.onFrame  the dot is moved
   * @param {(which:'start'|'end', frame:number, phase:'start'|'move'|'end'|'cancel', kept:{from:number,to:number})=>void} o.onTrim
   *   a handle is moved: `frame` is where it is now, `kept` the part between the two handles
   */
  constructor({ label, onFrame, onTrim }) {
    const canvas = document.createElement('canvas');
    canvas.className = 'vs-bar';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'slider');
    canvas.setAttribute('aria-label', label);
    canvas.setAttribute('aria-valuemin', '1');
    this.el = canvas;
    this.ctx = canvas.getContext('2d');
    this.onFrame = onFrame;
    this.onTrim = onTrim;
    this.count = 1;
    this.from = 0;
    this.to = 0;
    this.frame = 0;
    this.scrubbing = false;
    this.grab = null; // { which, dx } while a handle is held
    this.hover = null;
    this._colors = null;
    canvas.title = HELP;

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.count < 2) return;
      canvas.setPointerCapture(e.pointerId);
      const which = this._handleAt(e);
      if (which) {
        const at = this._x(which === 'start' ? this.from : this.to);
        this.grab = { which, dx: this._pointerX(e) - at };
        this.draw();
        this.onTrim(which, which === 'start' ? this.from : this.to, 'start', { from: this.from, to: this.to });
        return;
      }
      this.scrubbing = true;
      this._scrub(e, 'start');
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.grab) this._dragTrim(e, 'move');
      else if (this.scrubbing) this._scrub(e, 'move');
      else this._setHover(this._handleAt(e));
    });
    const end = (e, cancelled) => {
      if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (this.grab) {
        const { which } = this.grab;
        if (!cancelled) this._dragTrim(e, 'move');
        const kept = { from: this.from, to: this.to };
        this.grab = null;
        this.draw();
        this.onTrim(which, which === 'start' ? kept.from : kept.to, cancelled ? 'cancel' : 'end', kept);
      } else if (this.scrubbing) {
        this.scrubbing = false;
        this._scrub(e, 'end');
      }
    };
    canvas.addEventListener('pointerup', (e) => end(e, false));
    canvas.addEventListener('pointercancel', (e) => end(e, true));
    canvas.addEventListener('pointerleave', () => {
      if (!this.grab) this._setHover(null);
    });
    // With the keyboard on the bar (reached with Tab), the arrow keys move the dot.
    canvas.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || this.count < 2) return;
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      let frame = null;
      if (by) frame = this.frame + by * (e.shiftKey ? 10 : 1);
      else if (e.key === 'Home') frame = this.from;
      else if (e.key === 'End') frame = this.to;
      if (frame == null) return;
      e.preventDefault();
      e.stopPropagation(); // these keys are this video's alone while the bar has the keyboard
      this.onFrame(Math.max(this.from, Math.min(this.to, frame)), 'end');
    });

    this._observer = new ResizeObserver(() => this.draw());
    this._observer.observe(canvas);
  }

  destroy() {
    this._observer.disconnect();
  }

  /** What the bar shows: how many frames the clip has, the kept part, and the frame on screen. */
  set({ count, from, to, frame }) {
    if (this.grab) return; // a handle is in the hand: the bar leads until it is let go
    if (count === this.count && from === this.from && to === this.to && frame === this.frame) return;
    this.count = count;
    this.from = from;
    this.to = to;
    this.frame = frame;
    this.el.setAttribute('aria-valuemax', String(count));
    this.el.setAttribute('aria-valuenow', String(frame + 1));
    this.el.setAttribute('aria-valuetext', `Frame ${frame + 1} of ${count}`);
    this.draw();
  }

  get trimmed() {
    return this.from > 0 || this.to < this.count - 1;
  }

  _span() {
    return Math.max(1, this.el.clientWidth - PAD * 2);
  }

  _x(frame) {
    if (this.count <= 1) return PAD;
    return PAD + (frame / (this.count - 1)) * this._span();
  }

  _pointerX(e) {
    return e.clientX - this.el.getBoundingClientRect().left;
  }

  _frameAtX(x) {
    if (this.count <= 1) return 0;
    return Math.max(0, Math.min(this.count - 1, Math.round(((x - PAD) / this._span()) * (this.count - 1))));
  }

  /** A handle is held by its tab, which stands outside the kept part; inside it the bar moves the dot. */
  _handleAt(e) {
    if (this.count <= MIN_KEPT) return null; // too short to trim
    const x = this._pointerX(e);
    const xs = this._x(this.from) - GAP;
    const xe = this._x(this.to) + GAP;
    if (x < xs + 1 && x >= xs - HANDLE - 4) return 'start';
    if (x > xe - 1 && x <= xe + HANDLE + 4) return 'end';
    return null;
  }

  _setHover(which) {
    if (which === this.hover) return;
    this.hover = which;
    this.el.style.cursor = which ? 'col-resize' : '';
    this.el.title =
      which === 'start'
        ? 'Start of the part of this video to keep. Drag it to trim the beginning.'
        : which === 'end'
          ? 'End of the part of this video to keep. Drag it to trim the end.'
          : HELP;
    this.draw();
  }

  _scrub(e, phase) {
    const frame = Math.max(this.from, Math.min(this.to, this._frameAtX(this._pointerX(e))));
    this.frame = frame;
    this.draw();
    this.onFrame(frame, phase);
  }

  _dragTrim(e, phase) {
    const { which, dx } = this.grab;
    let frame = this._frameAtX(this._pointerX(e) - dx);
    const gap = MIN_KEPT - 1;
    if (which === 'start') {
      frame = Math.max(0, Math.min(this.to - gap, frame));
      if (frame === this.from && phase === 'move') return;
      this.from = frame;
    } else {
      frame = Math.min(this.count - 1, Math.max(this.from + gap, frame));
      if (frame === this.to && phase === 'move') return;
      this.to = frame;
    }
    this.draw();
    this.onTrim(which, frame, phase, { from: this.from, to: this.to });
  }

  draw() {
    const { el: canvas, ctx } = this;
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

    if (!this._colors) {
      const css = getComputedStyle(canvas);
      const read = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
      this._colors = {
        track: read('--ruler-tick', '#3d536b'),
        quiet: read('--ruler-strong', '#7388a0'),
        keep: read('--ruler-keep', '#e9eff5'),
        dot: read('--ruler-head', '#f4b942'),
        ground: read('--slate-1', '#16212d'),
      };
    }
    const c = this._colors;
    const mid = Math.round(h / 2);
    const one = this.count < 2;
    ctx.globalAlpha = one ? 0.4 : 1;

    // the whole clip, thin; the kept part, thicker
    ctx.fillStyle = c.track;
    ctx.fillRect(PAD - GAP, mid - 1, this._span() + GAP * 2, 2);
    const xs = this._x(this.from) - GAP;
    const xe = this._x(this.to) + GAP;
    const trimmed = this.trimmed;
    if (!one) {
      ctx.fillStyle = trimmed ? c.keep : c.quiet;
      ctx.globalAlpha = trimmed ? 0.5 : 0.45;
      ctx.fillRect(xs, mid - 3, xe - xs, 6);
      ctx.globalAlpha = 1;
    }

    if (this.count > MIN_KEPT) {
      const look = (which, moved) => {
        const held = this.grab?.which === which;
        return { color: held || this.hover === which || moved ? c.keep : c.quiet, strong: held || this.hover === which };
      };
      drawTrimHandle(ctx, xs, -1, mid, look('start', this.from > 0));
      drawTrimHandle(ctx, xe, 1, mid, look('end', this.to < this.count - 1));
    }

    // the frame on screen
    if (!one) {
      const x = this._x(Math.max(this.from, Math.min(this.to, this.frame)));
      ctx.fillStyle = c.ground;
      ctx.beginPath();
      ctx.arc(x, mid, DOT + 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = c.dot;
      ctx.beginPath();
      ctx.arc(x, mid, DOT, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}
