// Playback and frame stepping.
//
// The player never deals in "time": it only ever shows whole frames, identified by number.
// Whatever is on screen is always exactly frame `player.frame` of the clip.
//
// A clip can be trimmed: Play then goes through the kept part only (and loops inside it).
// Stepping and seeking still reach every frame, so the cut can be looked at from both sides.

export class Player extends EventTarget {
  constructor() {
    super();
    this.source = null;
    this.frame = 0; // frame currently on screen
    this.playing = false;
    this.speed = 1;
    this.loop = true;
    this._target = 0; // frame most recently asked for
    this._shown = -1;
    this._busy = false;
    this._stale = false; // the frame on screen has a new picture waiting to be fetched
    this._from = 0; // the part that Play goes through: first and last frame
    this._to = Infinity;
    this._dropPending = false;
    this._raf = 0;
    this._timer = 0;
    this._t0 = 0;
    this._f0 = 0;
    this._tick = this._tick.bind(this);
  }

  get frameCount() {
    return this.source ? this.source.frameCount : 0;
  }

  get fps() {
    return this.source ? this.source.fps : 0;
  }

  setSource(source, startFrame = 0) {
    this.pause();
    this.source = source;
    this._from = 0;
    this._to = Infinity;
    this._shown = -1;
    this._stale = false;
    this._dropPending = false;
    this.frame = 0;
    this._target = 0;
    this._emit('source');
    if (source) this.seek(startFrame);
  }

  /** Play only frames `from` to `to` (both included). Leave them out to play the whole clip again. */
  setRange(from = 0, to = Infinity) {
    if (from === this._from && to === this._to) return;
    this._from = from;
    this._to = to;
    if (this.playing) {
      // carry on from the frame on screen, inside the new part
      this._t0 = performance.now();
      this._f0 = this._target;
    }
  }

  /** The first and last frame that Play goes through. */
  get range() {
    const last = Math.max(0, this.frameCount - 1);
    const from = Math.max(0, Math.min(last, Math.round(this._from)));
    const to = Math.max(from, Math.min(last, this._to === Infinity ? last : Math.round(this._to)));
    return { from, to };
  }

  /** Show exactly frame i (clamped to the clip). */
  seek(i) {
    if (!this.source) return;
    const n = this.source.frameCount;
    this._target = Math.max(0, Math.min(n - 1, Math.round(i)));
    this._pump();
  }

  /**
   * Fetch the frame on screen again, because its picture has changed (the videos on a canvas
   * were rearranged).
   */
  refresh() {
    if (!this.source) return;
    this._stale = true;
    this._pump();
  }

  /** True while a frame that was asked for is still on its way to the screen. */
  get moving() {
    return !!this.source && (this._busy || this._stale || this._shown !== this._target);
  }

  /** Resolves once the frame most recently asked for is on screen. */
  settled() {
    if (!this.source) return Promise.resolve();
    if (!this._busy && !this._stale && this._shown === this._target) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (!this._busy && ((this._shown === this._target && !this._stale) || !this.source)) {
          this.removeEventListener('idle', check);
          resolve();
        }
      };
      this.addEventListener('idle', check);
    });
  }

  step(delta) {
    if (!this.source) return;
    this.pause();
    this.seek(this._target + delta);
  }

  play() {
    if (!this.source || this.playing) return;
    const { from, to } = this.range;
    if (to <= from) return; // a single frame: nothing to play
    // Outside the part that is played, or stopped at its end: start from its beginning.
    if (this._target < from || this._target > to || (this._target >= to && !this.loop)) this.seek(from);
    this.playing = true;
    this._dropPending = false;
    this._t0 = performance.now();
    this._f0 = this._target;
    this._schedule();
    this._emit('state');
  }

  // Normally the screen's own refresh drives playback. Browsers pause that when the window
  // is covered or in the background, so a timer stands by to keep the clip moving.
  _schedule() {
    this._unschedule();
    this._raf = requestAnimationFrame(this._tick);
    this._timer = setTimeout(() => this._tick(performance.now()), 34);
  }

  _unschedule() {
    cancelAnimationFrame(this._raf);
    clearTimeout(this._timer);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this._unschedule();
    // Stay on the frame that is on screen now, not one that was still being fetched.
    if (this._busy && this._shown >= 0) {
      this._dropPending = true;
      this._target = this._shown;
    }
    this._emit('state');
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  setSpeed(speed) {
    this.speed = speed;
    if (this.playing) {
      this._t0 = performance.now();
      this._f0 = this._target;
    }
    this._emit('state');
  }

  setLoop(loop) {
    this.loop = loop;
    this._emit('state');
  }

  _tick(now) {
    this._unschedule();
    if (!this.playing || !this.source) return;
    const { from, to } = this.range;
    let f = this._f0 + Math.floor(((now - this._t0) / 1000) * this.source.fps * this.speed);
    if (f > to || f < from) {
      if (this.loop || f < from) {
        f = from + (Math.max(0, f - from) % (to - from + 1));
        this._f0 = f;
        this._t0 = now;
      } else {
        this.seek(to);
        this.pause();
        return;
      }
    }
    if (f !== this._target) {
      this.seek(f);
      this.source.prefetch?.(f);
    }
    this._schedule();
  }

  async _pump() {
    if (this._busy) return;
    this._busy = true;
    const source = this.source;
    try {
      while (this.source === source && source && (this._target !== this._shown || this._stale)) {
        this._stale = false;
        const t = this._target;
        let bitmap = null;
        let error = null;
        try {
          bitmap = await source.getFrame(t);
        } catch (err) {
          error = err;
        }
        if (this.source !== source) break;
        if (this._dropPending) {
          this._dropPending = false;
          continue;
        }
        this._shown = t;
        this.frame = t;
        this.dispatchEvent(new CustomEvent('frame', { detail: { index: t, bitmap, error } }));
      }
    } finally {
      this._busy = false;
      this._emit('idle');
      // A new clip may have been set while the old one was still fetching.
      if (this.source && this.source !== source && (this._target !== this._shown || this._stale)) this._pump();
    }
  }

  _emit(type) {
    this.dispatchEvent(new Event(type));
  }
}
