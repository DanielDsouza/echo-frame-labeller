// Self-test: checks that the security rule is in force, then makes a clip in each kind of video
// file and checks frame-exact reading, saving as MP4 (whole and trimmed), pictures, and
// canvases of several videos.
// Every test frame carries its number as a bar code along the top (see synth.js).

import { makeRawAvi, codedFrame, codedFrameGrey, readCode, CODE_HEIGHT } from './synth.js';
import { openClip } from '../sources/index.js';
import { parseAvi, repairJpeg } from '../sources/avi.js';
import { openConverted, loadConverter, workerAddress } from '../sources/convert.js';
import { saveMp4 } from '../video-export.js';
import { LabelStore } from '../annotations.js';
import { Board } from '../sources/board.js';
import { carryLabels } from '../canvas-labels.js';

const W = 320;
const H = 240;
const N = 40;
const FPS = 25;

const rows = document.getElementById('rows');
const summary = document.getElementById('summary');
const runBtn = document.getElementById('run');

const scratch = document.createElement('canvas');
const sctx = scratch.getContext('2d', { willReadFrequently: true });

function addRow(name) {
  const tr = document.createElement('tr');
  const cells = ['', '', '', '', '', ''].map(() => document.createElement('td'));
  cells[0].textContent = name;
  cells[4].textContent = 'waiting';
  cells[4].className = 'wait';
  tr.append(...cells);
  rows.append(tr);
  return cells;
}

async function makeFfmpeg() {
  const { FFmpeg } = await import('../../vendor/ffmpeg/index.js');
  const ff = new FFmpeg();
  const log = [];
  ff.on('log', ({ message }) => {
    log.push(message);
    if (log.length > 60) log.shift();
  });
  await loadConverter(ff); // started the way the app starts it
  ff.recent = log;
  return ff;
}

/* ---------- the security rule ---------- */

// The rule (a Content-Security-Policy) is what stops this app sending a clip anywhere. The
// checks below try to reach another address and pass only if the browser refuses. The address
// is a reserved name that leads nowhere, so nothing is reached even where the rule is missing.
const ELSEWHERE = 'https://example.invalid/echo-frame-labeller-self-test';
const RULE_CHECK = 'Security rule: nothing can be sent to another address, by the page or by the converter';

const ruleIn = (html) =>
  new DOMParser().parseFromString(html, 'text/html').querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
const tidyRule = (rule) =>
  (rule || '')
    .split(';')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('; ');

/** Tries to reach another address from this page: true if the rule stopped it. */
async function pageIsStopped() {
  let stopped = false;
  const seen = () => (stopped = true);
  document.addEventListener('securitypolicyviolation', seen);
  try {
    await fetch(ELSEWHERE, { mode: 'no-cors', cache: 'no-store' });
  } catch {
    /* stopped by the rule, or the address leads nowhere */
  }
  await new Promise((done) => setTimeout(done, 60));
  document.removeEventListener('securitypolicyviolation', seen);
  return stopped;
}

/** The same from inside a background worker started the way the converter's worker is. */
function workerIsStopped() {
  return new Promise((resolve, reject) => {
    const address = workerAddress(new URL('./rule-probe.js', import.meta.url).href);
    const worker = new Worker(address, { type: 'module' });
    const finish = (settle, value) => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(address);
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('the test worker did not answer')), 8000);
    worker.onmessage = (e) => finish(resolve, !!e.data?.stopped);
    worker.onerror = (e) => finish(reject, new Error(`the test worker did not start${e.message ? ` (${e.message})` : ''}`));
    worker.postMessage(ELSEWHERE);
  });
}

async function ruleTest(result) {
  const problems = [];
  const here = tidyRule(document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content);
  let sent = '';
  let labeller = '';
  try {
    sent = tidyRule((await fetch(location.href, { cache: 'no-store' })).headers.get('Content-Security-Policy'));
    labeller = tidyRule(ruleIn(await (await fetch('./index.html', { cache: 'no-store' })).text()));
  } catch (err) {
    problems.push(`the pages could not be read back (${err?.message || err})`);
  }
  result.kind = sent ? 'Sent by the server, and written in the pages' : 'Written in the pages (this host sends none)';
  if (!here) problems.push('this page does not carry the rule');
  if (!labeller) problems.push('the labeller page does not carry the rule');
  else if (here && labeller !== here) problems.push('the labeller page and this page carry different rules');
  if (sent && here && sent !== here) problems.push('the rule the server sends is not the one written in the pages (server.mjs, index.html and selftest.html must match)');
  if (!(await pageIsStopped())) problems.push('the page was not stopped from reaching another address');
  if (!(await workerIsStopped())) problems.push("the converter's background worker was not stopped from reaching another address");
  return problems;
}

async function transcode(ff, input, args, outName) {
  await ff.writeFile('src.avi', input.slice()); // writeFile takes ownership of the bytes it is given
  const code = await ff.exec(['-hide_banner', '-y', '-i', 'src.avi', ...args, outName]);
  if (code !== 0) throw new Error(`could not make the test clip: ${ff.recent.slice(-2).join(' ')}`);
  const out = await ff.readFile(outName);
  await ff.deleteFile(outName);
  return out;
}

async function codeOf(source, i) {
  const bmp = await source.getFrame(i);
  if (scratch.width !== bmp.width || scratch.height !== bmp.height) {
    scratch.width = bmp.width;
    scratch.height = bmp.height;
  }
  sctx.drawImage(bmp, 0, 0);
  return readCode(sctx.getImageData(0, 0, bmp.width, CODE_HEIGHT).data, bmp.width);
}

