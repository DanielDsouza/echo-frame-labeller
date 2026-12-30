// Reads AVI files directly, without converting them.
//
// AVI is a container. This reader handles the two kinds of video that echo machines
// most often put inside one, where every frame is stored whole and on its own:
//   - Motion-JPEG (each frame is a JPEG picture)
//   - uncompressed pictures (8, 16, 24 or 32 bits per pixel)
// Anything else throws Unsupported, and the caller hands the clip to the converter.

import { FrameCache, Unsupported } from './cache.js';
import { BlobFrameSource } from './blobframes.js';

const WINDOW = 64 * 1024;

/** Reads small pieces of a File, keeping one window in memory so sequential reads are cheap. */
class Reader {
  constructor(file) {
    this.file = file;
    this.size = file.size;
    this.start = 0;
    this.buf = null;
  }

  /** @returns {Promise<DataView>} n bytes at offset (fewer at end of file) */
  async view(offset, n) {
    if (!this.buf || offset < this.start || offset + n > this.start + this.buf.byteLength) {
      const len = Math.max(n, WINDOW);
      this.buf = await this.file.slice(offset, Math.min(this.size, offset + len)).arrayBuffer();
      this.start = offset;
    }
    const rel = offset - this.start;
    return new DataView(this.buf, rel, Math.min(n, this.buf.byteLength - rel));
  }
}

function fourcc(dv, off) {
  return String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
}

