// A clip whose frames are each a stand-alone picture (JPEG or PNG).
// Used for Motion-JPEG AVI files and for clips that went through the converter.

import { FrameCache } from './cache.js';

export class BlobFrameSource {
  /**
   * @param {object} o
   * @param {number} o.frameCount
   * @param {number} o.fps
   * @param {string} o.kind       plain description of how the clip was read
   * @param {(i:number)=>Blob|Promise<Blob>} o.getBlob
   * @param {boolean} [o.converted]
   */
  constructor({ frameCount, fps, kind, getBlob, converted = false }) {
    this.frameCount = frameCount;
    this.fps = fps;
    this.kind = kind;
    this.converted = converted;
    this.width = 0;
    this.height = 0;
    this._getBlob = getBlob;
    this._pending = new Map();
    this._cache = new FrameCache(1, 1);
    this._closed = false;
  }

  /** Decodes the first frame to learn the picture size. Throws if it can't be decoded. */
  async init() {
    const first = await this._decode(0);
    this.width = first.width;
    this.height = first.height;
    this._cache.resize(this.width, this.height);
    this._cache.set(0, first);
    return this;
  }

  async _decode(i) {
    const blob = await this._getBlob(i);
    return createImageBitmap(blob);
  }

  getFrame(i) {
    const hit = this._cache.get(i);
    if (hit) return Promise.resolve(hit);
    let p = this._pending.get(i);
    if (!p) {
      p = this._decode(i)
        .then((bmp) => {
          if (this._closed) {
            bmp.close?.();
            throw new Error('Clip was closed');
          }
          this._cache.set(i, bmp);
          return bmp;
        })
        .finally(() => this._pending.delete(i));
      this._pending.set(i, p);
    }
    return p;
  }

  /** Warm up the next few frames so playback doesn't wait on decoding. */
  prefetch(i, ahead = 3) {
    for (let k = 1; k <= ahead; k++) {
      const j = (i + k) % this.frameCount;
      if (!this._cache.has(j) && !this._pending.has(j)) {
        const focus = this._cache.focus;
        this.getFrame(j).catch(() => {});
        this._cache.focus = focus;
      }
    }
  }

  /** How much memory the clip may use for decoded frames: one part in `parts` (see FrameCache.share). */
  shareMemory(parts) {
    this._cache.share(parts);
  }

  /** Free decoded frames but keep the clip ready to use again. */
  release() {
    this._cache.clear();
  }

  close() {
    this._closed = true;
    this._cache.clear();
  }
}