function shuffled(n) {
  // fixed pseudo-random order, the same on every run
  const a = [...Array(n).keys()];
  let seed = 12345;
  for (let i = n - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const j = seed % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Jump around, then play forwards, then step backwards: every request must give its own frame. */
async function checkFrames(source) {
  const n = source.frameCount;
  const wrong = [];
  const orders = [shuffled(n), [...Array(n).keys()], [...Array(n).keys()].reverse()];
  for (const order of orders) {
    for (const i of order) {
      const got = await codeOf(source, i);
      if (got !== i) wrong.push(`asked for ${i + 1}, got ${got + 1}`);
      if (wrong.length > 4) return wrong;
    }
  }
  // Drop everything decoded so far and ask again from a cold start.
  source.release?.();
  for (const i of [n - 1, 0, n >> 1]) {
    const got = await codeOf(source, i);
    if (got !== i) wrong.push(`after a reset, asked for ${i + 1}, got ${got + 1}`);
  }
  return wrong;
}

function stripHuffmanTables(bytes) {
  const parts = [];
  let p = 2;
  let last = 0;
  while (p + 4 <= bytes.length && bytes[p] === 0xff) {
    const marker = bytes[p + 1];
    if (marker === 0xda) break;
    const len = 2 + ((bytes[p + 2] << 8) | bytes[p + 3]);
    if (marker === 0xc4) {
      parts.push(bytes.subarray(last, p));
      last = p + len;
    }
    p += len;
  }
  parts.push(bytes.subarray(last));
  const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of parts) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

async function pixels(blob) {
  const bmp = await createImageBitmap(blob);
  scratch.width = bmp.width;
  scratch.height = bmp.height;
  sctx.drawImage(bmp, 0, 0);
  return sctx.getImageData(0, 0, bmp.width, bmp.height).data;
}

/** Removes the Huffman tables from real Motion-JPEG frames and checks the app puts them back correctly. */
async function tablesTest(mjpegAvi) {
  const file = new File([mjpegAvi], 'tables.avi');
  const info = await parseAvi(file);
  let checked = 0;
  for (const i of [0, info.frames.length >> 1, info.frames.length - 1]) {
    const f = info.frames[i];
    const original = new Uint8Array(await file.slice(f.offset, f.offset + f.size).arrayBuffer());
    const stripped = stripHuffmanTables(original);
    if (stripped.length === original.length) throw new Error('the test frame had no tables to remove');
    let failedWithout = false;
    try {
      await createImageBitmap(new Blob([stripped], { type: 'image/jpeg' }));
    } catch {
      failedWithout = true;
    }
    const a = await pixels(new Blob([original], { type: 'image/jpeg' }));
    const b = await pixels(new Blob(repairJpeg(stripped), { type: 'image/jpeg' }));
    if (a.length !== b.length) throw new Error('repaired picture has a different size');
    for (let k = 0; k < a.length; k++) {
      if (a[k] !== b[k]) throw new Error(`repaired frame ${i + 1} differs from the original`);
    }
    checked++;
    if (!failedWithout && i === 0) console.info('note: this browser decoded a JPEG without tables on its own');
  }
  return `${checked} frames repaired, identical to the originals`;
}

/* ---------- saving a clip as MP4 ---------- */

const LABEL_FRAME = 5; // the one frame that carries a label in the labelled test
const LABEL_AT = { x: 150, y: 120 }; // a point on that label

/** A stand-in clip one pixel narrower and shorter, because H.264 cannot store odd sizes as they are. */
function oddSized(source) {
  const width = source.width - 1;
  const height = source.height - 1;
  return {
    width,
    height,
    frameCount: source.frameCount,
    fps: source.fps,
    getFrame: async (i) => createImageBitmap(await source.getFrame(i), 0, 0, width, height),
  };
}

async function brightnessAt(source, i, at) {
  const bmp = await source.getFrame(i);
  scratch.width = bmp.width;
  scratch.height = bmp.height;
  sctx.drawImage(bmp, 0, 0);
  const [r, g, b] = sctx.getImageData(at.x, at.y, 1, 1).data;
  return (r + g + b) / 3;
}

/** What the browser's own video player makes of a file. */
function playerFacts(blob) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const finish = (settle, value) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      settle(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("the browser's player did not answer")), 8000);
    video.muted = true;
    video.preload = 'metadata';
    video.onloadedmetadata = () =>
      finish(resolve, { width: video.videoWidth, height: video.videoHeight, seconds: video.duration });
    video.onerror = () => finish(reject, new Error("the browser's own player could not open the saved MP4"));
    video.src = url;
  });
}

const SAVES = [
  {
    name: 'Save as MP4, then read it back',
    engine: 'auto',
    choices: { includeLabels: false },
    frames: N,
    fps: FPS,
    code: (o) => o,
  },
  {
    // 1 second at 12.5 frames/s is 13 extra frames of the labelled one
    name: 'Save as MP4 with a label, a pause, half speed and an odd-sized picture',
    engine: 'auto',
    odd: true,
    labelled: true,
    choices: { includeLabels: true, holdSeconds: 1, speed: 0.5 },
    frames: N + 13,
    fps: FPS / 2,
    code: (o) => (o <= LABEL_FRAME ? o : o <= LABEL_FRAME + 13 ? LABEL_FRAME : o - 13),
    hasLabel: (o) => o >= LABEL_FRAME && o <= LABEL_FRAME + 13,
  },
  {
    // frames 4 to 23 of the clip; the label is on frame 6, inside the kept part
    name: 'Save as MP4, trimmed: only the kept part is saved',
    engine: 'auto',
    labelled: true,
    range: { start: 3, end: 22 },
    choices: { includeLabels: true, holdSeconds: 0 },
    frames: 20,
    fps: FPS,
    code: (o) => o + 3,
    hasLabel: (o) => o + 3 === LABEL_FRAME,
  },
  {
    name: 'Save as MP4 with the built-in converter (the fallback)',
    engine: 'converter',
    choices: { includeLabels: false },
    frames: N,
    fps: FPS,
    code: (o) => o,
  },
];

