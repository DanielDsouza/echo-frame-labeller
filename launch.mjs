#!/usr/bin/env node
// Opens the installed Echo frame labeller: starts its local server with no console window
// (unless it is already running) and lets it open the browser. The desktop and Start menu
// shortcuts made by the installer run this file.

import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, openSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIRST_PORT = 5180;
const PORTS = 21; // the server tries the first port and the 20 after it
const WAIT_MS = 15000;

process.title = 'Echo frame labeller';

function logFile() {
  try {
    const dir = path.join(HERE, 'logs');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'server.log');
    if (existsSync(file) && statSync(file).size > 512 * 1024) renameSync(file, file + '.old');
    return openSync(file, 'a');
  } catch {
    return 'ignore';
  }
}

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

/** The port this folder's copy of the app is answering on, or 0. */
async function ourPort() {
  const ports = Array.from({ length: PORTS }, (_, i) => FIRST_PORT + i);
  const answers = await Promise.all(ports.map(ask));
  const here = path.resolve(HERE).toLowerCase();
  const i = answers.findIndex((a) => a && a.name === 'echo-labeller' && path.resolve(String(a.root)).toLowerCase() === here);
  return i < 0 ? 0 : ports[i];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = logFile();
try {
  // If a copy is already running, the new one opens the browser on it and exits by itself.
  spawn(process.execPath, [path.join(HERE, 'server.mjs')], {
    cwd: HERE,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
  }).unref();
} catch {
  // reported below, when nothing answers
}

const until = Date.now() + WAIT_MS;
let port = 0;
while (!port && Date.now() < until) {
  await sleep(300);
  port = await ourPort();
}

if (!port) {
  // Nothing came up: say so in a page the person can read, since there is no window to print in.
  const page = path.join(HERE, 'setup', 'problem.html');
  if (process.platform === 'win32' && existsSync(page) && !process.env.ECHO_LABELLER_NO_OPEN) {
    spawn('cmd', ['/c', 'start', '', page], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
  console.error('Echo frame labeller did not start. See logs/server.log in its folder.');
  process.exitCode = 1;
}
