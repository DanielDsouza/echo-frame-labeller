#!/usr/bin/env node
// Builds the installer for another Windows laptop, into ./dist:
//
//   EchoFrameLabeller-Setup-<version>.exe         one file: double-click to install
//   EchoFrameLabeller-<version>-manual-install.zip the same thing for PCs that refuse the .exe
//
// Both carry everything the app needs, including the program that runs it (this PC's node.exe),
// so the other laptop needs neither Node.js nor internet. Uses only what Windows already has
// (iexpress.exe) and the libraries already in this project.
//
//   npm run installer

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { licences } from './licences.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, '.stage');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const fail = (message) => {
  console.error(`\n  ${message}\n`);
  process.exit(1);
};
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

if (process.platform !== 'win32') fail('The installer is for Windows and has to be built on Windows.');
const iexpress = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'iexpress.exe');
if (!fs.existsSync(iexpress)) fail(`Windows' own packaging tool was not found: ${iexpress}`);
if (/[^\x20-\x7e]|[ ]/.test(DIST)) fail(`The packaging tool cannot work in a folder whose path has spaces or accented letters:\n  ${DIST}\n  Move the project to a plain path such as C:\\echo-labeller and run this again.`);
if (!fs.existsSync(path.join(ROOT, 'app', 'vendor', 'ffmpeg-core', 'ffmpeg-core.wasm'))) {
  fail('The bundled libraries are missing (app/vendor). Run "npm install" once, then run this again.');
}
if (!fs.existsSync(path.join(ROOT, 'app', 'samples', 'sample-echo.avi'))) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'make-sample.mjs')], { stdio: 'inherit' });
}
if (!fs.existsSync(path.join(ROOT, 'installer', 'app.ico'))) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'make-icon.mjs')], { stdio: 'inherit' });
}

/* ---------- what goes on the other laptop ---------- */

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

const sources = [
  ...['server.mjs', 'launch.mjs'].map((f) => [f, path.join(ROOT, f)]),
  ...walk(path.join(ROOT, 'app')).map((f) => [`app/${f}`, path.join(ROOT, 'app', ...f.split('/'))]),
  ['setup/setup.mjs', path.join(ROOT, 'installer', 'setup.mjs')],
  ['setup/problem.html', path.join(ROOT, 'installer', 'problem.html')],
  ['app.ico', path.join(ROOT, 'installer', 'app.ico')],
  ['Echo frame labeller.cmd', path.join(ROOT, 'installer', 'Echo frame labeller.cmd')],
  [
    'Licences.txt',
    Buffer.from(
      licences({ root: ROOT, version, node: process.version, where: (f) => f.split('/').join('\\') }).replace(/\r?\n/g, '\r\n'),
      'utf8',
    ),
  ],
];

/* ---------- pack ---------- */

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });

console.log(`\n  Echo frame labeller ${version}: building the installer\n`);

const runtime = fs.readFileSync(process.execPath);
const files = sources.map(([name, from]) => {
  const data = Buffer.isBuffer(from) ? from : fs.readFileSync(from);
  return { path: name, size: data.length, sha256: sha256(data), data };
});
const index = Buffer.from(
  JSON.stringify({
    app: 'EchoFrameLabeller',
    version,
    built: new Date().toISOString(),
    runtime: { version: process.version, arch: process.arch, size: runtime.length, sha256: sha256(runtime) },
    files: files.map(({ path: p, size, sha256: h }) => ({ path: p, size, sha256: h })),
  }),
  'utf8',
);
// payload.pak: 8 bytes that name the format, the length of the list, the list's SHA-256,
// the list itself (JSON), then every file one after another.
const head = Buffer.alloc(44);
head.write('EFLPAK1\n', 0, 'latin1');
head.writeUInt32LE(index.length, 8);
createHash('sha256').update(index).digest().copy(head, 12);
const payload = Buffer.concat([head, index, ...files.map((f) => f.data)]);

const setup = fs.readFileSync(path.join(ROOT, 'installer', 'setup.mjs'));
const readme = Buffer.from(
  [
    `Echo frame labeller ${version}: installing from the zip`,
    '',
    `Use this zip only if Windows will not run EchoFrameLabeller-Setup-${version}.exe.`,
    'It installs exactly the same thing.',
    '',
    '1. Extract the zip first: right-click it and choose "Extract All".',
    '2. In the folder that opens, double-click Install.',
    '   If Windows asks whether to run it, choose Run (or More info, then Run anyway).',
    '3. The app opens in your browser. Next time, open it from the Start menu or the',
    '   desktop: look for "Echo frame labeller".',
    '',
    'After that you can delete the zip and the extracted folder.',
    '',
    'It needs Windows 10 or 11 (64-bit) and Microsoft Edge or Google Chrome.',
    'Nothing is downloaded, and no administrator password is needed.',
    'To remove the app later: Windows Settings, Apps, Installed apps.',
    '',
  ].join('\r\n'),
  'utf8',
);

fs.writeFileSync(path.join(STAGE, 'node.exe'), runtime);
fs.writeFileSync(path.join(STAGE, 'setup.mjs'), setup);
fs.writeFileSync(path.join(STAGE, 'payload.pak'), payload);
console.log(`  Packed ${files.length} files of the app (${mb(payload.length)}) and Node.js ${process.version} (${mb(runtime.length)})`);