/**
 * Saves the test clip as MP4 and checks the file three ways: with the app's own reader,
 * with the converter (a separate program reading the same file) and with the browser's player.
 */
async function saveTest(test, clip, result) {
  const labels = new LabelStore();
  if (test.labelled) {
    labels.add(LABEL_FRAME, { id: 'x1', type: 'arrow', x1: 60, y1: 120, x2: 260, y2: 120, color: '#FFFFFF', size: 'l' });
    labels.add(LABEL_FRAME, { id: 'x2', type: 'text', x: 60, y: 170, text: 'Label', color: '#FFD84A', size: 'l', box: true });
    labels.commit();
  }
  const saved = await saveMp4({
    source: test.odd ? oddSized(clip) : clip,
    labels,
    ...test.choices,
    range: test.range || null,
    engine: test.engine,
  });
  const file = new File([saved.blob], 'saved.mp4', { type: 'video/mp4' });
  const problems = [];

  const direct = await openClip(file);
  try {
    result.kind = `${direct.kind}, written by ${saved.engine === 'browser' ? "the browser's encoder" : 'the converter'}`;
    result.frames = direct.frameCount;
    result.fps = direct.fps;
    if (!/MP4, H\.264/.test(direct.kind)) problems.push(`the saved file was read as "${direct.kind}"`);
    if (direct.frameCount !== test.frames) problems.push(`expected ${test.frames} frames, found ${direct.frameCount}`);
    if (Math.abs(direct.fps - test.fps) > 0.01) problems.push(`expected ${test.fps} frames/s, found ${direct.fps}`);
    if (direct.width !== W || direct.height !== H) problems.push(`expected ${W}×${H}, found ${direct.width}×${direct.height}`);
    for (let o = 0; o < direct.frameCount && problems.length < 5; o++) {
      const got = await codeOf(direct, o);
      if (got !== test.code(o)) problems.push(`saved frame ${o + 1} shows clip frame ${got + 1}, not ${test.code(o) + 1}`);
      if (test.hasLabel) {
        const bright = (await brightnessAt(direct, o, LABEL_AT)) > 170;
        if (bright !== test.hasLabel(o)) problems.push(`saved frame ${o + 1} ${bright ? 'has' : 'lacks'} the label`);
      }
    }
  } finally {
    direct.close?.();
  }

  const second = await openConverted(file);
  try {
    if (second.frameCount !== test.frames) problems.push(`the converter counts ${second.frameCount} frames, not ${test.frames}`);
    if (Math.abs(second.fps - test.fps) > 0.01) problems.push(`the converter reads ${second.fps} frames/s, not ${test.fps}`);
    for (let o = 0; o < second.frameCount && problems.length < 5; o++) {
      const got = await codeOf(second, o);
      if (got !== test.code(o)) problems.push(`the converter sees clip frame ${got + 1} at saved frame ${o + 1}`);
    }
  } finally {
    second.close?.();
  }

  const played = await playerFacts(saved.blob);
  if (played.width !== W || played.height !== H) problems.push(`the browser's player sees ${played.width}×${played.height}`);
  if (Math.abs(played.seconds - test.frames / test.fps) > 1.5 / test.fps) {
    problems.push(`the browser's player gives ${played.seconds.toFixed(2)} s, not ${(test.frames / test.fps).toFixed(2)} s`);
  }
  return problems;
}

/* ---------- canvases of several videos ---------- */

const SLOW_N = 30; // the second test video: half the size, half the speed, and longer
const SLOW_FPS = FPS / 2;
const slowAvi = () => makeRawAvi({ width: W / 2, height: H / 2, frames: SLOW_N, fps: SLOW_FPS, bits: 24, draw: codedFrame });

/** A canvas with the usual test clip on the left and the slow one, shown at twice its size, on the right. */
function makeCanvas(fast, slow) {
  const clips = { fast, slow };
  const board = new Board({ sourceOf: (id) => clips[id] || null, width: W * 2, height: H });
  // Put there the way a person would: dropped, moved into the corner, then a corner pulled out.
  const left = board.add('fast', { x: W / 2, y: H / 2 });
  board.moveTo(left, 0, 0);
  board.resize(left, 'se', W, H);
  const right = board.add('slow', { x: W * 1.5, y: H / 2 });
  board.moveTo(right, W, 0);
  board.resize(right, 'se', W * 2, H);
  return { board, left, right };
}

