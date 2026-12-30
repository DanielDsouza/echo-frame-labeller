// Writes the bundled sample clip: a short, clearly synthetic "echo-like" loop.
// No real scan data is involved. Run with: npm run sample
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRawAvi, echoFrame } from '../app/js/dev/synth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'app', 'samples');
const frames = 36;

const avi = makeRawAvi({
  width: 400,
  height: 300,
  frames,
  fps: 30,
  bits: 8,
  draw: (i, px, w, h) => echoFrame(i, px, w, h, frames),
});

mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, 'sample-echo.avi');
writeFileSync(file, avi);
console.log(`sample: wrote ${file} (${(avi.length / 1024 / 1024).toFixed(1)} MB, ${frames} frames)`);
