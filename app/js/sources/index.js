// Opens a clip with whichever reader fits it:
//   1. AVI with Motion-JPEG or uncompressed pictures  -> read directly
//   2. MP4 / MOV the browser can decode               -> read directly
//   3. a picture (PNG, JPEG, …)                       -> opened as a clip of one frame
//   4. anything else                                  -> converted on this computer, then read
//
// Every reader gives back the same thing: a "source" with width, height, frameCount, fps,
// and getFrame(i) which resolves to the picture for exactly frame i.

import { Unsupported } from './cache.js';
import { openAvi } from './avi.js';
import { openMp4 } from './mp4.js';
import { openConverted, cancelConversion } from './convert.js';
import { openPicture, isPictureFile } from './picture.js';

export { cancelConversion, isPictureFile };

function ascii(bytes, from, to) {
  let s = '';
  for (let i = from; i < to && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** Which kind of picture a file is, going by its first bytes (and its name, where those say little). */
function pictureType(head, file) {
  if (head[0] === 0x89 && ascii(head, 1, 4) === 'PNG') return 'PNG';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'JPEG';
  if (ascii(head, 0, 4) === 'GIF8') return 'GIF';
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'WebP';
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (['avif', 'avis'].includes(brand)) return 'AVIF';
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'HEIC';
    return null; // a video
  }
  const ii = ascii(head, 0, 2);
  if ((ii === 'II' && head[2] === 42 && head[3] === 0) || (ii === 'MM' && head[2] === 0 && head[3] === 42)) return 'TIFF';
  if (!isPictureFile(file)) return null;
  if (ii === 'BM') return 'BMP';
  return ''; // called a picture by its name or type; the browser will say whether it can show it
}

async function sniff(file) {
  const head = new Uint8Array(await file.slice(0, 132).arrayBuffer());
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'AVI ') return { type: 'avi' };
  if (ascii(head, 128, 132) === 'DICM') return { type: 'dicom' }; // (some start like a TIFF picture)
  const picture = pictureType(head, file);
  if (picture !== null) return { type: 'picture', picture };
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(ascii(head, 4, 8))) return { type: 'mp4' };
  return { type: 'other' };
}

/**
 * @param {File} file
 * @param {{ onStatus?: (text:string)=>void }} [opts]
 */
export async function openClip(file, { onStatus = () => {} } = {}) {
  if (!file || file.size === 0) throw new Error('This file is empty.');
  const { type, picture } = await sniff(file);

  // A picture is shown by the browser or not at all: the converter is for videos.
  if (type === 'picture') {
    onStatus('Reading the picture…');
    return openPicture(file, picture);
  }
  onStatus('Reading the clip…');

  if (type === 'dicom') {
    const err = new Error(
      'This is a DICOM file, which this tool does not read yet. Export the clip as AVI or MP4 from the echo machine or viewer, then open that.',
    );
    err.isAdvice = true;
    throw err;
  }

  let because = '';
  try {
    if (type === 'avi') return await openAvi(file);
    if (type === 'mp4') return await openMp4(file);
  } catch (err) {
    if (!(err instanceof Unsupported)) console.warn('Direct reader failed, trying the converter:', err);
    because = err?.message || String(err);
  }

  return openConverted(file, { onStatus, because });
}
