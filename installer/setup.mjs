#!/usr/bin/env node
// Installs, repairs or removes the Echo frame labeller for the signed-in Windows user.
// It needs no administrator rights and no internet. It is run by the Setup .exe, by
// Install.cmd from the zip, and (with --uninstall) by "Installed apps" in Windows Settings.
//
//   node setup.mjs                install or repair, then open the app
//   node setup.mjs --no-launch    install without opening the app
//   node setup.mjs --quiet        never wait for a key press
//   node setup.mjs --uninstall    remove the app
//
// Running it again over an existing install replaces every file, so it is also the repair.
//
// For testing only: ECHO_LABELLER_SETUP_SANDBOX=<folder> keeps every change inside that folder
// (and under a throwaway registry key) instead of the real profile, and
// ECHO_LABELLER_SETUP_NO_POWERSHELL=1 forces the shortcut fallback.

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = { id: 'EchoFrameLabeller', name: 'Echo frame labeller', mark: 'echo-labeller' };
const MAGIC = 'EFLPAK1\n';
const FIRST_PORT = 5180;
const PORTS = 21;
const LOG = path.join(os.tmpdir(), `${APP.id}-setup.log`);

const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const quiet = has('--quiet') || !!process.env.ECHO_LABELLER_SETUP_QUIET;

process.title = `${APP.name} setup`;

/* ---------- saying things ---------- */

const logLines = [];
const note = (text) => logLines.push(`${new Date().toISOString()}  ${text}`);
function say(text = '') {
  console.log(text ? `  ${text}` : '');
  if (text) note(text);
}
function saveLog() {
  try {
    fs.writeFileSync(LOG, logLines.join('\r\n') + '\r\n');
  } catch {
    // the log is a convenience only
  }
}

/** Something went wrong that the person can act on: `message` says what, `advice` says what to do. */
class Problem extends Error {
  constructor(message, advice = '') {
    super(message);
    this.advice = advice;
  }
}

const damaged = (what) =>
  new Problem(
    `This installer file is damaged (${what}).`,
    'Copy or download the installer again from where you got it, then run it again.',
  );

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function closeWindowAfter(seconds, code) {
  saveLog();
  if (quiet || !process.stdin.isTTY) process.exit(code);
  console.log('');
  console.log(
    seconds > 60
      ? '  Press any key to close this window.'
      : `  This window closes by itself in ${seconds} seconds. Press any key to close it now.`,
  );
  try {
    process.stdin.setRawMode(true);
  } catch {
    // not a real keyboard: the timer below still closes the window
  }
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
  setTimeout(() => process.exit(code), seconds * 1000);
}

/* ---------- Windows helpers ---------- */

const system32 = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);

function run(exe, list, extra = {}) {
  return execFileSync(exe, list, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...extra,
  });
}

function regRead(key, name) {
  try {
    const out = run(system32('reg.exe'), ['query', key, '/v', name]);
    return (/REG_(?:EXPAND_)?SZ[ \t]+(.+?)[ \t]*$/im.exec(out) || [])[1] || '';
  } catch {
    return '';
  }
}

/** Where Windows keeps one of the user's folders (it may have been moved, for example into OneDrive). */
function shellFolder(name, fallback) {
  const raw = regRead('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', name);
  const full = raw.replace(/%([^%]+)%/g, (all, v) => process.env[v] ?? all);
  return full && !full.includes('%') && path.isAbsolute(full) ? full : fallback;
}

function places() {
  const sandbox = process.env.ECHO_LABELLER_SETUP_SANDBOX;
  if (sandbox) {
    const root = path.resolve(sandbox);
    return {
      dir: path.join(root, 'Programs', APP.id),
      startMenu: path.join(root, 'Start Menu'),
      desktop: path.join(root, 'Desktop'),
      regKey: `HKCU\\Software\\${APP.id}SetupTest\\Uninstall\\${APP.id}`,
    };
  }
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return {
    dir: path.join(local, 'Programs', APP.id),
    startMenu: shellFolder('Programs', path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs')),
    desktop: shellFolder('Desktop', path.join(home, 'Desktop')),
    regKey: `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP.id}`,
  };
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function retry(fn, tries = 10, wait = 400) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (err) {
      if (i >= tries - 1 || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err.code)) throw err;
      await sleep(wait);
    }
  }
}

const remove = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

/* ---------- the copy of the app that may be running ---------- */

