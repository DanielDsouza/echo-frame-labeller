// Saving a whole clip as an MP4 video, with or without its labels.
//
// The browser's own H.264 encoder does the work where there is one (quick, and nothing
// to load). If it is missing or fails, the built-in converter does the same job more slowly.
// Either way the result is one picture per clip frame at a steady frame rate, which is what
// PowerPoint, phones and other players handle best.

import { drawAnnotations, unitOf } from './annotations.js';
import { writeMp4 } from './mp4writer.js';
import { useConverter, cancelConversion } from './sources/convert.js';
import { baseName } from './export.js';
import { zlibSync } from '../vendor/fflate/browser.js';

/**
 * How generously the video is encoded, in bits per pixel per frame. Echo speckle needs plenty:
 * 0.8 at 800 × 600 keeps the saved picture within about one grey level of the clip.
 * Larger pictures need fewer bits for each pixel.
 */
function bitsPerPixelFor(width, height) {
  return Math.max(0.35, Math.min(0.8, 0.8 * Math.sqrt(480000 / (width * height))));
}

class Stopped extends Error {
  constructor() {
    super('Saving was stopped.');
    this.name = 'AbortError';
  }
}

export const wasStopped = (err) => err?.name === 'AbortError';

/** e.g. "apical4ch_labelled.mp4", or "apical4ch_labelled_frames12-48.mp4" for a trimmed clip */
export function mp4FileName(clipName, { includeLabels, speed, range = null }) {
  const part = range ? `_frames${range.start + 1}-${range.end + 1}` : '';
  return `${baseName(clipName)}${includeLabels ? '_labelled' : ''}${speed < 1 ? '_slow' : ''}${part}.mp4`;
}

/**
 * Works out what the saved video will hold.
 * A label belongs to one frame, which goes by in a fraction of a second, so the video can
 * stay on each labelled frame for a while: that frame is simply repeated.
 * A trimmed clip gives `range`, the first and last frame to keep; only those are saved.
 * @returns {{ fps: number, first: number, repeats: number[], total: number, seconds: number, held: number, keyEvery: number }}
 *   repeats[k] is how many times clip frame first + k goes into the video
 */
export function planMp4({ frameCount, fps, labelledFrames = [], includeLabels, holdSeconds = 0, speed = 1, range = null }) {
  const outFps = fps * speed;
  const extra = includeLabels && holdSeconds > 0 ? Math.max(1, Math.round(holdSeconds * outFps)) : 0;
  const labelled = new Set(includeLabels ? labelledFrames : []);
  const last = Math.max(0, frameCount - 1);
  const first = range ? Math.max(0, Math.min(last, Math.round(range.start))) : 0;
  const end = range ? Math.max(first, Math.min(last, Math.round(range.end))) : last;
  const repeats = [];
  let total = 0;
  let held = 0;
  for (let i = first; i <= end; i++) {
    const n = 1 + (extra && labelled.has(i) ? extra : 0);
    if (n > 1) held++;
    repeats.push(n);
    total += n;
  }
  return {
    fps: outFps,
    first,
    repeats,
    total,
    seconds: total / outFps,
    held,
    // A complete, stand-alone frame about every two seconds lets players jump around.
    keyEvery: Math.max(1, Math.min(60, Math.round(outFps * 2))),
  };
}

/** Draws clip frames, with their labels if wanted, onto one canvas at the size the video will have. */
function makePainter(source, labels, includeLabels, { readBack = false } = {}) {
  // H.264 needs even picture sizes; an odd one gets a single black line added.
  const width = source.width + (source.width % 2);
  const height = source.height + (source.height % 2);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: readBack });
  const unit = unitOf(source);
  return {
    canvas,
    width,
    height,
    /** The picture just painted, as red, green, blue, alpha bytes. */
    pixels: () => ctx.getImageData(0, 0, width, height).data,
    async paint(i) {
      let image;
      try {
        image = await source.getFrame(i);
      } catch (cause) {
        const err = new Error(`Frame ${i + 1} of the clip could not be read. ${cause?.message || ''}`.trim());
        err.final = true; // another encoder would hit the same frame
        throw err;
      }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0);
      const items = includeLabels ? labels.get(i) : [];
      if (items.length) drawAnnotations(ctx, items, unit);
    },
  };
}

