// Builds synthetic clips (uncompressed AVI) in memory. No real scan data is involved.
// Used for the bundled sample clip (scripts/make-sample.mjs) and by the self-test page.
// Plain JavaScript with no browser features, so it runs in Node too.

function writeFourcc(dv, off, s) {
  for (let i = 0; i < 4; i++) dv.setUint8(off + i, s.charCodeAt(i));
}

/**
 * @param {object} o
 * @param {number} o.width
 * @param {number} o.height
 * @param {number} o.frames
 * @param {number} o.fps
 * @param {8|24} o.bits   8 = greyscale with a palette, 24 = colour
 * @param {(i:number, px:Uint8Array, w:number, h:number)=>void} o.draw
 *        fills px top-down: one byte per pixel for 8 bits, R,G,B per pixel for 24
 * @returns {Uint8Array} the AVI file
 */
export function makeRawAvi({ width, height, frames, fps, bits = 24, draw }) {
  const bpp = bits / 8;
  const stride = (width * bpp + 3) & ~3;
  const frameBytes = stride * height;
  const palBytes = bits === 8 ? 1024 : 0;
  const strfSize = 40 + palBytes;
  const strlSize = 4 + (8 + 56) + (8 + strfSize);
  const hdrlSize = 4 + (8 + 56) + (8 + strlSize);
  const moviSize = 4 + frames * (8 + frameBytes);
  const idxSize = frames * 16;
  const riffSize = 4 + (8 + hdrlSize) + (8 + moviSize) + (8 + idxSize);
  const out = new Uint8Array(8 + riffSize);
  const dv = new DataView(out.buffer);
  let p = 0;
  const cc = (s) => {
    writeFourcc(dv, p, s);
    p += 4;
  };
  const u32 = (v) => {
    dv.setUint32(p, v >>> 0, true);
    p += 4;
  };
  const u16 = (v) => {
    dv.setUint16(p, v, true);
    p += 2;
  };

  cc('RIFF'); u32(riffSize); cc('AVI ');
  cc('LIST'); u32(hdrlSize); cc('hdrl');
  cc('avih'); u32(56);
  u32(Math.round(1e6 / fps)); u32(frameBytes * Math.ceil(fps)); u32(0); u32(0x10);
  u32(frames); u32(0); u32(1); u32(frameBytes); u32(width); u32(height);
  u32(0); u32(0); u32(0); u32(0);
  cc('LIST'); u32(strlSize); cc('strl');
  cc('strh'); u32(56);
  cc('vids'); cc('DIB '); u32(0); u16(0); u16(0); u32(0);
  u32(1000); u32(Math.round(fps * 1000)); u32(0); u32(frames);
  u32(frameBytes); u32(0xffffffff); u32(0);
  u16(0); u16(0); u16(width); u16(height);
  cc('strf'); u32(strfSize);
  u32(40); u32(width); u32(height); u16(1); u16(bits); u32(0); u32(frameBytes);
  u32(0); u32(0); u32(bits === 8 ? 256 : 0); u32(0);
  if (bits === 8) {
    for (let i = 0; i < 256; i++) {
      out[p++] = i; out[p++] = i; out[p++] = i; out[p++] = 0;
    }
  }
  cc('LIST'); u32(moviSize);
  const moviStart = p;
  cc('movi');

  const px = new Uint8Array(width * height * bpp);
  const offsets = [];
  for (let i = 0; i < frames; i++) {
    px.fill(0);
    draw(i, px, width, height);
    offsets.push(p - moviStart);
    cc('00db'); u32(frameBytes);
    // AVI stores rows bottom-up, and colour as blue, green, red.
    for (let y = 0; y < height; y++) {
      const src = (height - 1 - y) * width * bpp;
      const dst = p + y * stride;
      if (bits === 8) {
        out.set(px.subarray(src, src + width), dst);
      } else {
        for (let x = 0; x < width; x++) {
          out[dst + x * 3] = px[src + x * 3 + 2];
          out[dst + x * 3 + 1] = px[src + x * 3 + 1];
          out[dst + x * 3 + 2] = px[src + x * 3];
        }
      }
    }
    p += frameBytes;
  }
  cc('idx1'); u32(idxSize);
  for (let i = 0; i < frames; i++) {
    cc('00db'); u32(0x10); u32(offsets[i]); u32(frameBytes);
  }
  return out;
}

