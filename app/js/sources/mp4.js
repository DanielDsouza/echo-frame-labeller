// Reads MP4 and MOV clips frame by frame.
//
// The file is split into its individual compressed frames (mp4box.js), and the browser's
// own video decoder (WebCodecs) decodes them on request. Frames are numbered in the order
// they are shown, so frame N is always the same picture.

import { FrameCache, Unsupported } from './cache.js';

const MAX_BYTES = 1500 * 1024 * 1024;

function decoderDescription(trak) {
  const entries = trak?.mdia?.minf?.stbl?.stsd?.entries || [];
  for (const entry of entries) {
    const box = entry.avcC || entry.hvcC || entry.vpcC || entry.av1C;
    if (box) {
      const stream = new window.DataStream(undefined, 0, window.DataStream.BIG_ENDIAN);
      box.write(stream);
      return new Uint8Array(stream.buffer, 8); // skip the 8-byte box header
    }
  }
  return undefined;
}

class Mp4Source {
  constructor({ samples, config, fps, codecName, container }) {
    this.samples = samples; // in decode order
    this.config = config;
    this.fps = fps;
    this.frameCount = samples.length;
    this.kind = `${container}, ${codecName}`;
    this.converted = false;
    this.width = config.codedWidth;
    this.height = config.codedHeight;

    // Frame number = position when sorted by presentation time.
    const order = samples.map((s, di) => ({ di, cts: s.cts })).sort((a, b) => a.cts - b.cts || a.di - b.di);
    this.decodeOfDisplay = new Int32Array(order.length);
    this.displayOfDecode = new Int32Array(order.length);
    order.forEach((o, k) => {
      this.decodeOfDisplay[k] = o.di;
      this.displayOfDecode[o.di] = k;
    });

    // Groups of frames that can be decoded on their own, each starting at a key frame.
    this.groupStarts = [];
    samples.forEach((s, di) => {
      if (di === 0 || s.is_sync) this.groupStarts.push(di);
    });

    this._cache = new FrameCache(this.width, this.height);
    this._queue = Promise.resolve();
    this._decoder = null;
    this._closed = false;
    this._sink = null;
    this._error = null;
  }

  _groupOf(di) {
    // last group start <= di
    let lo = 0;
    let hi = this.groupStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.groupStarts[mid] <= di) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  _ensureDecoder() {
    if (this._decoder && this._decoder.state === 'configured') return this._decoder;
    try {
      this._decoder?.close();
    } catch {
      /* already closed */
    }
    this._error = null;
    this._decoder = new VideoDecoder({
      output: (frame) => {
        if (this._sink) this._sink(frame);
        else frame.close();
      },
      error: (e) => {
        this._error = e;
      },
    });
    this._decoder.configure(this.config);
    return this._decoder;
  }