/** Which frame of its own clip a video on the canvas is showing, read from the picture. */
async function codeIn(source, i, tile) {
  const bmp = await source.getFrame(i);
  scratch.width = bmp.width;
  scratch.height = bmp.height;
  sctx.drawImage(bmp, 0, 0);
  const rows = Math.round((CODE_HEIGHT * tile.h) / tile.nh);
  const strip = sctx.getImageData(tile.x, tile.y, tile.w, rows).data;
  // readCode looks at row CODE_HEIGHT / 2; hand it the middle row of this strip in that place
  const w = tile.w;
  const middle = strip.slice((rows >> 1) * w * 4, ((rows >> 1) + 1) * w * 4);
  const lines = new Uint8ClampedArray(w * 4 * CODE_HEIGHT);
  lines.set(middle, (CODE_HEIGHT >> 1) * w * 4);
  return readCode(lines, w);
}

const PICTURE_FRAME = 7; // the test picture is this frame of the test clip, so it carries that number

/** The picture on the scratch canvas, as a file of the given type. */
const scratchFile = (name, type) =>
  new Promise((resolve) => scratch.toBlob((blob) => resolve(new File([blob], name, type === 'image/png' ? { type } : {})), type, 0.95));

const CANVAS_CHECKS = [
  {
    name: 'Picture: opens as one frame, and stays the same on a canvas while the video beside it plays',
    async run(fast, slow, result) {
      const bmp = await fast.getFrame(PICTURE_FRAME);
      scratch.width = W;
      scratch.height = H;
      sctx.drawImage(bmp, 0, 0);
      const png = await scratchFile('picture.png', 'image/png');
      const jpeg = await scratchFile('photo.jpg', 'image/jpeg'); // told apart by its first bytes: no type given
      const picture = await openClip(png);
      const problems = [];
      let board = null;
      try {
        result.kind = picture.kind;
        result.frames = picture.frameCount;
        if (!/^Picture, PNG/.test(picture.kind)) problems.push(`the PNG was read as "${picture.kind}"`);
        if (!picture.still || picture.frameCount !== 1) problems.push(`a picture should be one frame, found ${picture.frameCount}`);
        if (picture.width !== W || picture.height !== H) problems.push(`expected ${W}×${H}, found ${picture.width}×${picture.height}`);
        if ((await codeOf(picture, 0)) !== PICTURE_FRAME) problems.push('the picture shown is not the one in the file');
        picture.release(); // dropped from memory: it has to come back from the file
        if ((await codeOf(picture, 0)) !== PICTURE_FRAME) problems.push('the picture did not come back after being dropped from memory');

        const photo = await openClip(jpeg);
        if (!/^Picture, JPEG/.test(photo.kind) || photo.width !== W) problems.push(`the JPEG was read as "${photo.kind}", ${photo.width} wide`);
        photo.close();

        const clips = { fast, picture };
        board = new Board({ sourceOf: (id) => clips[id] || null, width: W * 2, height: H });
        const left = board.add('fast', { x: W / 2, y: H / 2 });
        board.moveTo(left, 0, 0);
        board.resize(left, 'se', W, H);
        const right = board.add('picture', { x: W * 1.5, y: H / 2 });
        board.moveTo(right, W, 0);
        board.resize(right, 'se', W * 2, H);
        result.kind = `${picture.kind}; ${board.kind}`;
        result.frames = board.frameCount;
        result.fps = board.fps;
        // The picture adds nothing to the speed or the length of the canvas.
        if (board.frameCount !== N || board.fps !== FPS) {
          problems.push(`with a picture on it the canvas has ${board.frameCount} frames at ${board.fps} frames/s, not ${N} at ${FPS}`);
        }
        for (const i of [0, 1, 17, N - 1]) {
          const a = await codeIn(board, i, left);
          const b = await codeIn(board, i, right);
          if (a !== i) problems.push(`canvas frame ${i + 1}: the video shows ${a + 1}`);
          if (b !== PICTURE_FRAME) problems.push(`canvas frame ${i + 1}: the picture shows ${b + 1}, not ${PICTURE_FRAME + 1}`);
        }
        board.remove(left.id);
        if (board.frameCount !== 1) problems.push(`a canvas of pictures only should be one frame, found ${board.frameCount}`);
      } finally {
        board?.close();
        picture.close();
      }
      return problems;
    },
  },
  {
    name: 'Canvas of two videos: each shows the right frame, also after one is moved',
    async run(fast, slow, result) {
      const { board, left, right } = makeCanvas(fast, slow);
      const problems = [];
      result.kind = board.kind;
      result.frames = board.frameCount;
      result.fps = board.fps;
      const frames = Math.round((SLOW_N / SLOW_FPS) * FPS); // as long as the longer video
      if (board.fps !== FPS) problems.push(`expected ${FPS} frames/s, found ${board.fps}`);
      if (board.frameCount !== frames) problems.push(`expected ${frames} frames, found ${board.frameCount}`);
      if (right.w !== W || right.h !== H) problems.push(`the resized video is ${right.w}×${right.h}, not ${W}×${H}`);
      const look = async (when) => {
        for (const i of [...shuffled(board.frameCount), 0, board.frameCount - 1]) {
          const a = await codeIn(board, i, left);
          const b = await codeIn(board, i, right);
          const wantA = i % N; // the shorter video starts again
          const wantB = Math.floor(i / 2); // the slower one changes every second frame
          if (a !== wantA) problems.push(`${when}, canvas frame ${i + 1}: the left video shows ${a + 1}, not ${wantA + 1}`);
          if (b !== wantB) problems.push(`${when}, canvas frame ${i + 1}: the right video shows ${b + 1}, not ${wantB + 1}`);
          if (problems.length > 4) return;
        }
      };
      await look('side by side');
      // swap the two: nothing kept from before the move may be shown
      board.moveTo(left, W, 0);
      board.moveTo(right, 0, 0);
      if (!problems.length) await look('after swapping');
      board.close();
      return problems;
    },
  },
  {
    name: "Canvas: a video's own slider changes that video only, and Undo takes it back",
    async run(fast, slow, result) {
      const { board, left, right } = makeCanvas(fast, slow);
      const labels = new LabelStore({ extra: { get: () => board.layout(), set: (saved) => board.setLayout(saved) } });
      const problems = [];
      result.kind = board.kind;
      result.frames = board.frameCount;
      result.fps = board.fps;
      const look = async (when, wantA, wantB) => {
        const tiles = board.tiles; // Undo makes new ones, so look them up each time
        for (const i of [0, 9, 10, 11, 24, 25, 39, 40, board.frameCount - 1]) {
          const a = await codeIn(board, i, tiles[0]);
          const b = await codeIn(board, i, tiles[1]);
          if (a !== wantA(i)) problems.push(`${when}, canvas frame ${i + 1}: the left video shows ${a + 1}, not ${wantA(i) + 1}`);
          if (b !== wantB(i)) problems.push(`${when}, canvas frame ${i + 1}: the right video shows ${b + 1}, not ${wantB(i) + 1}`);
          if (problems.length > 4) return;
        }
      };
      // On canvas frame 11, slide the left video to its frame 26: it is now 15 frames ahead, and goes round.
      board.setFrameAt(left, 10, 25);
      labels.commit();
      await look('left video moved on', (i) => (i + 15) % N, (i) => Math.floor(i / 2));
      // On canvas frame 12 the slow video shows its frame 6; slide it back to its first frame.
      board.setFrameAt(right, 11, 0);
      labels.commit();
      await look('both moved', (i) => (i + 15) % N, (i) => (Math.floor(i / 2) + SLOW_N - 5) % SLOW_N);
      if (labels.undo() !== LabelStore.LAYOUT) problems.push('Undo did not report the canvas change');
      await look('after one Undo', (i) => (i + 15) % N, (i) => Math.floor(i / 2));
      labels.undo();
      await look('after two Undos', (i) => i % N, (i) => Math.floor(i / 2));
      board.close();
      return problems;
    },
  },
  {
    name: 'Canvas: each video is trimmed on its own, labels stay on their picture, and the MP4 holds only the kept parts',
    async run(fast, slow, result) {
      const { board, left, right } = makeCanvas(fast, slow);
      const labels = new LabelStore({ extra: { get: () => board.layout(), set: (saved) => board.setLayout(saved) } });
      const arrow = (id, x, y) => ({ id, type: 'arrow', x1: x, y1: y, x2: x + 200, y2: y, color: '#FFFFFF', size: 'l' });
      labels.add(14, arrow('a', 60, 120)); // on the left video, which shows its frame 15 here
      labels.add(50, arrow('b', 60, 200)); // on the left video, on its second time round: its frame 11
      labels.add(14, arrow('r', W + 60, 120)); // on the right video, which shows its frame 8 here
      labels.add(44, arrow('c', W + 60, 200)); // on the right video, on a frame that will be trimmed away
      labels.commit();
      const start = JSON.stringify([[...labels.byFrame.entries()], board.layout()]);
      const problems = [];
      const where = (id) => labels.frames().find((f) => labels.find(f, id)) ?? null;
      const expect = (when, wanted) => {
        for (const [id, frame] of Object.entries(wanted)) {
          const found = where(id);
          if (found !== frame) problems.push(`${when}: label ${id} is on canvas frame ${found == null ? 'none' : found + 1}, not ${frame + 1}`);
        }
      };
      // what the app does after every change to a canvas
      const finish = () => {
        carryLabels(labels, board);
        labels.remap((f) => Math.min(board.frameCount - 1, f));
        labels.commit();
      };

      // Keep frames 9 to 20 of the left video: it now goes round every 12 frames.
      board.setKept(left, 8, 19);
      finish();
      if (board.frameCount !== 60) problems.push(`with the shorter video trimmed the canvas has ${board.frameCount} frames, not 60`);
      expect('left video trimmed', { a: 18, b: 50, r: 14, c: 44 });

      // Keep frames 6 to 15 of the right video: the canvas is now as long as that part, 20 frames.
      board.setKept(right, 5, 14);
      finish();
      result.kind = board.kind;
      result.frames = board.frameCount;
      result.fps = board.fps;
      if (board.frameCount !== 20 || board.fps !== FPS) problems.push(`with both trimmed the canvas has ${board.frameCount} frames at ${board.fps} frames/s, not 20 at ${FPS}`);
      // b: its frame of the canvas is gone, so it went to where its picture is; c: its picture is gone, so it stayed as near as it could
      expect('both videos trimmed', { a: 18, b: 14, r: 5, c: 19 });
      const wantA = (i) => 8 + (i % 12);
      const wantB = (i) => 5 + Math.floor(i / 2);
      for (let i = 0; i < board.frameCount && problems.length < 5; i++) {
        const a = await codeIn(board, i, left);
        const b = await codeIn(board, i, right);
        if (a !== wantA(i)) problems.push(`canvas frame ${i + 1}: the left video shows ${a + 1}, not ${wantA(i) + 1}`);
        if (b !== wantB(i)) problems.push(`canvas frame ${i + 1}: the right video shows ${b + 1}, not ${wantB(i) + 1}`);
      }
      // While a trim handle is held, the video shows the frame at the cut, whatever the canvas frame.
      board.setPreview(left.id, 30);
      if ((await codeIn(board, 3, left)) !== 30) problems.push('the video did not show the frame at the cut while its handle was held');
      board.clearPreview();
      if ((await codeIn(board, 3, left)) !== wantA(3)) problems.push('the video did not go back to its own frame when the handle was let go');

      const saved = await saveMp4({ source: board, labels, includeLabels: true });
      const back = await openClip(new File([saved.blob], 'trimmed-canvas.mp4', { type: 'video/mp4' }));
      try {
        if (back.frameCount !== 20) problems.push(`the saved MP4 has ${back.frameCount} frames, not 20`);
        for (let o = 0; o < back.frameCount && problems.length < 5; o++) {
          const a = await codeIn(back, o, left);
          const b = await codeIn(back, o, right);
          if (a !== wantA(o)) problems.push(`saved frame ${o + 1}: the left video shows ${a + 1}, not ${wantA(o) + 1}`);
          if (b !== wantB(o)) problems.push(`saved frame ${o + 1}: the right video shows ${b + 1}, not ${wantB(o) + 1}`);
          const bright = (await brightnessAt(back, o, { x: W + 150, y: 120 })) > 170; // a point on label r
          if (bright !== (o === 5)) problems.push(`saved frame ${o + 1} ${bright ? 'has' : 'lacks'} the label of the right video`);
        }
      } finally {
        back.close?.();
      }

      if (labels.undo() !== LabelStore.LAYOUT || labels.undo() !== LabelStore.LAYOUT) problems.push('Undo did not report the canvas change');
      if (JSON.stringify([[...labels.byFrame.entries()], board.layout()]) !== start) problems.push('two Undos did not bring back the whole videos and the labels');
      if (board.frameCount !== 60) problems.push(`after Undo the canvas has ${board.frameCount} frames, not 60`);
      board.close();
      return problems;
    },
  },
  {
    name: 'Canvas: labels follow their video, and Undo puts everything back',
    async run(fast, slow, result) {
      const { board, left, right } = makeCanvas(fast, slow);
      const labels = new LabelStore({ extra: { get: () => board.layout(), set: (saved) => board.setLayout(saved) } });
      // an arrow whose tip is on the left video, text on the right video, text on neither
      labels.add(3, { id: 'a', type: 'arrow', x1: 20, y1: 230, x2: 80, y2: 60, color: '#FFFFFF', size: 'm' });
      labels.add(3, { id: 't', type: 'text', x: W + 100, y: 120, text: 'Right', color: '#FFFFFF', size: 'm', box: true });
      labels.commit();
      const start = JSON.stringify([labels.get(3), board.layout()]);
      const problems = [];
      const near = (got, want, what) => {
        if (Math.abs(got - want) > 0.75) problems.push(`${what} is ${got.toFixed(1)}, not ${want.toFixed(1)}`);
      };

      // make the left video half the size, then move it
      board.resize(left, 'se', W / 2, H / 2);
      board.moveTo(left, 40, 30);
      carryLabels(labels, board);
      labels.commit();
      const arrow = labels.find(3, 'a');
      const text = labels.find(3, 't');
      near(left.w, W / 2, 'the width of the resized video');
      near(arrow.x2, 40 + 80 / 2, 'the arrow tip, across');
      near(arrow.y2, 30 + 60 / 2, 'the arrow tip, down');
      near(arrow.x1, 40 + 20 / 2, 'the arrow tail, across');
      near(arrow.y1, 30 + 230 / 2, 'the arrow tail, down');
      near(text.x, W + 100, 'the text on the video that did not move');

      // cut the canvas down to the videos: everything moves together
      const shift = board.fit();
      carryLabels(labels, board, shift);
      labels.commit();
      result.kind = `${board.width} × ${board.height} after fitting`;
      near(labels.find(3, 'a').x2 - left.x, 80 / 2, 'the arrow tip on its video after fitting');
      near(labels.find(3, 't').x - right.x, 100, 'the text on its video after fitting');
      if (left.x !== 0 || left.y !== 30 || board.width !== W * 2 - 40) {
        problems.push(`fitting gave a ${board.width}×${board.height} canvas with the left video at ${left.x}, ${left.y}`);
      }

      if (labels.undo() !== LabelStore.LAYOUT || labels.undo() !== LabelStore.LAYOUT) problems.push('Undo did not report the canvas change');
      if (JSON.stringify([labels.get(3), board.layout()]) !== start) problems.push('two Undos did not put the labels and videos back');
      board.close();
      return problems;
    },
  },
  {
    name: 'Canvas: save as MP4 with a label, then read it back',
    async run(fast, slow, result) {
      const { board, left, right } = makeCanvas(fast, slow);
      const labels = new LabelStore();
      const at = { x: W + 150, y: 120 }; // on the right video
      labels.add(LABEL_FRAME, { id: 'x1', type: 'arrow', x1: W + 60, y1: 120, x2: W + 260, y2: 120, color: '#FFFFFF', size: 'l' });
      labels.commit();
      const saved = await saveMp4({ source: board, labels, includeLabels: true });
      const back = await openClip(new File([saved.blob], 'canvas.mp4', { type: 'video/mp4' }));
      const problems = [];
      try {
        result.kind = `${back.kind}, ${back.width} × ${back.height}`;
        result.frames = back.frameCount;
        result.fps = back.fps;
        if (back.width !== W * 2 || back.height !== H) problems.push(`expected ${W * 2}×${H}, found ${back.width}×${back.height}`);
        if (back.frameCount !== board.frameCount) problems.push(`expected ${board.frameCount} frames, found ${back.frameCount}`);
        if (Math.abs(back.fps - FPS) > 0.01) problems.push(`expected ${FPS} frames/s, found ${back.fps}`);
        for (let o = 0; o < back.frameCount && problems.length < 5; o++) {
          const a = await codeIn(back, o, left);
          const b = await codeIn(back, o, right);
          if (a !== o % N) problems.push(`saved frame ${o + 1}: the left video shows ${a + 1}, not ${(o % N) + 1}`);
          if (b !== Math.floor(o / 2)) problems.push(`saved frame ${o + 1}: the right video shows ${b + 1}, not ${Math.floor(o / 2) + 1}`);
          const bright = (await brightnessAt(back, o, at)) > 170;
          if (bright !== (o === LABEL_FRAME)) problems.push(`saved frame ${o + 1} ${bright ? 'has' : 'lacks'} the label`);
        }
      } finally {
        back.close?.();
        board.close();
      }
      return problems;
    },
  },
];