/* ---------- a tiny 5x7 typeface for burned-in text ---------- */

const GLYPHS = {
  0: '01110 10001 10011 10101 11001 10001 01110',
  1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00010 00100 01000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010',
  5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110',
  7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00010 01100',
  A: '01110 10001 10001 11111 10001 10001 10001',
  C: '01110 10001 10000 10000 10000 10001 01110',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 11001 10101 10011 10001 10001 10001',
  P: '11110 10001 10001 11110 10000 10000 10000',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  Y: '10001 10001 01010 00100 00100 00100 00100',
};

/** Draws text into a pixel buffer. `put(x, y)` sets one pixel. */
function drawText(text, x0, y0, scale, put) {
  let x = x0;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g) {
      const rows = g.split(' ');
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 5; c++) {
          if (rows[r][c] === '1') {
            for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(x + c * scale + dx, y0 + r * scale + dy);
          }
        }
      }
    }
    x += 6 * scale;
  }
}

/* ---------- test pattern: every frame carries its own number as a bar code ---------- */

export const CODE_BITS = 16;
export const CODE_HEIGHT = 20;

/** Colour test frame: a 16-block bar code of the frame number along the top, plus moving shapes. */
export function codedFrame(i, px, w, h) {
  const set = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 3;
    px[o] = r; px[o + 1] = g; px[o + 2] = b;
  };
  // background: a slow diagonal gradient that shifts each frame
  for (let y = CODE_HEIGHT; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = 40 + (((x + y + i * 3) % 128) >> 1);
      set(x, y, v, v, v + 20);
    }
  }
  // bar code
  const bw = Math.floor(w / CODE_BITS);
  for (let b = 0; b < CODE_BITS; b++) {
    const on = (i >> b) & 1;
    const v = on ? 255 : 0;
    for (let y = 0; y < CODE_HEIGHT; y++) for (let x = b * bw; x < (b + 1) * bw; x++) set(x, y, v, v, v);
  }
  // a square that travels across
  const sx = (i * 7) % (w - 40);
  for (let y = h - 70; y < h - 30; y++) for (let x = sx; x < sx + 40; x++) set(x, y, 240, 200, 60);
  // the frame number, readable by eye (counted from 1, as in the app)
  drawText(`FRAME ${i + 1}`, 12, CODE_HEIGHT + 14, 4, (x, y) => set(x, y, 255, 255, 255));
}

/** Greyscale version of the same test frame (one byte per pixel). */
export function codedFrameGrey(i, px, w, h) {
  const rgb = new Uint8Array(w * h * 3);
  codedFrame(i, rgb, w, h);
  for (let k = 0; k < w * h; k++) px[k] = Math.round(rgb[k * 3] * 0.3 + rgb[k * 3 + 1] * 0.59 + rgb[k * 3 + 2] * 0.11);
}

/** Reads the bar code back from RGBA pixel data (as returned by canvas getImageData). */
export function readCode(rgba, w) {
  const bw = Math.floor(w / CODE_BITS);
  const y = CODE_HEIGHT >> 1;
  let value = 0;
  for (let b = 0; b < CODE_BITS; b++) {
    const x = b * bw + (bw >> 1);
    const o = (y * w + x) * 4;
    const lum = (rgba[o] + rgba[o + 1] + rgba[o + 2]) / 3;
    if (lum > 128) value |= 1 << b;
  }
  return value;
}

/* ---------- sample clip: a cartoon of an apical echo view ---------- */

