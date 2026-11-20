#!/usr/bin/env node
// Print a plain-text cost and step report for a Claude Code session.
//
//   node summarize.mjs --latest          the most recently active session on this computer
//   node summarize.mjs <file.jsonl>      a specific session file
//   node summarize.mjs --runs            the archived runs table (runs.csv), newest first
//   add --json for machine-readable output

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { summarize } from './lib/ledger.mjs';
import { usdToInr } from './lib/fx.mjs';

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const ARCHIVE = process.env.TRACE_LEDGER_ARCHIVE || path.join(os.homedir(), 'trace-ledger-runs');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const fx = args.includes('--inr') ? await usdToInr() : null;
const inr = (n) => (n >= 100 ? '₹' + Math.round(n).toLocaleString('en-IN') : '₹' + n.toFixed(2));
const usd = (n) => (n == null ? '—' : (n >= 1 ? '$' + n.toFixed(2) : '$' + n.toFixed(3)) + (fx ? ` (${inr(n * fx.rate)})` : ''));
const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n)));
const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—');

function latestSession() {
  let best = null;
  const root = path.join(CLAUDE_DIR, 'projects');
  for (const proj of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const dir = path.join(root, proj);
    let files = []; try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const p = path.join(dir, f); const m = fs.statSync(p).mtimeMs;
      if (!best || m > best.m) best = { p, m };
    }
  }
  return best && best.p;
}

if (args.includes('--runs')) {
  const csv = path.join(ARCHIVE, 'runs.csv');
  if (!fs.existsSync(csv)) { console.log(`No archived runs yet (${csv}).`); process.exit(0); }
  const lines = fs.readFileSync(csv, 'utf8').trim().split('\n');
  console.log(lines[0]); console.log(lines.slice(1).reverse().join('\n'));
  process.exit(0);
}

const file = args.find((a) => a.endsWith('.jsonl')) || (args.includes('--latest') ? latestSession() : null);
if (!file || !fs.existsSync(file)) { console.error('Give a .jsonl file, or --latest, or --runs.'); process.exit(1); }

const files = [{ name: path.basename(file), text: fs.readFileSync(file, 'utf8') }];
const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
if (fs.existsSync(sub)) for (const f of fs.readdirSync(sub)) if (f.endsWith('.jsonl')) files.push({ name: 'subagents/' + f, text: fs.readFileSync(path.join(sub, f), 'utf8') });
const s = summarize(files);

if (asJson) { console.log(JSON.stringify({ file, ...s, usdToInr: fx }, null, 2)); process.exit(0); }
if (args.includes('--inr')) console.log(fx ? `Exchange rate: ₹${fx.rate.toFixed(2)} per $1 (${fx.source}, ${fx.asOf}${fx.stale ? ', last saved rate: services unreachable' : ''})` : 'Exchange rate: no rate service reachable, showing USD only');

const lines = [
  `Session: ${file}`,
  `First message: ${s.firstMessage.slice(0, 120) || '—'}`,
  ``,
  `Estimated cost      ${usd(s.costUSD)}${s.claudeCodeCostUSD != null ? `   (Claude Code's last recorded figure: ${usd(s.claudeCodeCostUSD)})` : ''}`,
  `  re-reading        ${usd(s.parts.read)}  ${pct(s.parts.read, s.costUSD)}`,
  `  cache writes      ${usd(s.parts.write)}  ${pct(s.parts.write, s.costUSD)}`,
  `  fresh input       ${usd(s.parts.fresh)}  ${pct(s.parts.fresh, s.costUSD)}`,
  `  output            ${usd(s.parts.out)}  ${pct(s.parts.out, s.costUSD)}`,
  `Model calls         ${s.calls} for ${s.messages} messages (${s.messages ? (s.calls / s.messages).toFixed(1) : '—'} loops each); ${s.duplicateLines} duplicate log lines ignored`,
  `Tool calls          ${s.toolCalls} (${s.toolErrors} errors)`,
  `Helpers             ${s.helpers} helpers, ${s.helperCalls} calls, ${usd(s.helperCostUSD)}`,
  `Peak context        ${k(s.peakContext)} tokens; ${Math.round(s.cacheReadShare * 100)}% of all input read from cache`,
  `Cache rebuilds      ${s.cacheRebuilds}, costing ${usd(s.cacheRebuildCostUSD)} (${pct(s.cacheRebuildCostUSD, s.costUSD)})`,
  `Compactions         ${s.compactions}`,
  `Duration            ${s.durationMs != null ? (s.durationMs / 60000).toFixed(1) + ' min' : '—'}; models: ${s.models.join(', ')}`,
  ``,
  `Most used tools:`,
  ...s.tools.slice(0, 8).map((t) => `  ${t.tool.padEnd(32)} ${String(t.calls).padStart(4)} calls  ${k(t.resultTokens).padStart(7)} result tokens${t.errors ? `  ${t.errors} errors` : ''}`),
  ``,
  `Most expensive calls:`,
  ...s.topCalls.map((c) => `  ${c.rank}. ${usd(c.costUSD)}  read ${k(c.context)}  ${c.agent}${c.tools.length ? '  ' + c.tools.join(', ') : ''}`),
];
console.log(lines.join('\n'));
