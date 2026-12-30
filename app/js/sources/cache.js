// Holds decoded frames (ImageBitmaps) for one clip, within a memory budget.
// When full, it drops the frames farthest from the one most recently asked for.

const MB = 1024 * 1024;

function defaultBudget() {
  const gb = typeof navigator !== 'undefined' && navigator.deviceMemory ? navigator.deviceMemory : 4;
  return Math.min(768 * MB, Math.max(256 * MB, gb * 96 * MB));
}

export class FrameCache {
  /**
   * @param {number} width  frame width in pixels
   * @param {number} height frame height in pixels
   * @param {number} [budget] bytes
   */
  constructor(width, height, budget = defaultBudget()) {
    this.map = new Map();
    this.focus = 0;
    this.parts = 1;
    this.resize(width, height, budget);
  }

  resize(width, height, budget = defaultBudget()) {
    this.perFrame = Math.max(1, width * height * 4);
    this.budget = budget;
    this._limit();
  }

  /**
   * Several clips are on screen at once (a canvas of videos): this one may use one part in
   * `parts` of the memory. share(1) gives it everything back.
   */
  share(parts) {
    this.parts = Math.max(1, parts);
    this._limit();
  }

  _limit() {
    this.max = Math.max(12, Math.floor(this.budget / this.parts / this.perFrame));
    this.trim();
  }

  has(i) {
    return this.map.has(i);
  }

  /** Returns the bitmap for frame i, or undefined. Marks i as the frame to protect. */
  get(i) {
    this.focus = i;
    return this.map.get(i);
  }

  peek(i) {
    return this.map.get(i);
  }

  set(i, bitmap) {
    const old = this.map.get(i);
    if (old && old !== bitmap) old.close?.();
    this.map.set(i, bitmap);
    this.trim();
  }

  trim() {
    if (!this.map) return;
    while (this.map.size > this.max) {
      let worst = -1;
      let worstDist = -1;
      for (const k of this.map.keys()) {
        // Frames just ahead of the focus are more useful than frames behind it.
        const d = k >= this.focus ? k - this.focus : (this.focus - k) * 1.5;
        if (d > worstDist) {
          worstDist = d;
          worst = k;
        }
      }
      if (worst < 0) break;
      this.map.get(worst)?.close?.();
      this.map.delete(worst);
    }
  }

  clear() {
    for (const b of this.map.values()) b.close?.();
    this.map.clear();
  }
}

/** An error meaning "this reader can't handle the clip, try the next one". */
export class Unsupported extends Error {
  constructor(message) {
    super(message);
    this.name = 'Unsupported';
  }
}