/** Lets the page redraw and respond; unlike a timer, this is not slowed down in a background tab. */
const breathe = () =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });

/* ---------- the browser's own encoder ---------- */

// H.264 levels: code, largest picture (in 16×16 blocks), blocks a second, bits a second.
const LEVELS = [
  [0x1f, 3600, 108000, 14e6],
  [0x20, 5120, 216000, 20e6],
  [0x28, 8192, 245760, 20e6],
  [0x29, 8192, 245760, 50e6],
  [0x2a, 8704, 522240, 50e6],
  [0x32, 22080, 589824, 135e6],
  [0x33, 36864, 983040, 240e6],
  [0x34, 36864, 2073600, 240e6],
];

async function pickEncoderConfig(width, height, fps, bitsPerPixel) {
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const perPixel = bitsPerPixel || bitsPerPixelFor(width, height);
  const bitrate = Math.round(Math.min(60e6, Math.max(4e5, width * height * fps * perPixel)));
  const level = LEVELS.find(([, size, rate, bits]) => blocks <= size && blocks * fps <= rate && bitrate <= bits);
  const code = (level ? level[0] : 0x34).toString(16).toUpperCase().padStart(2, '0');
  // "Constrained baseline" H.264 plays everywhere. The software encoder behaves the same on
  // every computer, so it is tried first; a graphics-card encoder is the second choice.
  for (const hardwareAcceleration of ['prefer-software', 'no-preference']) {
    const config = {
      codec: `avc1.42E0${code}`,
      width,
      height,
      bitrate,
      framerate: fps,
      hardwareAcceleration,
      latencyMode: 'quality',
      avc: { format: 'avc' },
    };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

// The numbers MP4 uses for the colour terms the encoder reports.
const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const TRANSFER = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 };
const MATRIX = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 };

function colourCodes(space) {
  if (!space) return null;
  const primaries = PRIMARIES[space.primaries];
  const transfer = TRANSFER[space.transfer];
  const matrix = MATRIX[space.matrix];
  if (!primaries || !transfer || matrix === undefined) return null;
  return { primaries, transfer, matrix, fullRange: !!space.fullRange };
}

function bytesOf(buffer) {
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer.slice(0));
  return new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
}

async function encodeInBrowser({ painter, plan, onProgress, signal, bitsPerPixel }) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('This browser has no video encoder of its own.');
  }
  const { width, height } = painter;
  const config = await pickEncoderConfig(width, height, plan.fps, bitsPerPixel);
  if (!config) throw new Error(`This browser's video encoder cannot make H.264 video at ${width} × ${height}.`);

  const samples = [];
  const keys = [];
  let avcC = null;
  let colour = null;
  let failure = null;
  let lastTime = -1;
  let wake = null;
  const kick = () => {
    const w = wake;
    wake = null;
    if (w) w();
  };

  const encoder = new VideoEncoder({
    output(chunk, meta) {
      if (chunk.timestamp <= lastTime) failure = failure || new Error('The encoder returned frames out of order.');
      lastTime = chunk.timestamp;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      if (chunk.type === 'key') keys.push(samples.length + 1);
      samples.push(data);
      const described = meta?.decoderConfig;
      if (described?.description && !avcC) avcC = bytesOf(described.description);
      if (described?.colorSpace && !colour) colour = colourCodes(described.colorSpace);
    },
    error(err) {
      failure = failure || err;
      kick();
    },
  });
  const onAbort = () => {
    kick();
    try {
      if (encoder.state !== 'closed') encoder.close();
    } catch {
      /* already closed */
    }
  };
  const check = () => {
    if (signal?.aborted) throw new Stopped();
    if (failure) throw failure;
  };
  encoder.addEventListener('dequeue', kick);
  signal?.addEventListener('abort', onAbort);

  try {
    check();
    encoder.configure(config);
    const frameTime = 1e6 / plan.fps; // microseconds
    let done = 0;
    let lastBreath = performance.now();
    for (let i = 0; i < plan.repeats.length; i++) {
      await painter.paint(plan.first + i);
      for (let r = 0; r < plan.repeats[i]; r++) {
        check();
        const frame = new VideoFrame(painter.canvas, {
          timestamp: Math.round(done * frameTime),
          duration: Math.round(frameTime),
        });
        try {
          encoder.encode(frame, { keyFrame: done % plan.keyEvery === 0 });
        } finally {
          frame.close();
        }
        done++;
        // Do not get far ahead of the encoder.
        while (encoder.encodeQueueSize > 3 && !failure && !signal?.aborted) {
          await new Promise((resolve) => {
            wake = resolve;
          });
        }
      }
      onProgress({ phase: 'writing', done, total: plan.total });
      if (performance.now() - lastBreath > 40) {
        await breathe();
        lastBreath = performance.now();
      }
    }
    check();
    await encoder.flush();
    check();
  } catch (err) {
    if (signal?.aborted) throw new Stopped();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    encoder.removeEventListener('dequeue', kick);
    try {
      if (encoder.state !== 'closed') encoder.close();
    } catch {
      /* already closed */
    }
  }

  if (!avcC) throw new Error('The encoder did not describe its video.');
  if (samples.length !== plan.total) {
    throw new Error(`The encoder returned ${samples.length} frames where ${plan.total} were expected.`);
  }
  return writeMp4({ width, height, fps: plan.fps, samples, keys, avcC, colour });
}

