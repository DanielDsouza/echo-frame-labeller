#!/usr/bin/env node
// Checks that the app/ folder is ready to be put on a web host such as GitHub Pages:
// every file the pages need is there, both pages carry the security rule, and nothing in them
// depends on being at the top of a site, or on Windows treating capitals and small letters in
// file names as the same. The publishing workflow runs this and stops if it fails.
//
//   npm run check-site
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'app');
const problems = [];

const NEEDED = [
  ['index.html', 500],
  ['selftest.html', 500],
  ['styles.css', 500],
  ['favicon.ico', 100],
  ['js/main.js', 5000],
  ['vendor/ffmpeg/index.js', 50],
  ['vendor/ffmpeg/worker.js', 500],
  ['vendor/ffmpeg-core/ffmpeg-core.js', 10_000],
  ['vendor/ffmpeg-core/ffmpeg-core.wasm', 10_000_000],
  ['vendor/mp4box/mp4box.all.min.js', 10_000],
  ['vendor/fflate/browser.js', 5000],
  ['vendor/fonts/ibm-plex-sans-latin-400-normal.woff2', 5000],
  ['vendor/fonts/ibm-plex-sans-latin-500-normal.woff2', 5000],
  ['vendor/fonts/ibm-plex-sans-latin-600-normal.woff2', 5000],
  ['vendor/licences.txt', 1000],
  ['samples/sample-echo.avi', 100_000],
];
// A web host tells "Main.js" from "main.js"; Windows does not. So a file counts as there only
// if every part of its name is spelled exactly as asked for.
const names = new Map();
const namesIn = (dir) => {
  if (!names.has(dir)) names.set(dir, fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? new Set(fs.readdirSync(dir)) : new Set());
  return names.get(dir);
};
/** Is this file there, inside app/, under exactly this name? */
const exactly = (full) => {
  const rel = path.relative(app, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let dir = app;
  for (const part of rel.split(path.sep)) {
    if (!namesIn(dir).has(part)) return false;
    dir = path.join(dir, part);
  }
  return true;
};

for (const [file, atLeast] of NEEDED) {
  const full = path.join(app, ...file.split('/'));
  if (!exactly(full)) problems.push(`app/${file} is missing (run "npm install", and "npm run sample" for the sample clip)`);
  else if (fs.statSync(full).size < atLeast) problems.push(`app/${file} is too small to be whole (${fs.statSync(full).size} bytes)`);
}

// The rule the local server sends, read out of server.mjs.
const tidy = (rule) =>
  rule
    .split(';')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('; ');
const serverText = fs.readFileSync(path.join(root, 'server.mjs'), 'utf8');
const block = /const CSP = \[([\s\S]*?)\]\.join\('; '\)/.exec(serverText);
const sent = block ? tidy([...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).join('; ')) : '';
if (!sent) problems.push('the security rule could not be read from server.mjs (const CSP = [...])');

for (const page of ['index.html', 'selftest.html']) {
  const full = path.join(app, page);
  if (!fs.existsSync(full)) continue;
  const html = fs.readFileSync(full, 'utf8');
  const tag = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(html);
  if (!tag) problems.push(`app/${page} does not carry the security rule (the Content-Security-Policy tag in its head)`);
  else {
    const rule = tidy(tag[1]);
    if (sent && rule !== sent) problems.push(`the security rule in app/${page} is not the one in server.mjs:\n      page:   ${rule}\n      server: ${sent}`);
    if (!/connect-src 'self'( blob:| data:)*(;|$)/.test(rule)) problems.push(`the security rule in app/${page} lets the page reach other addresses (connect-src)`);
    if (html.indexOf(tag[0]) > html.search(/<(script|link)\b/i)) problems.push(`in app/${page} the security rule must come before any script or stylesheet`);
  }
  // A project site lives in a folder (https://name.github.io/project/), so nothing may point at the top of the site.
  const rooted = [...html.matchAll(/\b(?:src|href)="(\/[^"]*)"/g)].map((m) => m[1]);
  if (rooted.length) problems.push(`app/${page} points at the top of the site, which breaks in a sub-folder: ${rooted.join(', ')}`);
}

// Every file that a page, a stylesheet or a script points at must be there under exactly that name.
const FILE_NAME = /\.(?:m?js|wasm|html|css|avi|txt|woff2|ico|png|json)$/;
const at = (from, ref) => path.resolve(path.dirname(from), ...ref.split(/[?#]/)[0].split('/'));
const listed = (dir, wanted) =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => wanted.test(f)).map((f) => path.join(dir, f)) : [];
const scripts = ['js', 'js/sources', 'js/dev', 'vendor/ffmpeg', 'vendor/fflate'].flatMap((d) => listed(path.join(app, ...d.split('/')), /\.js$/));
const pages = listed(app, /\.html$/);
const sheets = listed(app, /\.css$/);
const page = path.join(app, 'index.html'); // what a page-relative address is measured from
let references = 0;
const missing = (from, ref, ...places) => {
  references++;
  if (!places.some(exactly)) problems.push(`app/${path.relative(app, from).split(path.sep).join('/')} points at "${ref}", and no file has exactly that name (capitals count on a web host)`);
};
for (const file of scripts) {
  const text = fs.readFileSync(file, 'utf8');
  const strict = new Set();
  // imports, and addresses worked out from the script's own place
  for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"\n]+)['"]|new URL\(\s*['"]([^'"\n]+)['"]\s*,\s*import\.meta\.url/g)) {
    const ref = m[1] ?? m[2];
    if (!/^\.{1,2}\//.test(ref)) continue;
    strict.add(ref);
    missing(file, ref, at(file, ref));
  }
  // any other file name with a folder in it: measured from the script or from the page
  // (in the app's own scripts only: a library's comments hold made-up examples)
  if (path.relative(app, file).startsWith('vendor')) continue;
  for (const m of text.matchAll(/['"`]((?:\.{1,2}\/)?(?:[\w@.-]+\/)*[\w@.-]+)['"`]/g)) {
    const ref = m[1];
    if (!ref.includes('/') || !FILE_NAME.test(ref) || strict.has(ref)) continue;
    missing(file, ref, at(file, ref), at(page, ref));
  }
}
for (const file of pages) {
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    const ref = m[1];
    if (/^[a-z][a-z0-9+.-]*:|^#|^\/|\/$/i.test(ref)) continue; // another kind of address, a place in the page, or a folder
    missing(file, ref, at(file, ref));
  }
}
for (const file of sheets) {
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
    if (/^(?:data|blob|https?):|^#/i.test(m[1])) continue;
    missing(file, m[1], at(file, m[1]));
  }
}
if (references < 40) problems.push(`only ${references} file references were found in the app, so this check is no longer reading it properly`);

if (problems.length) {
  console.error(`\n  The site is not ready to publish:\n\n${problems.map((p) => `    - ${p}`).join('\n')}\n`);
  process.exit(1);
}
const bytes = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? bytes(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
console.log(`\n  The site in app/ is ready to publish: ${NEEDED.length} needed files are there, all ${references} file references match a file exactly, both pages carry the security rule, ${(bytes(app) / 1e6).toFixed(1)} MB in all.\n`);