function ask(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/__instance', timeout: 800 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

/** Copies of the app that are running from `dir` right now: [{ port, pid }]. */
async function running(dir) {
  const ports = Array.from({ length: PORTS }, (_, i) => FIRST_PORT + i);
  const answers = await Promise.all(ports.map(ask));
  const found = [];
  answers.forEach((a, i) => {
    if (a && a.name === APP.mark && Number.isInteger(a.pid) && samePath(String(a.root), dir)) {
      found.push({ port: ports[i], pid: a.pid });
    }
  });
  return found;
}

function isNode(pid) {
  try {
    return /"node\.exe"/i.test(run(system32('tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']));
  } catch {
    return true; // could not check; the answer on the port already named this process
  }
}

async function stopRunning(dir) {
  const copies = await running(dir);
  for (const { pid, port } of copies) {
    note(`stopping the running copy: process ${pid} on port ${port}`);
    if (!isNode(pid)) continue;
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  }
  if (!copies.length) return 0;
  for (let i = 0; i < 25; i++) {
    await sleep(200);
    if (!(await running(dir)).length) return copies.length;
  }
  throw new Problem(
    `${APP.name} is open and could not be stopped.`,
    'Restart the laptop, then run this again.',
  );
}

async function waitUntilRunning(dir, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const copies = await running(dir);
    if (copies.length) return copies[0];
    await sleep(300);
  }
  return null;
}

/* ---------- the packed app (payload.pak) ---------- */

function openPayload() {
  const file = path.join(HERE, 'payload.pak');
  if (!fs.existsSync(file)) {
    throw new Problem(
      'Part of the installer is missing (payload.pak).',
      'If you opened Install from inside the zip, extract the whole zip first: right-click the zip, choose "Extract All", then run Install from the extracted folder.',
    );
  }
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(44);
  if (fs.readSync(fd, head, 0, 44, 0) !== 44 || head.toString('latin1', 0, 8) !== MAGIC) throw damaged('it does not start as it should');
  const length = head.readUInt32LE(8);
  if (length < 2 || length > 8 * 1024 * 1024) throw damaged('its list of files is unreadable');
  const json = Buffer.alloc(length);
  if (fs.readSync(fd, json, 0, length, 44) !== length) throw damaged('it is cut short');
  if (!createHash('sha256').update(json).digest().equals(head.subarray(12, 44))) throw damaged('its list of files is changed');
  const index = JSON.parse(json.toString('utf8'));
  const start = 44 + length;
  const total = index.files.reduce((sum, f) => sum + f.size, 0);
  if (fs.fstatSync(fd).size !== start + total) throw damaged('it is cut short');
  return { fd, index, start, total };
}

function unpack(payload, dest) {
  const chunk = Buffer.alloc(4 * 1024 * 1024);
  let at = payload.start;
  for (const f of payload.index.files) {
    const parts = String(f.path).split('/');
    if (!f.path || path.isAbsolute(f.path) || parts.some((p) => !p || p === '.' || p === '..' || /[:\\]/.test(p))) {
      throw damaged('it names a file it should not');
    }
    const target = path.join(dest, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const out = fs.openSync(target, 'w');
    const hash = createHash('sha256');
    let left = f.size;
    try {
      while (left > 0) {
        const n = fs.readSync(payload.fd, chunk, 0, Math.min(chunk.length, left), at);
        if (n <= 0) throw damaged('it is cut short');
        const piece = chunk.subarray(0, n);
        hash.update(piece);
        fs.writeSync(out, piece);
        at += n;
        left -= n;
      }
    } finally {
      fs.closeSync(out);
    }
    if (hash.digest('hex') !== f.sha256) throw damaged(`${f.path} does not match`);
  }
}

function hashFile(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const chunk = Buffer.alloc(4 * 1024 * 1024);
  try {
    for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0; ) hash.update(chunk.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** The program that runs the app: the node.exe that came in the installer. */
function copyRuntime(index, dest) {
  const beside = path.join(HERE, 'node.exe');
  const source = fs.existsSync(beside) ? beside : process.execPath;
  const target = path.join(dest, 'runtime', 'node.exe');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  const matches = !index.runtime || hashFile(target) === index.runtime.sha256;
  if (!matches && source === beside) throw damaged('node.exe does not match');
  if (!matches) note(`runtime taken from ${source}; it is not the one this installer was built with`);
}

/* ---------- what an install leaves behind, and how it is found again ---------- */

const markerFile = (dir) => path.join(dir, 'setup', 'installed.json');

function readMarker(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(markerFile(dir), 'utf8'));
    return m && m.id === APP.id ? m : null;
  } catch {
    return null;
  }
}

const looksLikeOurs = (dir) =>
  !!readMarker(dir) || (fs.existsSync(path.join(dir, 'server.mjs')) && fs.existsSync(path.join(dir, 'app', 'index.html')));

const isEmpty = (dir) => {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return true;
  }
};