const colourAvi = () => makeRawAvi({ width: W, height: H, frames: N, fps: FPS, bits: 24, draw: codedFrame });
const greyAvi = () => makeRawAvi({ width: W, height: H, frames: N, fps: FPS, bits: 8, draw: codedFrameGrey });

const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-an'];

const CASES = [
  { name: 'AVI, uncompressed colour', ext: 'avi', make: async () => colourAvi(), kind: /uncompressed 24/ },
  { name: 'AVI, uncompressed greyscale', ext: 'avi', make: async () => greyAvi(), kind: /uncompressed 8/ },
  {
    name: 'AVI, Motion-JPEG',
    ext: 'avi',
    args: ['-c:v', 'mjpeg', '-q:v', '3', '-huffman', 'default', '-an'],
    kind: /Motion-JPEG/,
    keep: 'mjpeg',
  },
  {
    name: 'AVI, MPEG-4 (older encoding, uses the converter)',
    ext: 'avi',
    args: ['-c:v', 'mpeg4', '-q:v', '3', '-bf', '2', '-an'],
    kind: /converted/,
  },
  { name: 'MP4, H.264', ext: 'mp4', args: [...H264, '-bf', '2', '-g', '12'], kind: /MP4, H\.264/ },
  { name: 'MP4, H.264, one long group of frames', ext: 'mp4', args: [...H264, '-bf', '3', '-g', '999'], kind: /H\.264/ },
  { name: 'MOV, H.264', ext: 'mov', args: [...H264, '-bf', '2', '-g', '15'], kind: /MOV, H\.264/ },
  {
    name: 'WebM (uses the converter)',
    ext: 'webm',
    args: ['-c:v', 'libvpx', '-b:v', '900k', '-deadline', 'realtime', '-cpu-used', '8', '-an'],
    kind: /converted/,
  },
  { name: 'WMV (uses the converter)', ext: 'wmv', args: ['-c:v', 'wmv2', '-q:v', '3', '-an'], kind: /converted/ },
  {
    name: 'MP4, MPEG-4 (older encoding, uses the converter)',
    ext: 'mp4',
    args: ['-c:v', 'mpeg4', '-q:v', '3', '-an'],
    kind: /converted/,
  },
  { name: 'AVI, H.264 (uses the converter)', ext: 'avi', args: [...H264, '-bf', '0', '-g', '12'], kind: /converted/ },
  {
    name: 'MOV, Motion-JPEG (uses the converter)',
    ext: 'mov',
    args: ['-c:v', 'mjpeg', '-huffman', 'default', '-q:v', '3', '-an'],
    kind: /converted/,
  },
];

