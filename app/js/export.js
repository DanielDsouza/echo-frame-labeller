// Turning a labelled frame into a downloadable image.

import { drawAnnotations, unitFor } from './annotations.js';
import { zipSync } from '../vendor/fflate/browser.js';

/**
 * Draws a frame and its labels at the clip's full size.
 * @param {number} [unit] the clip's label unit (see unitOf); worked out from the picture if left out
 */
export function renderLabelled(frameImage, items, unit) {
  const canvas = document.createElement('canvas');
  canvas.width = frameImage.width;
  canvas.height = frameImage.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(frameImage, 0, 0);
  drawAnnotations(ctx, items, unit || unitFor(canvas.width, canvas.height));
  return canvas;
}

export function toPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not create the image'))), 'image/png');
  });
}

export function baseName(fileName) {
  const stem = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  const clean = stem.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
  return clean || 'clip';
}

/** e.g. "apical4ch_frame037.png" (frames are counted from 1, as on screen) */
export function frameFileName(clipName, frameIndex, frameCount) {
  const digits = Math.max(3, String(frameCount).length);
  return `${baseName(clipName)}_frame${String(frameIndex + 1).padStart(digits, '0')}.png`;
}

export function download(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * @param {Array<{ name: string, blob: Blob }>} files
 * @returns {Promise<Blob>}
 */
export async function makeZip(files) {
  const entries = {};
  for (const f of files) {
    // PNGs are already compressed, so they are stored as they are.
    entries[f.name] = [new Uint8Array(await f.blob.arrayBuffer()), { level: 0 }];
  }
  return new Blob([zipSync(entries)], { type: 'application/zip' });
}
