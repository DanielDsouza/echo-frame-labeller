// Copies the browser-ready files the app needs out of node_modules into app/vendor,
// so the app runs from plain static files with no build step and no internet.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { licences } from './licences.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');
const out = path.join(root, 'app', 'vendor');

const jobs = [
  // ffmpeg.wasm wrapper (ES modules, including its worker)
  { from: '@ffmpeg/ffmpeg/dist/esm', to: 'ffmpeg', filter: (f) => f.endsWith('.js') },
  // ffmpeg.wasm core (single-threaded build)
  { from: '@ffmpeg/core/dist/esm', to: 'ffmpeg-core', filter: (f) => /\.(js|wasm)$/.test(f) },
  // MP4 / MOV demuxer (classic script, defines window.MP4Box)
  { from: 'mp4box/dist', to: 'mp4box', filter: (f) => f === 'mp4box.all.min.js' },
  // zip writer
  { from: 'fflate/esm', to: 'fflate', filter: (f) => f === 'browser.js' },
  // interface typeface
  {
    from: '@fontsource/ibm-plex-sans/files',
    to: 'fonts',
    filter: (f) => /^ibm-plex-sans-latin-(400|500|600)-normal\.woff2$/.test(f),
  },
];

let copied = 0;
for (const job of jobs) {
  const src = path.join(nm, job.from);
  if (!existsSync(src)) {
    console.error(`vendor: missing ${job.from}. Run "npm install" in ${root} first.`);
    process.exit(1);
  }
  const dest = path.join(out, job.to);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const files = readdirSync(src).filter((f) => statSync(path.join(src, f)).isFile() && job.filter(f));
  if (files.length === 0) {
    console.error(`vendor: nothing matched in ${job.from}; the package layout may have changed.`);
    process.exit(1);
  }
  for (const f of files) {
    cpSync(path.join(src, f), path.join(dest, f));
    copied++;
  }
}
// The licences of what was just copied, for a copy of the app that is put on a web host
// (the start screen links to this file). The installer carries its own Licences.txt.
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
writeFileSync(path.join(out, 'licences.txt'), licences({ root, version, where: (f) => f.replace(/^app\//, '') }));
console.log(`vendor: copied ${copied} files into app/vendor, and wrote licences.txt`);