async function run() {
  runBtn.disabled = true;
  rows.replaceChildren();
  summary.textContent = 'Running…';
  const results = [];
  window.selftest = { done: false, results };

  const ruleCells = addRow(RULE_CHECK);
  const table = CASES.map((c) => ({ c, cells: addRow(c.name) }));
  const tablesCells = addRow('Motion-JPEG frames with their tables left out');
  const saveRows = SAVES.map((test) => ({ test, cells: addRow(test.name) }));
  const canvasRows = CANVAS_CHECKS.map((test) => ({ test, cells: addRow(test.name) }));

  {
    const t0 = performance.now();
    const result = { name: RULE_CHECK, pass: false, detail: '' };
    ruleCells[4].textContent = 'running…';
    try {
      const problems = await ruleTest(result);
      result.pass = problems.length === 0;
      result.detail = problems.join('; ');
    } catch (err) {
      console.error(RULE_CHECK, err);
      result.detail = err?.message || String(err);
    }
    result.ms = Math.round(performance.now() - t0);
    ruleCells[1].textContent = result.kind || '';
    ruleCells[4].className = result.pass ? 'pass' : 'fail';
    ruleCells[4].textContent = result.pass ? 'Pass' : 'Fail';
    if (result.detail) {
      const small = document.createElement('small');
      small.textContent = result.detail;
      ruleCells[4].append(small);
    }
    ruleCells[5].textContent = `${(result.ms / 1000).toFixed(1)} s`;
    results.push(result);
  }

  let ff = null;
  const source24 = colourAvi();
  let mjpegBytes = null;

  for (const { c, cells } of table) {
    const t0 = performance.now();
    const result = { name: c.name, pass: false, detail: '' };
    cells[4].textContent = 'running…';
    let source = null;
    try {
      let bytes;
      if (c.make) bytes = await c.make();
      else {
        if (!ff) ff = await makeFfmpeg();
        bytes = await transcode(ff, source24, c.args, `out.${c.ext}`);
      }
      if (c.keep === 'mjpeg') mjpegBytes = bytes;

      source = await openClip(new File([bytes], `test.${c.ext}`));
      cells[1].textContent = source.kind;
      cells[2].textContent = String(source.frameCount);
      cells[3].textContent = String(Number(source.fps.toFixed(3)));
      result.kind = source.kind;
      result.frames = source.frameCount;
      result.fps = source.fps;

      const problems = [];
      if (!c.kind.test(source.kind)) problems.push(`expected to be read as ${c.kind}, was "${source.kind}"`);
      if (source.frameCount !== N) problems.push(`expected ${N} frames, found ${source.frameCount}`);
      if (Math.abs(source.fps - FPS) > 0.01) problems.push(`expected ${FPS} frames/s, found ${source.fps}`);
      if (source.width !== W || source.height !== H) problems.push(`expected ${W}×${H}, found ${source.width}×${source.height}`);
      problems.push(...(await checkFrames(source)));

      result.pass = problems.length === 0;
      result.detail = problems.join('; ');
    } catch (err) {
      console.error(c.name, err);
      result.detail = err?.message || String(err);
    } finally {
      source?.close?.();
    }
    result.ms = Math.round(performance.now() - t0);
    cells[4].className = result.pass ? 'pass' : 'fail';
    cells[4].textContent = result.pass ? 'Pass' : 'Fail';
    if (result.detail) {
      const small = document.createElement('small');
      small.textContent = result.detail;
      cells[4].append(small);
    }
    cells[5].textContent = `${(result.ms / 1000).toFixed(1)} s`;
    results.push(result);
  }

  {
    const t0 = performance.now();
    const result = { name: 'Motion-JPEG tables', pass: false, detail: '' };
    try {
      if (!mjpegBytes) throw new Error('no Motion-JPEG test clip was made');
      result.detail = await tablesTest(mjpegBytes);
      result.pass = true;
    } catch (err) {
      console.error(err);
      result.detail = err?.message || String(err);
    }
    result.ms = Math.round(performance.now() - t0);
    tablesCells[4].className = result.pass ? 'pass' : 'fail';
    tablesCells[4].textContent = result.pass ? 'Pass' : 'Fail';
    const small = document.createElement('small');
    small.textContent = result.detail;
    tablesCells[4].append(small);
    tablesCells[5].textContent = `${(result.ms / 1000).toFixed(1)} s`;
    results.push(result);
  }

  let clip = null;
  for (const { test, cells } of saveRows) {
    const t0 = performance.now();
    const result = { name: test.name, pass: false, detail: '' };
    cells[4].textContent = 'running…';
    try {
      if (!clip) clip = await openClip(new File([source24], 'clip.avi'));
      const problems = await saveTest(test, clip, result);
      cells[1].textContent = result.kind || '';
      cells[2].textContent = String(result.frames ?? '');
      cells[3].textContent = result.fps ? String(Number(result.fps.toFixed(3))) : '';
      result.pass = problems.length === 0;
      result.detail = problems.join('; ');
    } catch (err) {
      console.error(test.name, err);
      result.detail = err?.message || String(err);
    }
    result.ms = Math.round(performance.now() - t0);
    cells[4].className = result.pass ? 'pass' : 'fail';
    cells[4].textContent = result.pass ? 'Pass' : 'Fail';
    if (result.detail) {
      const small = document.createElement('small');
      small.textContent = result.detail;
      cells[4].append(small);
    }
    cells[5].textContent = `${(result.ms / 1000).toFixed(1)} s`;
    results.push(result);
  }

  let slow = null;
  for (const { test, cells } of canvasRows) {
    const t0 = performance.now();
    const result = { name: test.name, pass: false, detail: '' };
    cells[4].textContent = 'running…';
    try {
      if (!clip) clip = await openClip(new File([source24], 'clip.avi'));
      if (!slow) slow = await openClip(new File([slowAvi()], 'slow.avi'));
      const problems = await test.run(clip, slow, result);
      cells[1].textContent = result.kind || '';
      cells[2].textContent = String(result.frames ?? '');
      cells[3].textContent = result.fps ? String(Number(result.fps.toFixed(3))) : '';
      result.pass = problems.length === 0;
      result.detail = problems.join('; ');
    } catch (err) {
      console.error(test.name, err);
      result.detail = err?.message || String(err);
    }
    result.ms = Math.round(performance.now() - t0);
    cells[4].className = result.pass ? 'pass' : 'fail';
    cells[4].textContent = result.pass ? 'Pass' : 'Fail';
    if (result.detail) {
      const small = document.createElement('small');
      small.textContent = result.detail;
      cells[4].append(small);
    }
    cells[5].textContent = `${(result.ms / 1000).toFixed(1)} s`;
    results.push(result);
  }
  slow?.close?.();
  clip?.close?.();

  try {
    ff?.terminate();
  } catch {
    /* ignore */
  }
  const failed = results.filter((r) => !r.pass).length;
  summary.textContent = failed ? `${failed} of ${results.length} checks failed` : `All ${results.length} checks passed`;
  window.selftest.done = true;
  runBtn.disabled = false;
}

runBtn.addEventListener('click', run);
if (new URLSearchParams(location.search).has('auto')) run();