function printable(id) {
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

/**
 * Reads the AVI headers and builds the list of video frames (file offset and size of each).
 */
export async function parseAvi(file) {
  const r = new Reader(file);
  if (file.size < 12) throw new Unsupported('File is too small to be an AVI');
  const head = await r.view(0, 12);
  if (fourcc(head, 0) !== 'RIFF' || fourcc(head, 8) !== 'AVI ') throw new Unsupported('Not an AVI file');

  const info = {
    width: 0,
    height: 0,
    fps: 0,
    microSecPerFrame: 0,
    video: null, // { index, handler, scale, rate, compression, bitCount, width, height, topDown, palette }
    frames: [],
  };

  let pos = 12;
  let streamCount = 0;

  while (pos + 8 <= file.size) {
    const dv = await r.view(pos, 12);
    if (dv.byteLength < 8) break;
    const id = fourcc(dv, 0);
    const size = dv.getUint32(4, true);
    if (!printable(id)) break;

    if (id === 'RIFF') {
      // A continuation block ("AVIX") in large files: step inside it.
      pos += 12;
      continue;
    }
    if (id === 'LIST' && dv.byteLength >= 12) {
      const type = fourcc(dv, 8);
      if (type === 'hdrl') {
        const len = Math.min(size - 4, 8 * 1024 * 1024, file.size - (pos + 12));
        const body = new DataView(await file.slice(pos + 12, pos + 12 + len).arrayBuffer());
        streamCount = parseHeaderList(body, info, streamCount);
      } else if (type === 'movi') {
        if (!info.video) throw new Unsupported('This AVI has no video stream');
        // A recording that was never finalised can have a zero size here: read to end of file.
        const end = size >= 4 ? Math.min(file.size, pos + 8 + size) : file.size;
        await scanMovi(r, pos + 12, end, info);
        if (size < 4) break;
      }
    }
    pos += 8 + size + (size & 1);
  }

  if (!info.video) throw new Unsupported('This AVI has no video stream');
  if (info.frames.length === 0) throw new Unsupported('No video frames were found in this AVI');

  const v = info.video;
  let fps = v.scale > 0 && v.rate > 0 ? v.rate / v.scale : 0;
  if (!(fps > 0) && info.microSecPerFrame > 0) fps = 1e6 / info.microSecPerFrame;
  if (!(fps >= 0.5 && fps <= 1000)) fps = 30;
  info.fps = fps;
  info.width = v.width || info.width;
  info.height = v.height || info.height;
  return info;
}

function parseHeaderList(dv, info, streamCount) {
  let p = 0;
  while (p + 8 <= dv.byteLength) {
    const id = fourcc(dv, p);
    const size = dv.getUint32(p + 4, true);
    const body = p + 8;
    if (id === 'avih' && body + 40 <= dv.byteLength) {
      info.microSecPerFrame = dv.getUint32(body, true);
      info.width = dv.getUint32(body + 32, true);
      info.height = dv.getUint32(body + 36, true);
    } else if (id === 'LIST' && body + 4 <= dv.byteLength && fourcc(dv, body) === 'strl') {
      const end = Math.min(dv.byteLength, body + size);
      const stream = parseStream(new DataView(dv.buffer, dv.byteOffset + body + 4, end - body - 4));
      if (stream && stream.type === 'vids' && !info.video) info.video = { index: streamCount, ...stream };
      streamCount++;
    }
    p = body + size + (size & 1);
  }
  return streamCount;
}

function parseStream(dv) {
  let p = 0;
  let s = null;
  while (p + 8 <= dv.byteLength) {
    const id = fourcc(dv, p);
    const size = dv.getUint32(p + 4, true);
    const body = p + 8;
    if (id === 'strh' && body + 36 <= dv.byteLength) {
      s = {
        type: fourcc(dv, body),
        handler: fourcc(dv, body + 4),
        scale: dv.getUint32(body + 20, true),
        rate: dv.getUint32(body + 24, true),
      };
    } else if (id === 'strf' && s && s.type === 'vids' && body + 40 <= dv.byteLength) {
      const biSize = dv.getUint32(body, true);
      const height = dv.getInt32(body + 8, true);
      const compressionCode = dv.getUint32(body + 16, true);
      s.width = Math.abs(dv.getInt32(body + 4, true));
      s.height = Math.abs(height);
      s.topDown = height < 0;
      s.bitCount = dv.getUint16(body + 14, true);
      s.compression = compressionCode <= 3 ? compressionCode : fourcc(dv, body + 16);
      if (s.bitCount <= 8) {
        let colours = dv.getUint32(body + 32, true) || 1 << s.bitCount;
        const palStart = body + Math.max(40, biSize);
        colours = Math.min(colours, 256, Math.floor((Math.min(dv.byteLength, body + size) - palStart) / 4));
        const pal = new Uint8Array(256 * 4);
        for (let i = 0; i < 256; i++) {
          if (i < colours) {
            pal[i * 4] = dv.getUint8(palStart + i * 4 + 2); // R
            pal[i * 4 + 1] = dv.getUint8(palStart + i * 4 + 1); // G
            pal[i * 4 + 2] = dv.getUint8(palStart + i * 4); // B
          } else {
            pal[i * 4] = pal[i * 4 + 1] = pal[i * 4 + 2] = i; // grey ramp if no palette stored
          }
          pal[i * 4 + 3] = 255;
        }
        s.palette = pal;
      }
    }
    p = body + size + (size & 1);
  }
  return s;
}

async function scanMovi(r, start, end, info) {
  const want = info.video.index;
  let p = start;
  while (p + 8 <= end) {
    const dv = await r.view(p, 12);
    if (dv.byteLength < 8) break;
    const id = fourcc(dv, 0);
    const size = dv.getUint32(4, true);
    if (!printable(id)) break;
    if (id === 'LIST') {
      // "rec " groups: step inside.
      p += 12;
      continue;
    }
    const kind = id.slice(2);
    if ((kind === 'dc' || kind === 'db') && parseInt(id.slice(0, 2), 16) === want) {
      if (p + 8 + size > r.size) break; // cut-off file: ignore the incomplete last frame
      if (size > 0) {
        info.frames.push({ offset: p + 8, size });
      } else if (info.frames.length > 0) {
        // An empty chunk means "show the previous picture again".
        info.frames.push(info.frames[info.frames.length - 1]);
      }
    }
    p += 8 + size + (size & 1);
  }
}

/* ---------- Motion-JPEG ---------- */

// The standard JPEG Huffman tables (ITU T.81 Annex K). Many AVI Motion-JPEG encoders leave
// them out of each frame to save space; browsers need them, so they are put back.
const DHT = (() => {
  const hex = (s) => s.trim().split(/\s+/).map((h) => parseInt(h, 16));
  const dcLumBits = hex('00 01 05 01 01 01 01 01 01 00 00 00 00 00 00 00');
  const dcChrBits = hex('00 03 01 01 01 01 01 01 01 01 01 00 00 00 00 00');
  const dcVals = hex('00 01 02 03 04 05 06 07 08 09 0A 0B');
  const acLumBits = hex('00 02 01 03 03 02 04 03 05 05 04 04 00 00 01 7D');
  const acLumVals = hex(`
    01 02 03 00 04 11 05 12 21 31 41 06 13 51 61 07 22 71 14 32 81 91 A1 08 23 42 B1 C1 15 52 D1 F0
    24 33 62 72 82 09 0A 16 17 18 19 1A 25 26 27 28 29 2A 34 35 36 37 38 39 3A 43 44 45 46 47 48 49
    4A 53 54 55 56 57 58 59 5A 63 64 65 66 67 68 69 6A 73 74 75 76 77 78 79 7A 83 84 85 86 87 88 89
    8A 92 93 94 95 96 97 98 99 9A A2 A3 A4 A5 A6 A7 A8 A9 AA B2 B3 B4 B5 B6 B7 B8 B9 BA C2 C3 C4 C5
    C6 C7 C8 C9 CA D2 D3 D4 D5 D6 D7 D8 D9 DA E1 E2 E3 E4 E5 E6 E7 E8 E9 EA F1 F2 F3 F4 F5 F6 F7 F8
    F9 FA`);
  const acChrBits = hex('00 02 01 02 04 04 03 04 07 05 04 04 00 01 02 77');
  const acChrVals = hex(`
    00 01 02 03 11 04 05 21 31 06 12 41 51 07 61 71 13 22 32 81 08 14 42 91 A1 B1 C1 09 23 33 52 F0
    15 62 72 D1 0A 16 24 34 E1 25 F1 17 18 19 1A 26 27 28 29 2A 35 36 37 38 39 3A 43 44 45 46 47 48
    49 4A 53 54 55 56 57 58 59 5A 63 64 65 66 67 68 69 6A 73 74 75 76 77 78 79 7A 82 83 84 85 86 87
    88 89 8A 92 93 94 95 96 97 98 99 9A A2 A3 A4 A5 A6 A7 A8 A9 AA B2 B3 B4 B5 B6 B7 B8 B9 BA C2 C3
    C4 C5 C6 C7 C8 C9 CA D2 D3 D4 D5 D6 D7 D8 D9 DA E2 E3 E4 E5 E6 E7 E8 E9 EA F2 F3 F4 F5 F6 F7 F8
    F9 FA`);
  const tables = [
    [0x00, dcLumBits, dcVals],
    [0x10, acLumBits, acLumVals],
    [0x01, dcChrBits, dcVals],
    [0x11, acChrBits, acChrVals],
  ];
  const payload = [];
  for (const [cls, bits, vals] of tables) payload.push(cls, ...bits, ...vals);
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xc4, len >> 8, len & 0xff, ...payload]);
})();