/* ---------- shortcuts ---------- */

const LINK_NAME = `${APP.name}.lnk`;

function shortcutsWithWindows(files, link) {
  if (process.env.ECHO_LABELLER_SETUP_NO_POWERSHELL) throw new Error('PowerShell switched off for a test');
  // Paths travel in environment variables, so nothing in them needs quoting.
  const script =
    "$ErrorActionPreference = 'Stop'; $shell = New-Object -ComObject WScript.Shell; " +
    "foreach ($file in ($env:EFL_FILES -split '\\|')) { " +
    '$s = $shell.CreateShortcut($file); $s.TargetPath = $env:EFL_TARGET; $s.Arguments = $env:EFL_ARGS; ' +
    '$s.WorkingDirectory = $env:EFL_DIR; $s.IconLocation = $env:EFL_ICON; $s.Description = $env:EFL_DESC; ' +
    '$s.WindowStyle = 7; $s.Save() }';
  run(system32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: {
      ...process.env,
      EFL_FILES: files.join('|'),
      EFL_TARGET: link.target,
      EFL_ARGS: link.args,
      EFL_DIR: link.dir,
      EFL_ICON: link.icon,
      EFL_DESC: link.description,
    },
  });
}

/**
 * A shortcut file written byte by byte, for PCs where Windows will not let PowerShell make one
 * (locked-down script settings). It holds the same things: what to run, with what, where, which
 * icon, and "start minimised". Layout: the Shell Link format, header + text fields + one block
 * that names the target by its path.
 */
function shortcutByHand(file, link) {
  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0);
    return b;
  };
  const text = (s) => {
    const b = Buffer.alloc(2 + s.length * 2);
    b.writeUInt16LE(s.length, 0);
    b.write(s, 2, 'utf16le');
    return b;
  };
  if (link.target.length > 259) throw new Error('the path is too long for a shortcut');

  const HAS_NAME = 0x4, HAS_WORKING_DIR = 0x10, HAS_ARGUMENTS = 0x20, HAS_ICON = 0x40, IS_UNICODE = 0x80, HAS_EXP_STRING = 0x200;
  const header = Buffer.alloc(76);
  header.writeUInt32LE(76, 0);
  Buffer.from('0114020000000000c000000000000046', 'hex').copy(header, 4); // the Shell Link class id
  header.writeUInt32LE(HAS_NAME | HAS_WORKING_DIR | HAS_ARGUMENTS | HAS_ICON | IS_UNICODE | HAS_EXP_STRING, 20);
  header.writeUInt32LE(0x20, 24); // the target is an ordinary file
  header.writeUInt32LE(7, 60); // open minimised

  const target = Buffer.alloc(788); // size, signature, the path as 260 bytes of ANSI and 260 UTF-16 characters
  target.writeUInt32LE(788, 0);
  target.writeUInt32LE(0xa0000001, 4);
  target.write(link.target, 8, 'latin1');
  target.write(link.target, 268, 'utf16le');

  fs.writeFileSync(
    file,
    Buffer.concat([header, text(link.description), text(link.dir), text(link.args), text(link.icon), target, u32(0)]),
  );
}

/** Makes the shortcuts and returns the ones that now exist. */
function makeShortcuts(where, dir) {
  const link = {
    target: path.join(dir, 'runtime', 'node.exe'),
    args: `"${path.join(dir, 'launch.mjs')}"`,
    dir,
    icon: path.join(dir, 'app.ico'),
    description: 'Label frames of cardiac echo clips',
  };
  const files = [];
  for (const folder of [where.startMenu, where.desktop]) {
    try {
      fs.mkdirSync(folder, { recursive: true });
      files.push(path.join(folder, LINK_NAME));
    } catch (err) {
      note(`no shortcut in ${folder}: ${err.message}`);
    }
  }
  try {
    shortcutsWithWindows(files, link);
  } catch (err) {
    note(`Windows did not make the shortcuts (${String(err.message).split('\n')[0]}); writing them directly`);
    for (const file of files) {
      try {
        shortcutByHand(file, link);
      } catch (e) {
        note(`could not write ${file}: ${e.message}`);
      }
    }
  }
  return files.filter((f) => fs.existsSync(f));
}

