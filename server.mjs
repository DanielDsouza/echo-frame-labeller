#!/usr/bin/env node
// Tiny local web server for the Echo frame labeller. No dependencies.
// It only listens on this computer (127.0.0.1) and only serves the files in ./app.
//
//   node server.mjs               start on port 5180 (or the next free port) and open the browser
//   node server.mjs --no-open     start without opening the browser
//   node server.mjs --port 6000   use another port
//   node server.mjs --strict-port fail instead of moving to the next free port
//
// Setting ECHO_LABELLER_NO_OPEN=1 also stops it opening the browser.

import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, 'app');
const MARK = 'echo-labeller';

const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const firstPort = Number(value('--port', process.env.PORT || 5180));
const strictPort = has('--strict-port');
const openBrowser = !has('--no-open') && !process.env.ECHO_LABELLER_NO_OPEN;
const MAX_TRIES = 20;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.avi': 'video/x-msvideo',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

// The browser enforces this: pages served here cannot send anything to another address.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

function handle(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (pathname === '/__whoami') return send(res, 200, MARK);
  // Lets a second copy, the installer and the uninstaller recognise this one.
  if (pathname === '/__instance') {
    return send(res, 200, JSON.stringify({ name: MARK, pid: process.pid, root: HERE }), {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
  }
  if (pathname.endsWith('/')) pathname += 'index.html';

  const file = path.normalize(path.join(ROOT, pathname));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return send(res, 403, 'Forbidden');

  let stat;
  try {
    stat = statSync(file);
  } catch {
    return send(res, 404, 'Not found');
  }
  if (stat.isDirectory()) {
    res.writeHead(302, { Location: pathname + '/' });
    return res.end();
  }

  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    ETag: etag,
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (req.headers['if-none-match'] === etag) {
    delete headers['Content-Length'];
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function regValue(key, name) {
  try {
    const out = execFileSync('reg', ['query', key, ...(name ? ['/v', name] : ['/ve'])], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return (/REG_(?:EXPAND_)?SZ[ \t]+(.+?)[ \t]*$/im.exec(out) || [])[1] || '';
  } catch {
    return '';
  }
}

/**
 * The app is made for Chrome, Edge and their relatives. On Windows the usual browser is used
 * when it is one of those. If it is another browser, this returns the path of Edge (or Chrome)
 * so the page opens there instead; an empty answer means "use the usual browser".
 */
function windowsBrowser() {
  const usual = regValue(
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice',
    'ProgId',
  );
  if (!usual || /^(ChromeHTML|MSEdge|BraveHTML|ChromiumHTM|VivaldiHTM|Opera|Arc)/i.test(usual)) return '';
  for (const exe of ['msedge.exe', 'chrome.exe']) {
    for (const hive of ['HKLM', 'HKCU']) {
      const file = regValue(`${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`).replace(/^"|"$/g, '');
      if (file && existsSync(file)) return file;
    }
  }
  return '';
}

function launchBrowser(url) {
  if (!openBrowser) return;
  try {
    // windowsHide: this may be running with no console window of its own (the installed app).
    const opts = { detached: true, stdio: 'ignore', windowsHide: true };
    if (process.platform === 'win32') {
      const browser = windowsBrowser();
      if (browser) {
        console.log(`  Opening in ${path.basename(browser, '.exe') === 'msedge' ? 'Microsoft Edge' : 'Chrome'}, because this app needs Edge or Chrome.`);
        spawn(browser, [url], { detached: true, stdio: 'ignore' }).unref();
      } else {
        spawn('cmd', ['/c', 'start', '', url], opts).unref();
      }
    } else if (process.platform === 'darwin') spawn('open', [url], opts).unref();
    else spawn('xdg-open', [url], opts).unref();
  } catch {
    // Not fatal: the address is printed below.
  }
}

const sameFolder = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * What is already listening on this port: 'this' (a copy of the app running from this same
 * folder), 'another' (a copy from a different folder, or an older version) or 'other'.
 */
function whoHas(port) {
  const ask = (pathname) =>
    new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: pathname, timeout: 1500 }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(res.statusCode === 200 ? body : ''));
      });
      req.on('error', () => resolve(''));
      req.on('timeout', () => {
        req.destroy();
        resolve('');
      });
    });
  return ask('/__instance').then(async (body) => {
    try {
      const info = JSON.parse(body);
      if (info.name === MARK) return sameFolder(info.root, HERE) ? 'this' : 'another';
    } catch {
      // not a current copy; it may be an older one
    }
    return (await ask('/__whoami')) === MARK ? 'another' : 'other';
  });
}

function listen(port, triesLeft) {
  const server = http.createServer(handle);
  server.on('error', async (err) => {
    if (err.code !== 'EADDRINUSE') {
      console.error(`Could not start: ${err.message}`);
      process.exit(1);
    }
    const holder = await whoHas(port);
    if (holder === 'this') {
      const url = `http://localhost:${port}/`;
      console.log(`Echo frame labeller is already running at ${url}`);
      launchBrowser(url);
      process.exit(0);
    }
    if (strictPort || triesLeft <= 0) {
      const what = holder === 'another' ? 'another copy of this app, in a different folder' : 'another program';
      console.error(`Port ${port} is in use by ${what}. Try: node server.mjs --port ${port + 100}`);
      process.exit(1);
    }
    listen(port + 1, triesLeft - 1);
  });
  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}/`;
    console.log('');
    console.log(`  Echo frame labeller is running at ${url}`);
    console.log('  Clips you open stay on this computer.');
    if (process.stdout.isTTY) console.log('  Keep this window open while you work. Close it (or press Ctrl+C) to stop.');
    else console.log(`  Started in the background at ${new Date().toLocaleString()}; it stops when you sign out of Windows.`);
    console.log('');
    launchBrowser(url);
  });
}

if (!existsSync(path.join(ROOT, 'index.html'))) {
  console.error(`The app folder is missing: ${ROOT}`);
  process.exit(1);
}
if (!existsSync(path.join(ROOT, 'vendor', 'ffmpeg-core', 'ffmpeg-core.wasm'))) {
  console.error('The bundled libraries are missing (app/vendor).');
  console.error('Run "npm install" in this folder once, then start again. start.bat does this for you.');
  process.exit(1);
}

// A copy from this folder may already be running on one of the later ports (it started while
// the first port was taken). Open the browser on that copy instead of starting a second one.
// Skipped when a port was asked for by name: then the caller wants its own copy on that port.
const portGiven = has('--port') || !!process.env.PORT;
/** Is a copy of the app from this folder answering on this port? Quick: one short question. */
const oursOn = (port) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/__instance', timeout: 700 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const info = JSON.parse(body);
          resolve(info.name === MARK && sameFolder(info.root, HERE));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
let already = 0;
if (!portGiven) {
  const ports = Array.from({ length: MAX_TRIES + 1 }, (_, i) => firstPort + i);
  const ours = await Promise.all(ports.map(oursOn));
  already = ports[ours.indexOf(true)] || 0;
}
if (already) {
  const url = `http://localhost:${already}/`;
  console.log(`Echo frame labeller is already running at ${url}`);
  launchBrowser(url);
  process.exit(0);
}
listen(firstPort, MAX_TRIES);