/**
 * Makes one AVI Motion-JPEG frame into a JPEG a browser will accept:
 * trims anything before the JPEG start marker and adds the standard Huffman tables if absent.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array[]} parts to join into a Blob
 */
export function repairJpeg(bytes) {
  let start = 0;
  const limit = Math.min(bytes.length - 1, 64);
  while (start < limit && !(bytes[start] === 0xff && bytes[start + 1] === 0xd8)) start++;
  if (start >= limit) return [bytes]; // no start marker nearby: leave it alone
  if (start > 0) bytes = bytes.subarray(start);

  // Walk the header segments up to the start of the picture data.
  let p = 2;
  let hasTables = false;
  let sos = -1;
  while (p + 4 <= bytes.length) {
    if (bytes[p] !== 0xff) break;
    const marker = bytes[p + 1];
    if (marker === 0xff) {
      p++;
      continue;
    }
    if (marker === 0xc4) hasTables = true;
    if (marker === 0xda) {
      sos = p;
      break;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      p += 2;
      continue;
    }
    p += 2 + ((bytes[p + 2] << 8) | bytes[p + 3]);
  }
  if (hasTables || sos < 0) return [bytes];
  return [bytes.subarray(0, sos), DHT, bytes.subarray(sos)];
}

/* ---------- uncompressed pictures ---------- */

class RawAviSource {
  constructor(file, info) {
    const v = info.video;
    this.file = file;
    this.frames = info.frames;
    this.frameCount = info.frames.length;
    this.fps = info.fps;
    this.width = v.width;
    this.height = v.height;
    this.bitCount = v.bitCount;
    this.topDown = v.topDown;
    this.palette = v.palette || null;
    this.kind = `AVI, uncompressed ${v.bitCount}-bit`;
    this.converted = false;
    this._cache = new FrameCache(this.width, this.height);
    this._pending = new Map();
    this._closed = false;
  }

