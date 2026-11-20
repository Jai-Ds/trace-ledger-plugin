#!/usr/bin/env node
// SessionEnd hook: when a Claude Code session ends, copy its files to the archive folder,
// write summary.json, and add one row to runs.csv. Claude Code deletes old session files
// after a while (30 days by default), so the archive keeps your runs for comparison.
//
// Label a run by starting Claude Code with:   TRACE_LABEL=usecase4-dashboard claude
// Never blocks the session: any problem is written to archive-errors.log and the hook exits 0.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { summarize } from './lib/ledger.mjs';

const ARCHIVE = process.env.TRACE_LEDGER_ARCHIVE || path.join(os.homedir(), 'trace-ledger-runs');

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
    setTimeout(() => resolve(data), 3000);
  });
}

const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

try {
  const input = JSON.parse((await readStdin()) || '{}');
  const transcript = input.transcript_path || process.argv[2];
  if (!transcript || !fs.existsSync(transcript)) process.exit(0);
  const sessionId = input.session_id || path.basename(transcript, '.jsonl');
  const label = process.env.TRACE_LABEL || '';
  const cwdName = path.basename(input.cwd || process.cwd());
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const dest = path.join(ARCHIVE, `${stamp}_${safe(label || cwdName)}_${safe(sessionId).slice(0, 8)}`);
  fs.mkdirSync(dest, { recursive: true });

  const files = [{ name: path.basename(transcript), text: fs.readFileSync(transcript, 'utf8') }];
  fs.copyFileSync(transcript, path.join(dest, path.basename(transcript)));
  const sub = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  if (fs.existsSync(sub)) {
    for (const f of fs.readdirSync(sub)) {
      if (!f.endsWith('.jsonl')) continue;
      const name = f.startsWith('agent-') ? f : 'agent-' + f;
      fs.copyFileSync(path.join(sub, f), path.join(dest, name));
      files.push({ name: 'subagents/' + f, text: fs.readFileSync(path.join(sub, f), 'utf8') });
    }
  }

  const s = summarize(files);
  const summary = { label, sessionId, project: cwdName, endedBecause: input.reason || '', archivedAt: new Date().toISOString(), ...s };
  fs.writeFileSync(path.join(dest, 'summary.json'), JSON.stringify(summary, null, 2));

  const csv = path.join(ARCHIVE, 'runs.csv');
  const head = ['archived_at', 'label', 'project', 'session_id', 'cost_usd', 'claude_code_cost_usd', 'calls', 'messages', 'tool_calls', 'tool_errors', 'helpers', 'helper_cost_usd', 'peak_context', 'cache_read_share', 'cache_rebuilds', 'cache_rebuild_cost_usd', 'compactions', 'duration_min', 'models', 'first_message', 'folder'];
  const row = [summary.archivedAt, label, cwdName, sessionId, s.costUSD.toFixed(4), s.claudeCodeCostUSD != null ? s.claudeCodeCostUSD.toFixed(4) : '', s.calls, s.messages, s.toolCalls, s.toolErrors, s.helpers, s.helperCostUSD.toFixed(4), s.peakContext, s.cacheReadShare.toFixed(3), s.cacheRebuilds, s.cacheRebuildCostUSD.toFixed(4), s.compactions, s.durationMs != null ? (s.durationMs / 60000).toFixed(1) : '', s.models.join(' '), s.firstMessage.slice(0, 120), dest];
  if (!fs.existsSync(csv)) fs.writeFileSync(csv, head.join(',') + '\n');
  fs.appendFileSync(csv, row.map(csvCell).join(',') + '\n');
} catch (e) {
  try { fs.mkdirSync(ARCHIVE, { recursive: true }); fs.appendFileSync(path.join(ARCHIVE, 'archive-errors.log'), new Date().toISOString() + ' ' + (e && e.stack || e) + '\n'); } catch { /* ignore */ }
}
process.exit(0);
