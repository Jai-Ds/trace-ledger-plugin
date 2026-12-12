#!/usr/bin/env node
// Trace Ledger local helper.
// Serves the viewer at http://localhost:4321 and lets it list and read Claude Code session files
// straight from ~/.claude/projects (and the archive folder), with live refresh. Listens on this
// computer only (127.0.0.1); nothing is sent anywhere.
//
//   node serve.mjs            start in the foreground
//   node serve.mjs --ensure   start in the background if it is not already running (for a SessionStart hook)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { usdToInr } from './lib/fx.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TRACE_LEDGER_PORT) || 4321;
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(HERE, 'manifest.json'), 'utf8')).version; } catch { return 'dev'; } })();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const ARCHIVE = process.env.TRACE_LEDGER_ARCHIVE || path.join(os.homedir(), 'trace-ledger-runs');
const ROOTS = [path.join(CLAUDE_DIR, 'projects'), ARCHIVE].map((p) => path.resolve(p));

function ping() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/ping', timeout: 800 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

if (process.argv.includes('--ensure')) {
  // Read and ignore hook input, then make sure a server is running. Never block the session.
  if (!process.stdin.isTTY) process.stdin.resume().on('data', () => {}).on('error', () => {});
  const up = await ping();
  if (!up) {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  }
  process.exit(0);
}

const insideRoots = (p) => { const abs = path.resolve(p); return ROOTS.some((r) => abs === r || abs.startsWith(r + path.sep)); };

const promptCache = new Map();
function firstPrompt(file, mtime) {
  const key = file + ':' + mtime;
  if (promptCache.has(key)) return promptCache.get(key);
  let found = '';
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, 512 * 1024));
    fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    for (const line of buf.toString('utf8').split('\n')) {
      if (!line.includes('"type":"user"')) continue;
      try {
        const r = JSON.parse(line);
        if (r.isMeta || r.isSidechain) continue;
        const c = r.message && r.message.content;
        const t = typeof c === 'string' ? c : Array.isArray(c) && !c.some((b) => b && b.type === 'tool_result') ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join(' ') : '';
        if (t && t.trim() && !t.startsWith('<')) { found = t.trim().replace(/\s+/g, ' ').slice(0, 160); break; }
      } catch { /* partial line */ }
    }
  } catch { /* unreadable */ }
  promptCache.set(key, found);
  return found;
}

// A typed message from the person (not a tool result, command wrapper or helper turn).
function promptText(r) {
  if (r.type !== 'user' || r.isMeta || r.isSidechain || r.isCompactSummary) return '';
  const c = r.message && r.message.content;
  const t = typeof c === 'string' ? c : Array.isArray(c) && !c.some((b) => b && b.type === 'tool_result') ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join(' ') : '';
  return t && t.trim() && !t.trim().startsWith('<') ? t.trim().replace(/\s+/g, ' ').slice(0, 160) : '';
}

// Read the end of a session file: the latest message, when the session was last active (from the
// log's own timestamps, because file times change when an app merely opens old sessions) and its folder.
const tailCache = new Map();
function tailInfo(file, size, mtime) {
  const key = file + ':' + size + ':' + mtime;
  if (tailCache.has(key)) return tailCache.get(key);
  const info = { lastPrompt: '', lastActive: null, cwd: '' };
  try {
    const len = Math.min(size, 2 * 1024 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len); fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // first line is cut off
    for (let i = lines.length - 1; i >= 0 && !(info.lastPrompt && info.lastActive && info.cwd); i--) {
      if (!lines[i].trim()) continue;
      let r; try { r = JSON.parse(lines[i]); } catch { continue; }
      if (!info.lastActive && r.timestamp && (r.type === 'user' || r.type === 'assistant')) { const ts = Date.parse(r.timestamp); if (Number.isFinite(ts)) info.lastActive = ts; }
      if (!info.cwd && typeof r.cwd === 'string') info.cwd = r.cwd;
      if (!info.lastPrompt) info.lastPrompt = promptText(r);
    }
  } catch { /* unreadable */ }
  if (tailCache.size > 2000) tailCache.clear();
  tailCache.set(key, info);
  return info;
}

const folderName = (cwd) => String(cwd || '').split(/[\\/]/).filter(Boolean).pop() || '';

