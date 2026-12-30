// The fallback for clips the direct readers can't handle (older AVI encodings, WMV, WebM,
// MPEG and so on). A copy of ffmpeg, compiled to run inside the browser, turns every frame
// of the clip into its own JPEG picture. Nothing is uploaded: it all happens on this computer.

import { BlobFrameSource } from './blobframes.js';

const CORE_URL = new URL('../../vendor/ffmpeg-core/ffmpeg-core.js', import.meta.url).href;
const WASM_URL = new URL('../../vendor/ffmpeg-core/ffmpeg-core.wasm', import.meta.url).href;
const WORKER_URL = new URL('../../vendor/ffmpeg/worker.js', import.meta.url).href;
const MAX_FRAMES = 3000;

/**
 * An address to start a background worker from, for the worker script at `url`.
 *
 * It is a one-line script held in memory that loads the real one. A worker started from memory
 * works under the security rule of the page that started it, in every browser. One started
 * straight from its file takes the rule the host sends with that file, and a plain file host
 * such as GitHub Pages sends none: the converter, which handles the whole clip, would then be
 * the one part of the app the rule did not cover.
 */
export function workerAddress(url) {
  return URL.createObjectURL(new Blob([`import ${JSON.stringify(url)};\n`], { type: 'text/javascript' }));
}

/** Starts the converter inside `ff` (an FFmpeg from vendor/ffmpeg), with its worker under the page's rule. */
export async function loadConverter(ff) {
  const classWorkerURL = workerAddress(WORKER_URL);
  try {
    return await ff.load({ classWorkerURL, coreURL: CORE_URL, wasmURL: WASM_URL });
  } finally {
    URL.revokeObjectURL(classWorkerURL); // the worker has read it by now
  }
}

let loading = null; // Promise<FFmpeg>
let instance = null;
let busy = false;

async function getFfmpeg() {
  if (!loading) {
    loading = (async () => {
      let mod;
      try {
        mod = await import('../../vendor/ffmpeg/index.js');
      } catch (err) {
        throw new Error(
          'The converter files are missing from this copy of the app (app/vendor). ' +
            'Run "npm install" in the app folder, or start it with start.bat, then reload this page.',
        );
      }
      const ff = new mod.FFmpeg();
      try {
        await loadConverter(ff);
      } catch (err) {
        throw new Error(`The converter could not start (${err?.message || err}). Reload the page and try again.`);
      }
      instance = ff;
      return ff;
    })().catch((err) => {
      loading = null;
      instance = null;
      throw err;
    });
  }
  return loading;
}

let generation = 0; // goes up each time earlier conversions should be abandoned
let chain = Promise.resolve(); // conversions run one at a time

class Cancelled extends Error {
  constructor() {
    super('Conversion cancelled');
    this.name = 'Cancelled';
  }
}

/** Abandons any conversion that is waiting or under way (used when another clip is opened). */
export function cancelConversion() {
  generation++;
  if (busy && instance) {
    try {
      instance.terminate();
    } catch {
      /* worker already gone */
    }
    instance = null;
    loading = null;
  }
}

/**
 * Lends the converter to another job (saving a clip as MP4), after any conversion already under way.
 * cancelConversion() stops it like any other conversion.
 * @param {(ff: object) => Promise<any>} job
 */
export function useConverter(job) {
  const mine = generation;
  const run = async () => {
    if (mine !== generation) throw new Cancelled();
    const ff = await getFfmpeg();
    if (mine !== generation) throw new Cancelled();
    busy = true;
    try {
      return await job(ff);
    } finally {
      busy = false;
    }
  };
  const result = chain.then(run, run);
  chain = result.catch(() => {});
  return result;
}

function extension(name) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name || '');
  return m ? m[1].toLowerCase() : 'bin';
}

/**
 * Converts a clip into one JPEG per frame.
 * @param {File} file
 * @param {{ onStatus?: (text:string)=>void, because?: string }} [opts]
 */
export function openConverted(file, opts = {}) {
  const mine = generation;
  const run = () => convert(file, opts, mine);
  const result = chain.then(run, run);
  chain = result.catch(() => {});
  return result;
}