/* ---------- the entry in "Installed apps" ---------- */

function register(regKey, dir, version, sizeKb) {
  const reg = system32('reg.exe');
  const node = path.join(dir, 'runtime', 'node.exe');
  const today = new Date();
  const date = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
  const values = [
    ['DisplayName', 'REG_SZ', APP.name],
    ['DisplayVersion', 'REG_SZ', version],
    ['InstallLocation', 'REG_SZ', dir],
    ['DisplayIcon', 'REG_SZ', path.join(dir, 'app.ico')],
    ['UninstallString', 'REG_SZ', `"${node}" "${path.join(dir, 'setup', 'setup.mjs')}" --uninstall`],
    ['InstallDate', 'REG_SZ', date],
    ['EstimatedSize', 'REG_DWORD', String(sizeKb)],
    ['NoModify', 'REG_DWORD', '1'],
    ['NoRepair', 'REG_DWORD', '1'],
  ];
  for (const [name, type, data] of values) run(reg, ['add', regKey, '/v', name, '/t', type, '/d', data, '/f']);
}

/* ---------- install ---------- */

async function install() {
  const where = places();
  const dir = where.dir;
  const payload = openPayload();
  const { version } = payload.index;
  const megabytes = Math.round((payload.total + (payload.index.runtime?.size || 0)) / 1e6);

  say(`${APP.name} ${version}`);
  say('');
  const before = readMarker(dir);
  say(before ? `Replacing the copy that is installed (${before.version}).` : 'Installing for your Windows account. Nothing else on this laptop is changed.');
  note(`from ${HERE}`);
  note(`to ${dir}`);

  // 1. Build the new copy next to the final place, so a failure leaves any old copy untouched.
  const fresh = `${dir}.new`;
  const old = `${dir}.old`;
  say(`Copying the app (${megabytes} MB)...`);
  remove(fresh);
  fs.mkdirSync(fresh, { recursive: true });
  try {
    unpack(payload, fresh);
    copyRuntime(payload.index, fresh);
  } catch (err) {
    remove(fresh);
    if (err.code === 'ENOSPC') {
      throw new Problem('There is not enough free space on the disk.', `Free about ${megabytes * 2} MB, then run the installer again.`);
    }
    throw err;
  } finally {
    fs.closeSync(payload.fd);
  }

  // 2. Swap it in.
  if (await stopRunning(dir)) say('Closed the copy that was running.');
  let movedAside = '';
  try {
    remove(old);
    if (fs.existsSync(dir) && !isEmpty(dir)) {
      if (looksLikeOurs(dir)) {
        await retry(() => fs.renameSync(dir, old));
      } else {
        // Not made by this installer: keep it, out of the way.
        movedAside = `${dir}.kept-${Date.now()}`;
        await retry(() => fs.renameSync(dir, movedAside));
      }
    } else {
      remove(dir);
    }
    await retry(() => fs.renameSync(fresh, dir));
  } catch (err) {
    // Put the old copy back if it was moved and the new one did not land.
    if (!fs.existsSync(dir) && fs.existsSync(old)) {
      try {
        fs.renameSync(old, dir);
      } catch {
        // reported below either way
      }
    }
    remove(fresh);
    note(String(err.stack || err));
    throw new Problem(
      'Windows would not let the installer replace the old copy.',
      `Close the ${APP.name} tab in your browser, wait a few seconds and run the installer again. If it keeps happening, restart the laptop first.`,
    );
  }
  try {
    remove(old);
  } catch {
    // leftovers are removed by the next install
  }
  if (movedAside) say(`A folder that was already there was kept as ${movedAside}`);

  // 3. Shortcuts and the "Installed apps" entry.
  say('Adding the shortcuts...');
  const shortcuts = makeShortcuts(where, dir);
  let registered = true;
  try {
    register(where.regKey, dir, version, Math.round((payload.total + (payload.index.runtime?.size || 0)) / 1024));
  } catch (err) {
    registered = false;
    note(`could not add the Installed apps entry: ${String(err.message).split('\n')[0]}`);
  }
  fs.writeFileSync(
    markerFile(dir),
    JSON.stringify({ id: APP.id, name: APP.name, version, installedAt: new Date().toISOString(), shortcuts, regKey: registered ? where.regKey : '' }, null, 2),
  );

  // 4. Open it.
  let opened = null;
  if (!has('--no-launch')) {
    say('Opening the app...');
    spawn(path.join(dir, 'runtime', 'node.exe'), [path.join(dir, 'launch.mjs')], {
      cwd: dir,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    }).unref();
    opened = await waitUntilRunning(dir, 20000);
  }

  say('');
  say(`${APP.name} ${version} is installed.`);
  if (opened && process.env.ECHO_LABELLER_NO_OPEN) say(`It is running at http://localhost:${opened.port}/ (the browser was not opened: test setting).`);
  else if (opened) say(`It is open in your browser now, at http://localhost:${opened.port}/`);
  else if (!has('--no-launch')) say('It did not open by itself. Open it from the Start menu; if that fails too, restart the laptop and try again.');
  if (shortcuts.length) {
    say(`Next time, open it from the Start menu or the desktop: look for "${APP.name}".`);
  } else {
    say('The shortcuts could not be made. To open the app, double-click this file:');
    say(`  ${path.join(dir, `${APP.name}.cmd`)}`);
  }
  if (!registered) say(`To remove it later, delete the folder ${dir}`);
  else say('To remove it later: Windows Settings, Apps, Installed apps.');
}

