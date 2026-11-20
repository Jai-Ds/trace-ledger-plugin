#!/usr/bin/env node
// Trace Ledger bootstrap. Claude Code runs this from the plugin's hooks:
//   start    (SessionStart) – returns at once; a background process starts the local viewer
//   archive  (SessionEnd)   – archives the finished session
//   open     (/trace-ledger:open) – starts the viewer if needed and opens it in the browser
//
// The app is copied from this plugin folder to ~/.trace-ledger/app, a fixed place that the
// /trace commands can call. Nothing is downloaded: new versions arrive as normal plugin updates
// (/plugin update), and the copy is refreshed when the plugin's version changes.
// It prints nothing on start, so it adds nothing to the Claude conversation.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PLUGIN = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.TRACE_LEDGER_HOME || path.join(os.homedir(), '.trace-ledger');
const APP = path.join(BASE, 'app');
const LOG = path.join(BASE, 'bootstrap.log');
const PORT = Number(process.env.TRACE_LEDGER_PORT) || 4321;

const log = (m) => { try { fs.mkdirSync(BASE, { recursive: true }); fs.appendFileSync(LOG, new Date().toISOString() + ' ' + m + '\n'); } catch { /* ignore */ } };
const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const version = (dir) => readJSON(path.join(dir, 'manifest.json'), {}).version || '0.0.0';

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let d = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { d += c; }); process.stdin.on('end', () => resolve(d)); process.stdin.on('error', () => resolve(d));
    setTimeout(() => resolve(d), 3000);
  });
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

// Copy the bundled app when nothing is installed yet or the plugin brought a different version.
function ensureApp() {
  const bundled = path.join(PLUGIN, 'app');
  if (fs.existsSync(path.join(APP, 'manifest.json')) && version(bundled) === version(APP)) return;
  const tmp = APP + '.new', old = APP + '.old';
  fs.rmSync(tmp, { recursive: true, force: true });
  copyDir(bundled, tmp);
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(APP)) fs.renameSync(APP, old);
  fs.renameSync(tmp, APP);
  fs.rmSync(old, { recursive: true, force: true });
  log('installed app ' + version(APP));
}

const ping = () => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/ping', timeout: 800 }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve({ ok: true }); } }); });
  req.on('error', () => resolve(null)); req.on('timeout', () => { req.destroy(); resolve(null); });
});
const quit = () => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/quit', method: 'POST', headers: { 'x-trace-ledger': 'quit' }, timeout: 1500 }, (res) => { res.resume(); res.on('end', resolve); });
  req.on('error', resolve); req.on('timeout', () => { req.destroy(); resolve(); }); req.end();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Start the viewer, or restart it if an older version is still running.
async function ensureServer() {
  const running = await ping();
  if (running && running.version === version(APP)) return;
  if (running) { await quit(); for (let i = 0; i < 20 && (await ping()); i++) await sleep(150); }
  spawn(process.execPath, [path.join(APP, 'serve.mjs')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

const mode = process.argv[2] || 'start';
try {
  if (mode === 'start') {
    await readStdin();
    ensureApp();
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'background'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (mode === 'background') {
    await ensureServer();
  } else if (mode === 'archive') {
    const input = await readStdin();
    ensureApp();
    execFileSync(process.execPath, [path.join(APP, 'archive.mjs')], { input, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, timeout: 30000 });
  } else if (mode === 'open') {
    ensureApp();
    await ensureServer();
    execFileSync(process.execPath, [path.join(APP, 'open.mjs')], { stdio: 'inherit', windowsHide: true, timeout: 15000 });
  }
} catch (e) {
  log(mode + ': ' + (e && e.stack || e));
}
process.exit(0);