/* ---------- the built-in converter, as a fallback ---------- */

// Each frame is handed to the converter as a PNG picture, written here rather than by the
// browser: the browser's own picture writer slows to about one a second whenever the page
// is not on screen, and PNG keeps every pixel exactly.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) crc = CRC_TABLE[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

function encodePng(rgba, width, height, level) {
  const rows = new Uint8Array((width * 3 + 1) * height);
  let to = 0;
  let from = 0;
  for (let y = 0; y < height; y++) {
    rows[to++] = 0; // this row is stored as it is
    for (let x = 0; x < width; x++) {
      rows[to++] = rgba[from];
      rows[to++] = rgba[from + 1];
      rows[to++] = rgba[from + 2];
      from += 4;
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bits per colour
  header[9] = 2; // red, green, blue
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlibSync(rows, { level })),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function encodeWithConverter({ painter, plan, onProgress, signal }) {
  if (signal?.aborted) return Promise.reject(new Stopped());
  const onAbort = () => cancelConversion();
  signal?.addEventListener('abort', onAbort);

  const job = async (ff) => {
    const dir = '/mp4-frames';
    const outPath = '/mp4-out.mp4';
    const logs = [];
    const onLog = ({ message }) => {
      if (typeof message !== 'string') return;
      logs.push(message);
      if (logs.length > 200) logs.shift();
      const m = /frame=\s*(\d+)/.exec(message);
      if (m) onProgress({ phase: 'writing', done: Math.min(plan.total, parseInt(m[1], 10)), total: plan.total });
    };
    const safe = async (fn) => {
      try {
        await fn();
      } catch {
        /* best-effort clean-up */
      }
    };
    ff.on('log', onLog);
    let written = 0;
    // Packing the pictures tightly takes longer than everything else here, so it is only
    // done when the clip is big enough for the loose ones to use a lot of memory.
    const packing = painter.width * painter.height * 3 * plan.total > 256e6 ? 1 : 0;
    try {
      await safe(() => ff.createDir(dir));
      for (let i = 0; i < plan.repeats.length; i++) {
        if (signal?.aborted) throw new Stopped();
        await painter.paint(plan.first + i);
        const bytes = encodePng(painter.pixels(), painter.width, painter.height, packing);
        for (let r = 0; r < plan.repeats[i]; r++) {
          written++;
          // writeFile keeps the bytes it is given, so each file gets its own copy
          await ff.writeFile(`${dir}/f${String(written).padStart(6, '0')}.png`, bytes.slice());
        }
        onProgress({ phase: 'preparing', done: written, total: plan.total });
      }
      if (signal?.aborted) throw new Stopped();
      const code = await ff.exec([
        '-hide_banner',
        '-nostdin',
        '-y',
        '-framerate', String(Number(plan.fps.toFixed(3))),
        '-i', `${dir}/f%06d.png`,
        // The usual colour arrangement for video, and say so in the file.
        '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
        '-colorspace', 'bt709',
        '-color_primaries', 'bt709',
        '-color_trc', 'bt709',
        '-color_range', 'tv',
        '-c:v', 'libx264',
        '-preset', 'superfast',
        '-crf', '15',
        '-pix_fmt', 'yuv420p',
        '-bf', '0',
        '-g', String(plan.keyEvery),
        '-movflags', '+faststart',
        '-an',
        outPath,
      ]);
      if (code !== 0) {
        const tail = logs.filter((l) => l && !/^\s*(frame=|size=)/.test(l)).slice(-2).join(' ');
        throw new Error(`The converter could not write the MP4. ${tail}`.trim());
      }
      const data = await ff.readFile(outPath);
      return new Blob([data], { type: 'video/mp4' });
    } finally {
      ff.off('log', onLog);
      if (!signal?.aborted) {
        await safe(async () => {
          for (const e of await ff.listDir(dir)) if (!e.isDir) await ff.deleteFile(`${dir}/${e.name}`);
        });
        await safe(() => ff.deleteDir(dir));
        await safe(() => ff.deleteFile(outPath));
      }
    }
  };

  return useConverter(job)
    .catch((err) => {
      if (signal?.aborted) throw new Stopped();
      throw err;
    })
    .finally(() => signal?.removeEventListener('abort', onAbort));
}

/* ---------- the one call the app makes ---------- */

/**
 * @param {object} o
 * @param {object} o.source                 the open clip
 * @param {import('./annotations.js').LabelStore} o.labels
 * @param {boolean} o.includeLabels
 * @param {number} [o.holdSeconds]          how long to stay on each labelled frame
 * @param {number} [o.speed]                1, 0.5 or 0.25
 * @param {{ start: number, end: number }|null} [o.range]  a trimmed clip: the first and last frame to save
 * @param {(p: { phase: 'preparing'|'writing', done: number, total: number, engine: string }) => void} [o.onProgress]
 * @param {AbortSignal} [o.signal]
 * @param {'auto'|'browser'|'converter'} [o.engine]  which encoder to use; 'auto' tries the browser's first
 * @returns {Promise<{ blob: Blob, plan: ReturnType<typeof planMp4>, engine: 'browser'|'converter', width: number, height: number, why: string }>}
 */
export async function saveMp4({
  source,
  labels,
  includeLabels,
  holdSeconds = 0,
  speed = 1,
  range = null,
  onProgress = () => {},
  signal,
  engine = 'auto',
  bitsPerPixel = 0,
}) {
  const plan = planMp4({
    frameCount: source.frameCount,
    fps: source.fps,
    labelledFrames: labels.frames(),
    includeLabels,
    holdSeconds,
    speed,
    range,
  });
  const result = (blob, used, painter, why = '') => ({
    blob,
    plan,
    engine: used,
    width: painter.width,
    height: painter.height,
    why,
  });
  const report = (used) => (p) => onProgress({ ...p, engine: used });

  let why = '';
  if (engine !== 'converter') {
    try {
      const painter = makePainter(source, labels, includeLabels);
      const blob = await encodeInBrowser({ painter, plan, onProgress: report('browser'), signal, bitsPerPixel });
      return result(blob, 'browser', painter);
    } catch (err) {
      if (wasStopped(err) || err?.final || engine === 'browser') throw err;
      why = err?.message || String(err);
      console.warn(`Saving with the browser's encoder failed (${why}); using the converter instead.`);
    }
  }
  const painter = makePainter(source, labels, includeLabels, { readBack: true });
  const blob = await encodeWithConverter({ painter, plan, onProgress: report('converter'), signal });
  return result(blob, 'converter', painter, why);
}
