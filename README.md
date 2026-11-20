# Trace Ledger

A cost debugger for Claude Code. It shows how each session ran, step by step: every model call, helper agent and tool call, how much context each step read, where the cache was rebuilt, and what it cost (estimated, in USD or INR). It answers "why did this session cost what it did?"

Everything runs on your computer. It reads Claude Code's own session files and never sends them anywhere.

## Install

Inside Claude Code:

```
/plugin marketplace add Jai-Ds/trace-ledger-plugin
/plugin install trace-ledger@trace-ledger
```

Start a new Claude Code session, then run `/trace-ledger:open` to open the viewer.

## What you get

- **Viewer** at http://localhost:4321. Pick any session on this computer and follow it live:
  - run flow: lanes for you, the main agent and each helper agent
  - cost per model call, split into fresh input, cache writes, cache reads and output
  - what fills the conversation: how the context grows, and what it is made of
  - cost by message (treemap and step strip), tool heatmap, timeline, and a detail drawer for every step
  - USD or INR, light or dark theme
- **`/trace`**: a short cost report for the current session, with its biggest cost drivers and one tip for the next session.
- **`/trace-ledger:open`**: opens the viewer in your browser.
- **Archive**: when a session ends it is copied to `~/trace-ledger-runs/<date>_<label>_<id>/` with a `summary.json`, and a row is added to `runs.csv`, so you can compare runs after Claude Code clears old sessions.
- **Label a run**: start Claude Code with `TRACE_LABEL=my-test claude` (PowerShell: `$env:TRACE_LABEL="my-test"; claude`).

## How cost is estimated

Claude Code writes one log line per content block, so one model call can appear on several lines with the same usage. Trace Ledger counts each call once, by message id.

Cost per call = fresh input + cache writes (5-minute writes at 1.25× the input price, 1-hour writes at 2×) + cache reads + output, at list prices. A **cache rebuild** is a call whose cache write is over 10,000 tokens and more than half of its context: usually the result of a pause longer than the cache lifetime, or a change early in the conversation.

These are estimates. Prices are listed at the bottom of the viewer, where you can edit them. Claude Code's own recorded total is shown alongside when available.

## What it runs, reads and reaches

Disclosed in full, because the plugin uses hooks:

| When | What runs | What it does |
|---|---|---|
| Session start (hook) | `node bootstrap.mjs start` | Copies the bundled app to `~/.trace-ledger/app` if the plugin version changed, and starts the local viewer in the background. Prints nothing. |
| Session end (hook) | `node bootstrap.mjs archive` | Copies the finished session's files to `~/trace-ledger-runs/` and writes `summary.json` and `runs.csv`. |
| `/trace` | `node ~/.trace-ledger/app/summarize.mjs --latest --inr` | Prints the cost report. |
| `/trace-ledger:open` | `node ~/.trace-ledger/app/open.mjs` | Starts the viewer if needed and opens your default browser. |

- **Reads:** Claude Code session files in `~/.claude/projects/`. Read only, never changed.
- **Writes:** `~/.trace-ledger/` (app copy and a small log) and `~/trace-ledger-runs/` (archived runs).
- **Listens:** the viewer listens on 127.0.0.1:4321 only, so it is not reachable from other computers.
- **Network:** only the USD→INR exchange rate, from `api.frankfurter.app` / `api.frankfurter.dev` (European Central Bank reference rates), falling back to `open.er-api.com`. Only the currency pair is requested, and the result is cached for 3 hours. No session data, no analytics, no automatic downloads.
- **Updates:** through Claude Code's normal plugin updates (`/plugin update`, or turn on auto-update for this marketplace in `/plugin` → Marketplaces).

## Requirements

Claude Code with plugin support, and Node.js 18 or newer on your PATH.

## Files

| Path | Purpose |
|---|---|
| `.claude-plugin/` | Plugin manifest and its marketplace entry |
| `hooks/hooks.json` | SessionStart and SessionEnd hooks |
| `bootstrap.mjs` | Run by the hooks: copies the app, starts the viewer, archives sessions |
| `app/index.html` | The viewer (one file, no libraries) |
| `app/serve.mjs` | Local server for the viewer (127.0.0.1 only) |
| `app/archive.mjs`, `app/summarize.mjs`, `app/open.mjs` | Archive, report and open helpers |
| `app/lib/` | Shared session parser, price table and exchange rate |
| `commands/` | `/trace` and `/trace-ledger:open` |
| `scripts/build-manifest.mjs` | Maintainers: set the release version |

## License

MIT
