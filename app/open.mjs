#!/usr/bin/env node
// What /trace-ledger:open runs: start the Trace Ledger viewer if it is not running, then open it
// in your default browser.

import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TRACE_LEDGER_PORT) || 4321;
const URL_ = `http://localhost:${PORT}`;

const ping = () => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/ping', timeout: 800 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!(await ping())) {
  spawn(process.execPath, [path.join(HERE, 'serve.mjs')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  for (let i = 0; i < 40 && !(await ping()); i++) await sleep(200);
}

const opener = process.platform === 'win32' ? ['explorer.exe', [URL_]] : process.platform === 'darwin' ? ['open', [URL_]] : ['xdg-open', [URL_]];
try {
  const child = spawn(opener[0], opener[1], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.log(`Open ${URL_} in your browser.`));
  child.unref();
} catch {
  console.log(`Open ${URL_} in your browser.`);
}
setTimeout(() => process.exit(0), 300);