/* ---------- uninstall ---------- */

async function uninstall() {
  // Normally this file runs from <the app's folder>\setup, so the folder above is the app.
  const above = path.dirname(HERE);
  const where = places();
  const dir = readMarker(above) ? above : where.dir;
  const marker = readMarker(dir);

  say(`Removing ${APP.name}`);
  say('');
  if (!marker && !looksLikeOurs(dir)) {
    say('It is not installed for this Windows account, so there is nothing to remove.');
    return;
  }
  note(`from ${dir}`);

  if (await stopRunning(dir)) say('Closed the copy that was running.');

  const shortcuts = marker?.shortcuts?.length
    ? marker.shortcuts
    : [path.join(where.startMenu, LINK_NAME), path.join(where.desktop, LINK_NAME)];
  for (const file of shortcuts) {
    if (path.basename(file).toLowerCase() !== LINK_NAME.toLowerCase()) continue;
    try {
      fs.rmSync(file, { force: true });
    } catch (err) {
      note(`could not remove ${file}: ${err.message}`);
    }
  }

  const regKey = marker?.regKey || where.regKey;
  try {
    run(system32('reg.exe'), ['delete', regKey, '/f']);
  } catch {
    // it was not there
  }

  // This program is running from inside the folder it removes. Windows will not delete a
  // program that is running, so whatever is left is removed a few seconds after this ends.
  process.chdir(os.tmpdir());
  let left = false;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    left = true;
  }
  if (left || fs.existsSync(dir)) {
    spawn(process.env.ComSpec || system32('cmd.exe'), ['/d', '/s', '/c', `"ping -n 4 127.0.0.1 >nul & rmdir /s /q "${dir}""`], {
      cwd: os.tmpdir(),
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    }).unref();
  }
  for (const extra of [`${dir}.old`, `${dir}.new`]) {
    try {
      remove(extra);
    } catch {
      // not important
    }
  }

  say(`${APP.name} is removed. Pictures and videos you saved with it are untouched.`);
}

/* ---------- go ---------- */

try {
  if (process.platform !== 'win32') throw new Problem('This installer is for Windows.');
  if (has('--uninstall')) await uninstall();
  else await install();
  closeWindowAfter(has('--uninstall') ? 6 : 12, 0);
} catch (err) {
  console.log('');
  say(has('--uninstall') ? `${APP.name} was not removed.` : `${APP.name} was not installed.`);
  if (err instanceof Problem) {
    say(err.message);
    if (err.advice) say(err.advice);
  } else {
    note(String(err.stack || err));
    say(`Something unexpected went wrong (${err.code || err.message}).`);
    say('Run it again. If the same thing happens, restart the laptop and run it once more.');
  }
  say(`Details for whoever is helping you: ${LOG}`);
  closeWindowAfter(600, 1);
}