// Windows trusts node.exe on the other laptop because Node's makers signed it. Say so if not.
try {
  const status = execFileSync(
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-AuthenticodeSignature -LiteralPath $env:EFL_NODE).Status'],
    { encoding: 'utf8', env: { ...process.env, EFL_NODE: process.execPath }, windowsHide: true },
  ).trim();
  if (status !== 'Valid') console.log(`  Note: this PC's node.exe is not signed by its makers (${status}). Some laptops may refuse to run it;\n  building with the official Node.js from https://nodejs.org avoids that.`);
} catch {
  // could not check; not a reason to stop
}

/* ---------- the one-file installer (Windows' own self-extractor) ---------- */

const exe = path.join(DIST, `EchoFrameLabeller-Setup-${version}.exe`);
fs.rmSync(exe, { force: true });
const sed = path.join(STAGE, 'setup.sed');
fs.writeFileSync(
  sed,
  [
    '[Version]',
    'Class=IEXPRESS',
    'SEDVersion=3',
    '[Options]',
    'PackagePurpose=InstallApp',
    'ShowInstallProgramWindow=0',
    'HideExtractAnimation=0',
    'UseLongFileName=1',
    'InsideCompressed=0',
    'CAB_FixedSize=0',
    'CAB_ResvCodeSigning=0',
    'RebootMode=N',
    'InstallPrompt=%InstallPrompt%',
    'DisplayLicense=%DisplayLicense%',
    'FinishMessage=%FinishMessage%',
    'TargetName=%TargetName%',
    'FriendlyName=%FriendlyName%',
    'AppLaunched=%AppLaunched%',
    'PostInstallCmd=%PostInstallCmd%',
    'AdminQuietInstCmd=%AdminQuietInstCmd%',
    'UserQuietInstCmd=%UserQuietInstCmd%',
    'SourceFiles=SourceFiles',
    '[Strings]',
    `InstallPrompt=Install Echo frame labeller ${version} for your Windows account? It needs no internet and no administrator password.`,
    'DisplayLicense=',
    'FinishMessage=',
    `TargetName=${exe}`,
    'FriendlyName=Echo frame labeller',
    'AppLaunched=node.exe setup.mjs',
    'PostInstallCmd=<None>',
    'AdminQuietInstCmd=node.exe setup.mjs --quiet',
    'UserQuietInstCmd=node.exe setup.mjs --quiet',
    'FILE0="node.exe"',
    'FILE1="setup.mjs"',
    'FILE2="payload.pak"',
    '[SourceFiles]',
    `SourceFiles0=${STAGE}\\`,
    '[SourceFiles0]',
    '%FILE0%=',
    '%FILE1%=',
    '%FILE2%=',
    '',
  ].join('\r\n'),
  'latin1',
);
// The packaging tool keeps its working files next to the .exe it is making, and leaves them
// behind if it is stopped half-way.
const clearLeftovers = () => {
  for (const name of fs.readdirSync(DIST)) {
    if (/^~EchoFrameLabeller-Setup-.*\.(CAB|DDF|RPT|INF)$/i.test(name)) fs.rmSync(path.join(DIST, name), { force: true });
  }
};
clearLeftovers();
const PACKING_MINUTES = 45; // two or three as a rule; much longer when the PC is busy or dozing
console.log('  Making the Setup .exe (this takes two or three minutes)...');
try {
  execFileSync(iexpress, ['/N', '/Q', sed], { cwd: STAGE, stdio: 'ignore', timeout: PACKING_MINUTES * 60 * 1000 });
} catch (err) {
  clearLeftovers();
  if (err.code === 'ETIMEDOUT') {
    fail(`Windows' packaging tool had not finished after ${PACKING_MINUTES} minutes, so it was stopped.\n  The PC was probably busy or went to sleep. Nothing in dist was replaced; run "npm run installer" again.`);
  }
  fail(`Windows' packaging tool stopped with an error: ${err.message}`);
}
clearLeftovers();
if (!fs.existsSync(exe) || fs.statSync(exe).size < 10e6) fail('The packaging tool finished without making the Setup .exe.');

/* ---------- the zip, for PCs that refuse the .exe ---------- */

const zip = path.join(DIST, `EchoFrameLabeller-${version}-manual-install.zip`);
console.log('  Making the zip...');
const install = fs.readFileSync(path.join(ROOT, 'installer', 'Install.cmd'));
fs.writeFileSync(
  zip,
  zipSync(
    {
      'Install.cmd': [install, { level: 6 }],
      'Read me first.txt': [readme, { level: 6 }],
      'node.exe': [runtime, { level: 6 }],
      'setup.mjs': [setup, { level: 6 }],
      'payload.pak': [payload, { level: 6 }],
    },
    { mtime: new Date() },
  ),
);

fs.rmSync(STAGE, { recursive: true, force: true });

// Only the newest installer stays in dist, so there is no doubt which one to hand over.
const keep = new Set([path.basename(exe), path.basename(zip)]);
for (const name of fs.readdirSync(DIST)) {
  const older = /^EchoFrameLabeller-Setup-[\d.]+\.exe$/.test(name) || /^EchoFrameLabeller-[\d.]+-manual-install\.zip$/.test(name);
  if (older && !keep.has(name)) {
    fs.rmSync(path.join(DIST, name), { force: true });
    console.log(`  Removed the older build ${name}`);
  }
}

console.log('\n  Done:\n');
for (const file of [exe, zip]) {
  console.log(`    ${path.relative(ROOT, file)}   ${mb(fs.statSync(file).size)}`);
  console.log(`      SHA-256 ${sha256(fs.readFileSync(file))}`);
}
console.log('');