async function convert(file, { onStatus = () => {}, because = '' }, mine) {
  if (mine !== generation) throw new Cancelled();
  onStatus('Starting the converter…');
  const ff = await getFfmpeg();
  if (mine !== generation) throw new Cancelled();
  busy = true;

  const inDir = '/clip-in';
  const outDir = '/clip-out';
  const inName = `input.${extension(file.name)}`;
  const logs = [];
  let frames = 0;
  let fps = 0;
  let seenOutput = false;

  const onLog = ({ message }) => {
    if (typeof message !== 'string') return;
    logs.push(message);
    if (logs.length > 400) logs.shift();
    if (message.startsWith('Output #')) seenOutput = true;
    if (!seenOutput && !fps && /Stream #\d+:\d+.*Video:/.test(message)) {
      const m = /([\d.]+)\s*fps/.exec(message) || /([\d.]+)\s*tbr/.exec(message);
      if (m) fps = parseFloat(m[1]);
    }
    const f = /frame=\s*(\d+)/.exec(message);
    if (f) {
      frames = parseInt(f[1], 10);
      onStatus(`Converting… ${frames} frames so far`);
    }
  };
  ff.on('log', onLog);

  const safe = async (fn) => {
    try {
      await fn();
    } catch {
      /* best-effort clean-up */
    }
  };

  let mounted = false;
  try {
    await safe(() => ff.createDir(inDir));
    await safe(() => ff.createDir(outDir));

    // Let ffmpeg read the clip in place where possible; otherwise copy it in.
    let inputPath = `${inDir}/${inName}`;
    try {
      await ff.mount('WORKERFS', { files: [new File([file], inName)] }, inDir);
      mounted = true;
    } catch {
      inputPath = `/${inName}`;
      await ff.writeFile(inputPath, new Uint8Array(await file.arrayBuffer()));
    }

    onStatus('Converting…');
    const code = await ff.exec([
      '-hide_banner',
      '-nostdin',
      '-i', inputPath,
      '-map', '0:v:0',
      '-an', '-sn', '-dn',
      '-fps_mode', 'passthrough', // one output picture per source frame: none dropped, none repeated
      '-frames:v', String(MAX_FRAMES),
      // Standard JPEG tables: this build of ffmpeg crashes when it tries to work out its own.
      '-huffman', 'default',
      // No pixel format is forced: ffmpeg keeps the clip's own colour detail, which for
      // nearly all compressed video is also the quickest to write.
      '-q:v', '2',
      `${outDir}/f%06d.jpg`,
    ]);

    const listing = (await ff.listDir(outDir)).filter((e) => !e.isDir && /^f\d+\.jpg$/.test(e.name));
    listing.sort((a, b) => (a.name < b.name ? -1 : 1));

    if (listing.length === 0) {
      const err = new Error(
        code !== 0
          ? 'This file does not hold video that can be read. It may not be a video clip, or it may be damaged.'
          : 'No video frames were found in this file.',
      );
      // Technical notes for whoever looks into it; shown under "Details".
      const tail = logs.filter((l) => l && !/^\s*(frame=|size=|Aborted)/.test(l)).slice(-3);
      err.detail = [because && `Direct reader: ${because}`, ...tail.map((l) => `Converter: ${l.trim()}`)]
        .filter(Boolean)
        .join('\n');
      throw err;
    }

    onStatus(`Preparing ${listing.length} frames…`);
    const blobs = [];
    for (const entry of listing) {
      const path = `${outDir}/${entry.name}`;
      const data = await ff.readFile(path);
      blobs.push(new Blob([data], { type: 'image/jpeg' }));
      await safe(() => ff.deleteFile(path));
    }

    if (!(fps >= 0.5 && fps <= 1000)) fps = 30;
    const source = new BlobFrameSource({
      frameCount: blobs.length,
      fps,
      kind: 'converted on this computer',
      converted: true,
      getBlob: (i) => blobs[i],
    });
    source.note = because;
    source.truncated = blobs.length >= MAX_FRAMES;
    await source.init();
    return source;
  } finally {
    busy = false;
    ff.off('log', onLog);
    if (instance === ff) {
      if (mounted) await safe(() => ff.unmount(inDir));
      else await safe(() => ff.deleteFile(`/${inName}`));
      await safe(async () => {
        for (const e of await ff.listDir(outDir)) if (!e.isDir) await ff.deleteFile(`${outDir}/${e.name}`);
      });
      await safe(() => ff.deleteDir(outDir));
      await safe(() => ff.deleteDir(inDir));
    }
  }
}