  async _decodeGroup(g) {
    const from = this.groupStarts[g];
    const to = g + 1 < this.groupStarts.length ? this.groupStarts[g + 1] : this.samples.length;
    const decoder = this._ensureDecoder();
    const jobs = [];
    this._sink = (frame) => {
      const k = frame.timestamp;
      jobs.push(
        createImageBitmap(frame)
          .then((bmp) => {
            if (this._closed) bmp.close?.();
            else this._cache.set(k, bmp);
          })
          .finally(() => frame.close()),
      );
    };
    try {
      for (let di = from; di < to; di++) {
        if (this._error) throw this._error;
        const s = this.samples[di];
        decoder.decode(
          new EncodedVideoChunk({
            type: di === from || s.is_sync ? 'key' : 'delta',
            timestamp: this.displayOfDecode[di],
            data: s.data,
          }),
        );
        if (decoder.decodeQueueSize > 12) {
          await new Promise((resolve) => {
            const done = () => {
              decoder.removeEventListener('dequeue', done);
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(done, 250);
            decoder.addEventListener('dequeue', done);
          });
        }
      }
      await decoder.flush();
      await Promise.all(jobs);
      if (this._error) throw this._error;
    } finally {
      this._sink = null;
    }
  }

  getFrame(k) {
    const hit = this._cache.get(k);
    if (hit) return Promise.resolve(hit);
    const run = async () => {
      if (this._closed) throw new Error('Clip was closed');
      const again = this._cache.get(k);
      if (again) return again;
      const focus = k;
      await this._decodeGroup(this._groupOf(this.decodeOfDisplay[k]));
      this._cache.focus = focus;
      const bmp = this._cache.get(k);
      if (!bmp) throw new Error(`Frame ${k + 1} could not be decoded`);
      return bmp;
    };
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  prefetch() {
    // Whole groups of frames are decoded at once, so there is nothing extra to warm up.
  }

  /** How much memory the clip may use for decoded frames: one part in `parts` (see FrameCache.share). */
  shareMemory(parts) {
    this._cache.share(parts);
  }

  release() {
    this._cache.clear();
    try {
      this._decoder?.close();
    } catch {
      /* already closed */
    }
    this._decoder = null;
  }

  close() {
    this._closed = true;
    this.release();
  }
}

export async function openMp4(file) {
  if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') {
    throw new Unsupported('This browser cannot decode video frame by frame');
  }
  if (!window.MP4Box) throw new Unsupported('The MP4 reader did not load');
  if (file.size > MAX_BYTES) throw new Unsupported('The clip is too large to read into memory');

  const buffer = await file.arrayBuffer();
  buffer.fileStart = 0;

  const mp4 = window.MP4Box.createFile();
  let info = null;
  let failure = null;
  mp4.onError = (e) => {
    failure = e;
  };
  mp4.onReady = (i) => {
    info = i;
  };
  mp4.appendBuffer(buffer);
  if (!info) throw new Unsupported(failure ? `Could not read the MP4 structure (${failure})` : 'No video index found in this file');

  const track = info.videoTracks && info.videoTracks[0];
  if (!track) throw new Unsupported('No video track in this file');

  const collected = [];
  mp4.onSamples = (_id, _user, batch) => {
    for (const s of batch) collected.push(s);
  };
  mp4.setExtractionOptions(track.id, null, { nbSamples: 500 });
  mp4.start();
  mp4.flush();

  const samples = collected.filter((s) => s.data && s.data.byteLength > 0);
  if (samples.length === 0) throw new Unsupported('No video frames found in this file');

  const config = {
    codec: track.codec,
    codedWidth: track.video.width,
    codedHeight: track.video.height,
    description: decoderDescription(mp4.getTrackById(track.id)),
    optimizeForLatency: false,
  };
  let support;
  try {
    support = await VideoDecoder.isConfigSupported(config);
  } catch (err) {
    throw new Unsupported(`The browser rejected this video format (${track.codec})`);
  }
  if (!support || !support.supported) throw new Unsupported(`This browser cannot decode ${track.codec}`);

  // Frame rate from the typical gap between frames (the middle value ignores odd first/last gaps).
  const durations = samples.map((s) => s.duration).filter((d) => d > 0).sort((a, b) => a - b);
  const timescale = samples[0].timescale || track.timescale || 1;
  let fps = durations.length ? timescale / durations[durations.length >> 1] : 0;
  if (!(fps >= 0.5 && fps <= 1000)) fps = 30;

  const friendly = { avc1: 'H.264', avc3: 'H.264', hvc1: 'H.265', hev1: 'H.265', vp09: 'VP9', av01: 'AV1' };
  const codecName = friendly[track.codec.slice(0, 4)] || track.codec;

  const container = (info.brands || []).some((b) => String(b).trim() === 'qt') ? 'MOV' : 'MP4';

  const source = new Mp4Source({ samples, config, fps, codecName, container });
  try {
    const first = await source.getFrame(0);
    source.width = first.width;
    source.height = first.height;
    source._cache.resize(first.width, first.height);
  } catch (err) {
    source.close();
    throw new Unsupported(`The video could not be decoded directly (${err.message || err})`);
  }
  return source;
}