  async _decode(i) {
    const { offset, size } = this.frames[i];
    const src = new Uint8Array(await this.file.slice(offset, offset + size).arrayBuffer());
    const { width: w, height: h, bitCount } = this;
    const stride = (((w * bitCount + 31) >>> 5) << 2) >>> 0;
    const out = new Uint8ClampedArray(w * h * 4);
    const pal = this.palette;
    for (let y = 0; y < h; y++) {
      const row = (this.topDown ? y : h - 1 - y) * stride;
      if (row + Math.ceil((w * bitCount) / 8) > src.length) {
        // Short frame: leave the missing rows black but opaque.
        for (let x = 0, o = y * w * 4; x < w; x++, o += 4) out[o + 3] = 255;
        continue;
      }
      let o = y * w * 4;
      if (bitCount === 24) {
        for (let x = 0, s = row; x < w; x++, s += 3, o += 4) {
          out[o] = src[s + 2];
          out[o + 1] = src[s + 1];
          out[o + 2] = src[s];
          out[o + 3] = 255;
        }
      } else if (bitCount === 32) {
        for (let x = 0, s = row; x < w; x++, s += 4, o += 4) {
          out[o] = src[s + 2];
          out[o + 1] = src[s + 1];
          out[o + 2] = src[s];
          out[o + 3] = 255;
        }
      } else if (bitCount === 8) {
        for (let x = 0, s = row; x < w; x++, s++, o += 4) {
          const c = src[s] * 4;
          out[o] = pal[c];
          out[o + 1] = pal[c + 1];
          out[o + 2] = pal[c + 2];
          out[o + 3] = 255;
        }
      } else {
        // 16-bit: 5 bits each of red, green, blue
        for (let x = 0, s = row; x < w; x++, s += 2, o += 4) {
          const px = src[s] | (src[s + 1] << 8);
          const r5 = (px >> 10) & 31;
          const g5 = (px >> 5) & 31;
          const b5 = px & 31;
          out[o] = (r5 << 3) | (r5 >> 2);
          out[o + 1] = (g5 << 3) | (g5 >> 2);
          out[o + 2] = (b5 << 3) | (b5 >> 2);
          out[o + 3] = 255;
        }
      }
    }
    return createImageBitmap(new ImageData(out, w, h));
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

  prefetch(i, ahead = 2) {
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

  release() {
    this._cache.clear();
  }

  close() {
    this._closed = true;
    this._cache.clear();
  }
}

/* ---------- entry point ---------- */

const RAW_FOURCCS = new Set(['DIB ', 'RGB ', 'RAW ']);

/**
 * Opens an AVI directly. Throws Unsupported when the video inside needs converting.
 */
export async function openAvi(file) {
  const info = await parseAvi(file);
  const v = info.video;
  const frames = info.frames;

  const isRaw = v.compression === 0 || (typeof v.compression === 'string' && RAW_FOURCCS.has(v.compression.toUpperCase()));
  if (isRaw) {
    if (![8, 16, 24, 32].includes(v.bitCount) || !v.width || !v.height) {
      throw new Unsupported(`Uncompressed AVI with ${v.bitCount} bits per pixel`);
    }
    const src = new RawAviSource(file, info);
    await src.getFrame(0);
    return src;
  }

  // Look at the first frame's bytes rather than trusting the codec name.
  const first = frames[0];
  const sig = new Uint8Array(await file.slice(first.offset, first.offset + Math.min(first.size, 64)).arrayBuffer());
  let jpegAt = -1;
  for (let i = 0; i + 1 < sig.length; i++) {
    if (sig[i] === 0xff && sig[i + 1] === 0xd8) {
      jpegAt = i;
      break;
    }
  }
  const isPng = sig.length >= 8 && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47;

  if (jpegAt < 0 && !isPng) {
    const name = typeof v.compression === 'string' ? v.compression.trim() : `type ${v.compression}`;
    throw new Unsupported(`AVI video encoded as "${name}"`);
  }

  const source = new BlobFrameSource({
    frameCount: frames.length,
    fps: info.fps,
    kind: isPng ? 'AVI, PNG frames' : 'AVI, Motion-JPEG',
    getBlob: async (i) => {
      const f = frames[i];
      if (isPng) return file.slice(f.offset, f.offset + f.size, 'image/png');
      const bytes = new Uint8Array(await file.slice(f.offset, f.offset + f.size).arrayBuffer());
      return new Blob(repairJpeg(bytes), { type: 'image/jpeg' });
    },
  });
  try {
    await source.init();
  } catch (err) {
    source.close();
    throw new Unsupported(`The pictures inside this AVI could not be decoded directly (${err.message || err})`);
  }
  return source;
}
