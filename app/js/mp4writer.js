// Wraps already-encoded H.264 video in an MP4 file.
// Just enough of the format for one video track at a steady frame rate, with no sound.
// The index is written ahead of the video data, so players can start without reading to the end.

const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const zeros = (n) => new Uint8Array(n);
const u8 = (...values) => Uint8Array.from(values);

function u16(...values) {
  const out = new Uint8Array(values.length * 2);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint16(i * 2, v));
  return out;
}

function u32list(values) {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setUint32(i * 4, values[i]);
  return out;
}
const u32 = (...values) => u32list(values);

function join(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function box(type, ...parts) {
  const body = join(parts);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(text(type), 4);
  out.set(body, 8);
  return out;
}

const fullBox = (type, version, flags, ...parts) => box(type, u32(version * 0x1000000 + flags), ...parts);

const UNITY = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000); // "no rotation or scaling"

function movieIndex({ width, height, timescale, delta, sizes, keys, avcC, colour, madeAt }, dataOffset) {
  const count = sizes.length;
  const duration = count * delta;

  const video = box(
    'avc1',
    zeros(6),
    u16(1), // uses the one data reference below
    zeros(16),
    u16(width, height),
    u32(0x00480000, 0x00480000), // 72 dots per inch, the customary value
    zeros(4),
    u16(1), // one frame per sample
    zeros(32), // encoder name: left blank
    u16(0x0018, 0xffff),
    box('avcC', avcC),
    ...(colour
      ? [box('colr', text('nclx'), u16(colour.primaries, colour.transfer, colour.matrix), u8(colour.fullRange ? 0x80 : 0))]
      : []),
  );

  const samples = box(
    'stbl',
    fullBox('stsd', 0, 0, u32(1), video),
    fullBox('stts', 0, 0, u32(1, count, delta)), // every frame lasts the same time
    fullBox('stss', 0, 0, u32(keys.length), u32list(keys)), // frames a player can jump straight to
    fullBox('stsc', 0, 0, u32(1, 1, count, 1)), // all frames sit together in one run
    fullBox('stsz', 0, 0, u32(0, count), u32list(sizes)),
    fullBox('stco', 0, 0, u32(1, dataOffset)),
  );

  const media = box(
    'mdia',
    fullBox('mdhd', 0, 0, u32(madeAt, madeAt, timescale, duration), u16(0x55c4, 0)), // language: undetermined
    fullBox('hdlr', 0, 0, u32(0), text('vide'), zeros(12), text('VideoHandler\0')),
    box(
      'minf',
      fullBox('vmhd', 0, 1, zeros(8)),
      box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))), // the video is in this same file
      samples,
    ),
  );

  const track = box(
    'trak',
    fullBox('tkhd', 0, 3, u32(madeAt, madeAt, 1, 0, duration, 0, 0), zeros(8), UNITY, u32(width * 0x10000, height * 0x10000)),
    media,
  );

  return box(
    'moov',
    fullBox('mvhd', 0, 0, u32(madeAt, madeAt, timescale, duration, 0x10000), u16(0x0100, 0), zeros(8), UNITY, zeros(24), u32(2)),
    track,
  );
}

/**
 * @param {object} o
 * @param {number} o.width            picture size, both even
 * @param {number} o.height
 * @param {number} o.fps              frames a second (may be fractional)
 * @param {Uint8Array[]} o.samples    one encoded frame each, in playing order, NAL units prefixed by 4-byte lengths
 * @param {number[]} o.keys           1-based numbers of the frames that stand alone (key frames)
 * @param {Uint8Array} o.avcC         the encoder's description of the stream (AVCDecoderConfigurationRecord)
 * @param {{primaries:number, transfer:number, matrix:number, fullRange:boolean}|null} [o.colour]
 * @returns {Blob}
 */
export function writeMp4({ width, height, fps, samples, keys, avcC, colour = null }) {
  if (!samples.length) throw new Error('There are no frames to save.');
  if (!avcC || !avcC.length) throw new Error('The video is missing its description.');
  if (keys[0] !== 1) throw new Error('The video does not start on a complete frame.');
  if (width > 0xffff || height > 0xffff) throw new Error('The picture is too large for an MP4 file.');

  // Time is counted in thousandths of a frame, so the frame rate is kept to three decimal places.
  const delta = 1000;
  const timescale = Math.max(1, Math.round(fps * delta));

  const sizes = samples.map((s) => s.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total + 8 > 0xffffffff || samples.length * delta > 0xffffffff) {
    throw new Error('The clip is too long to save as one MP4 file.');
  }

  const madeAt = Math.min(0xffffffff, Math.floor(Date.now() / 1000) + 2082844800); // MP4 counts seconds from 1904
  const fileType = box('ftyp', text('isom'), u32(0x200), text('isomiso2avc1mp41'));
  const describe = (dataOffset) =>
    movieIndex({ width, height, timescale, delta, sizes, keys, avcC, colour, madeAt }, dataOffset);
  // The index says where the video data starts, which depends on the index's own length:
  // build it once to measure it, then again with the real position.
  const indexLength = describe(0).length;
  const index = describe(fileType.length + indexLength + 8);

  const dataHeader = new Uint8Array(8);
  new DataView(dataHeader.buffer).setUint32(0, total + 8);
  dataHeader.set(text('mdat'), 4);

  return new Blob([fileType, index, dataHeader, ...samples], { type: 'video/mp4' });
}