function hash(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise(x, y, z) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const a = hash(xi, yi, z);
  const b = hash(xi + 1, yi, z);
  const c = hash(xi, yi + 1, z);
  const d = hash(xi + 1, yi + 1, z);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/**
 * Greyscale frame of a beating, clearly synthetic "four-chamber" picture.
 * @param {number} total number of frames in one beat
 */
export function echoFrame(i, px, w, h, total) {
  const phase = (i % total) / total;
  // 0 = relaxed, 1 = fully squeezed; squeeze quickly, relax slowly
  const squeeze = phase < 0.35 ? Math.sin((phase / 0.35) * Math.PI * 0.5) : Math.cos(((phase - 0.35) / 0.65) * Math.PI * 0.5);
  const ax = w / 2;
  const ay = h * 0.07;
  const R = h * 0.9;
  const half = Math.PI / 4;

  // chambers, as ellipses: [centre x, centre y, radius x, radius y]
  const lv = [w * 0.565, h * 0.4, w * 0.085 * (1 - 0.3 * squeeze), h * 0.2 * (1 - 0.16 * squeeze)];
  const rv = [w * 0.405, h * 0.42, w * 0.06 * (1 - 0.22 * squeeze), h * 0.17 * (1 - 0.12 * squeeze)];
  const la = [w * 0.585, h * 0.74, w * 0.085 * (1 + 0.18 * squeeze), h * 0.1 * (1 + 0.18 * squeeze)];
  const ra = [w * 0.39, h * 0.74, w * 0.075 * (1 + 0.15 * squeeze), h * 0.095 * (1 + 0.15 * squeeze)];
  const chambers = [lv, rv, la, ra];
  const wall = w * 0.03;

  const inside = (e, x, y, grow = 0) => {
    const dx = (x - e[0]) / (e[2] + grow);
    const dy = (y - e[1]) / (e[3] + grow);
    return dx * dx + dy * dy;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - ax;
      const dy = y - ay;
      const r = Math.hypot(dx, dy);
      const th = Math.atan2(dx, dy);
      if (dy <= 0 || r > R || Math.abs(th) > half) continue; // outside the scan sector

      // speckle that follows the arcs of the beam, shimmering a little each frame
      const sp = noise(th * 150, r * 0.42, i) * 0.6 + noise(th * 60, r * 0.16, i >> 1) * 0.4;

      let level = 46; // background tissue
      let cavity = false;
      for (const e of chambers) {
        const d = inside(e, x, y);
        if (d < 1) {
          cavity = true;
          break;
        }
        if (inside(e, x, y, wall) < 1) level = Math.max(level, 150); // chamber wall
      }
      // the wall between the two sides
      if (!cavity && Math.abs(x - w * 0.485) < wall * 0.55 && y > h * 0.2 && y < h * 0.84) level = Math.max(level, 165);
      // valve leaflets: closed when squeezing, open when relaxed
      const valveY = h * 0.615;
      for (const [cx, span] of [
        [lv[0], w * 0.07],
        [rv[0], w * 0.055],
      ]) {
        const open = 1 - squeeze;
        const off = Math.abs(x - cx);
        if (off < span) {
          const leafY = valveY - open * (span - off) * 0.9;
          if (Math.abs(y - leafY) < 1.6 && off > span * 0.12 * open) {
            level = 215;
            cavity = false;
          }
        }
      }

      let v = cavity ? 10 + sp * 16 : level * (0.45 + sp * 0.95);
      v *= 1 - 0.38 * (r / R); // deeper = dimmer
      if (r > R - 2 || Math.abs(Math.abs(th) - half) < 0.004) v = Math.max(v, 60); // faint sector outline
      px[y * w + x] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }

  const put = (x, y) => {
    if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = 200;
  };
  drawText('SYNTHETIC SAMPLE', 8, 8, 1, put);
  drawText(`FRAME ${String(i + 1).padStart(2, '0')}`, 8, h - 16, 1, put);
  // depth ticks down the right-hand side
  for (let k = 1; k <= 8; k++) {
    const y = Math.round(ay + (R * k) / 8);
    for (let x = w - (k % 2 ? 8 : 13); x < w - 3; x++) put(x, Math.min(h - 1, y));
  }
}
