#!/usr/bin/env node
// Draws the app's icon (an echo sector with a label arrow pointing into it) and writes it as
// installer/app.ico, used by the shortcuts, and app/favicon.ico, used by the browser tab.
//
//   node scripts/make-icon.mjs
//   node scripts/make-icon.mjs --preview some.png    also write the 256-pixel picture as a PNG

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const PANEL = hex('#16212d');
const EDGE = hex('#0f1822');
const FAN_NEAR = hex('#d3dde7');
const FAN_FAR = hex('#7890a8');
const AMBER = hex('#f4b942');

const APEX = [0.5, 0.15];
const HALF_ANGLE = (37 * Math.PI) / 180;
const R_NEAR = 0.085;
const R_FAR = 0.675;
const TAIL = [0.895, 0.245];
const TIP = [0.535, 0.6];
const SHAFT = 0.092;
const HEAD_LENGTH = 0.225;
const HEAD_HALF = 0.132;
const OUTLINE = 0.04;

function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// The arrow: a shaft that stops where the head begins, and a triangular head.
const len = Math.hypot(TIP[0] - TAIL[0], TIP[1] - TAIL[1]);
const ux = (TIP[0] - TAIL[0]) / len;
const uy = (TIP[1] - TAIL[1]) / len;
const BASE = [TIP[0] - ux * HEAD_LENGTH, TIP[1] - uy * HEAD_LENGTH];
const HEAD = [TIP, [BASE[0] - uy * HEAD_HALF, BASE[1] + ux * HEAD_HALF], [BASE[0] + uy * HEAD_HALF, BASE[1] - ux * HEAD_HALF]];

/** How far a point is outside the arrow (0 or less: inside). */
function arrowDistance(x, y) {
  const shaft = segmentDistance(x, y, TAIL[0], TAIL[1], BASE[0], BASE[1]) - SHAFT / 2;
  let inside = true;
  let edge = Infinity;
  for (let i = 0; i < 3; i++) {
    const [ax, ay] = HEAD[i];
    const [bx, by] = HEAD[(i + 1) % 3];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) inside = false;
    edge = Math.min(edge, segmentDistance(x, y, ax, ay, bx, by));
  }
  return Math.min(shaft, inside ? -edge : edge);
}

function inPanel(x, y) {
  const inset = 0.03;
  const radius = 0.21;
  const qx = Math.abs(x - 0.5) - (0.5 - inset - radius);
  const qy = Math.abs(y - 0.5) - (0.5 - inset - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) <= radius;
}

/** The colour at one point of the unit square, or null where the icon is see-through. */
function colourAt(x, y) {
  if (!inPanel(x, y)) return null;
  const arrow = arrowDistance(x, y);
  if (arrow <= 0) return AMBER;
  if (arrow <= OUTLINE) return EDGE;
  const dx = x - APEX[0];
  const dy = y - APEX[1];
  const r = Math.hypot(dx, dy);
  if (r >= R_NEAR && r <= R_FAR && Math.abs(Math.atan2(dx, dy)) <= HALF_ANGLE) {
    const t = (r - R_NEAR) / (R_FAR - R_NEAR);
    return FAN_NEAR.map((c, i) => c + (FAN_FAR[i] - c) * t);
  }
  return PANEL;
}

/** RGBA pixels of the icon at one size, each pixel the average of a 6 x 6 grid of samples. */
function draw(size) {
  const N = 6;
  const out = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const c = colourAt((px + (sx + 0.5) / N) / size, (py + (sy + 0.5) / N) / size);
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            a += 1;
          }
        }
      }
      const o = (py * size + px) * 4;
      if (a) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round((a / (N * N)) * 255);
      }
    }
  }
  return out;
}

function png(rgba, size) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), out.length - 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rows.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The classic icon picture: a bottom-up BGRA bitmap followed by a 1-bit "see-through" mask. */
function bitmap(rgba, size) {
  const maskRow = Math.ceil(size / 32) * 4;
  const out = Buffer.alloc(40 + size * size * 4 + maskRow * size);
  out.writeUInt32LE(40, 0);
  out.writeInt32LE(size, 4);
  out.writeInt32LE(size * 2, 8); // picture and mask together
  out.writeUInt16LE(1, 12);
  out.writeUInt16LE(32, 14);
  out.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  for (let y = 0; y < size; y++) {
    const from = (size - 1 - y) * size * 4;
    for (let x = 0; x < size; x++) {
      const o = 40 + (y * size + x) * 4;
      out[o] = rgba[from + x * 4 + 2];
      out[o + 1] = rgba[from + x * 4 + 1];
      out[o + 2] = rgba[from + x * 4];
      out[o + 3] = rgba[from + x * 4 + 3];
      if (rgba[from + x * 4 + 3] === 0) out[40 + size * size * 4 + y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

function ico(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let at = head.length;
  pictures.forEach(({ size, data }, i) => {
    const o = 6 + i * 16;
    head[o] = size >= 256 ? 0 : size;
    head[o + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(data.length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += data.length;
  });
  return Buffer.concat([head, ...pictures.map((p) => p.data)]);
}

const pictures = SIZES.map((size) => {
  const rgba = draw(size);
  return { size, data: size >= 256 ? png(rgba, size) : bitmap(rgba, size) };
});
const file = ico(pictures);
writeFileSync(path.join(ROOT, 'installer', 'app.ico'), file);
writeFileSync(path.join(ROOT, 'app', 'favicon.ico'), file);
console.log(`Wrote installer/app.ico and app/favicon.ico (${SIZES.join(', ')} pixels, ${file.length} bytes)`);

const preview = process.argv.indexOf('--preview');
if (preview > 0 && process.argv[preview + 1]) {
  // The sizes side by side on a mid-grey card, to judge the small ones too.
  const show = [256, 64, 48, 32, 24, 16];
  const pad = 16;
  const W = show.reduce((w, s) => w + s + pad, pad);
  const H = 256 + pad * 2;
  const card = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) card.set(i % W < W / 2 ? [236, 239, 242, 255] : [40, 44, 52, 255], i * 4);
  let x0 = pad;
  for (const s of show) {
    const rgba = draw(s);
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const a = rgba[(y * s + x) * 4 + 3] / 255;
        const o = ((pad + y) * W + x0 + x) * 4;
        for (let c = 0; c < 3; c++) card[o + c] = Math.round(rgba[(y * s + x) * 4 + c] * a + card[o + c] * (1 - a));
      }
    }
    x0 += s + pad;
  }
  // png() takes a square; write the card as its own PNG here
  const rows = Buffer.alloc(H * (W * 4 + 1));
  for (let y = 0; y < H; y++) rows.set(card.subarray(y * W * 4, (y + 1) * W * 4), y * (W * 4 + 1) + 1);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), out.length - 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0);
  head.writeUInt32BE(H, 4);
  head.set([8, 6, 0, 0, 0], 8);
  writeFileSync(
    process.argv[preview + 1],
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]),
  );
  console.log(`Wrote the preview ${process.argv[preview + 1]}`);
}