function listSessions() {
  const out = [];
  const archiveRoot = path.resolve(ARCHIVE);
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 2 && e.name !== 'subagents' && e.name !== 'tool-results') walk(p, depth + 1); continue; }
      if (!e.name.endsWith('.jsonl')) continue;
      const archived = p.startsWith(archiveRoot);
      if (archived && e.name.startsWith('agent-')) continue; // helper files of an archived run load with it
      let st; try { st = fs.statSync(p); } catch { continue; }
      let label = '';
      if (archived) { try { label = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')).label || ''; } catch { /* no summary */ } }
      const t = tailInfo(p, st.size, st.mtimeMs);
      const project = folderName(t.cwd) || path.basename(dir).replace(/^-+/, '').split('-').filter(Boolean).slice(-2).join('/') || path.basename(dir);
      const first = firstPrompt(p, st.mtimeMs);
      out.push({ file: p, id: path.basename(p, '.jsonl'), project, label, size: st.size, mtime: st.mtimeMs,
        lastActive: t.lastActive || st.mtimeMs, firstPrompt: first, lastPrompt: t.lastPrompt || first, archived });
    }
  };
  for (const r of ROOTS) walk(r, 0);
  // Show each session once: the live file if Claude Code still has it, otherwise its newest archived copy.
  const best = new Map();
  for (const s of out) {
    const cur = best.get(s.id);
    if (!cur || (cur.archived && !s.archived) || (cur.archived === s.archived && s.size > cur.size)) best.set(s.id, s);
  }
  return [...best.values()].sort((a, b) => b.lastActive - a.lastActive).slice(0, 300);
}

function readSession(file) {
  const files = [{ name: path.basename(file), text: fs.readFileSync(file, 'utf8') }];
  const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  try { for (const f of fs.readdirSync(sub)) if (f.endsWith('.jsonl')) files.push({ name: 'subagents/' + f, text: fs.readFileSync(path.join(sub, f), 'utf8') }); } catch { /* no helpers */ }
  // archived runs keep helper files next to the main file
  try { const dir = path.dirname(file); if (dir.startsWith(path.resolve(ARCHIVE))) for (const f of fs.readdirSync(dir)) if (f.startsWith('agent-') && f.endsWith('.jsonl')) files.push({ name: 'subagents/' + f, text: fs.readFileSync(path.join(dir, f), 'utf8') }); } catch { /* none */ }
  return { mtime: fs.statSync(file).mtimeMs, files };
}

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/fx') {
      const fx = await usdToInr({ force: url.searchParams.get('force') === '1' });
      return fx ? send(res, 200, fx) : send(res, 503, { error: 'No exchange-rate service could be reached' });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = fs.readFileSync(path.join(HERE, 'index.html'), 'utf8');
      return send(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="icon" type="image/png" href="/favicon.png"><style>[hidden]{display:none!important}body{margin:0}</style></head><body>${html}</body></html>`, 'text/html; charset=utf-8');
    }
    if (url.pathname === '/favicon.png' || url.pathname === '/favicon.ico') {
      try { return send(res, 200, fs.readFileSync(path.join(HERE, 'assets', 'favicon.png')), 'image/png'); } catch { return send(res, 404, { error: 'not found' }); }
    }
    if (url.pathname === '/api/ping') return send(res, 200, { ok: true, version: VERSION });
    if (url.pathname === '/api/quit' && req.method === 'POST' && req.headers['x-trace-ledger'] === 'quit') {
      // used by the updater to replace an older running copy; a custom header means web pages cannot trigger it
      send(res, 200, { ok: true }); setTimeout(() => process.exit(0), 100); return;
    }
    if (url.pathname === '/api/sessions') return send(res, 200, listSessions());
    if (url.pathname === '/api/session') {
      const file = url.searchParams.get('file') || '';
      if (!file.endsWith('.jsonl') || !insideRoots(file) || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
      return send(res, 200, readSession(path.resolve(file)));
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, 500, { error: String(e && e.message || e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Trace Ledger is running at http://localhost:${PORT}`);
  console.log(`Reading sessions from: ${ROOTS.join('  and  ')}`);
});
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy: Trace Ledger may already be running at http://localhost:${PORT}` : e.message); process.exit(1); });
