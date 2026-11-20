// USD -> INR exchange rate for Trace Ledger, fetched from free public rate services and cached
// for 3 hours. Only the currency pair is sent; nothing about your sessions leaves the computer.
// Sources (tried in order): Frankfurter (European Central Bank reference rates, updated each
// working day) and ExchangeRate-API's open endpoint (updated daily).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CACHE = path.join(process.env.TRACE_LEDGER_ARCHIVE || path.join(os.homedir(), 'trace-ledger-runs'), '.fx-usd-inr.json');
const TTL_MS = 3 * 60 * 60 * 1000;

const SOURCES = [
  { name: 'Frankfurter (ECB reference rate)', url: 'https://api.frankfurter.app/latest?from=USD&to=INR', pick: (j) => ({ rate: j?.rates?.INR, asOf: j?.date }) },
  { name: 'Frankfurter (ECB reference rate)', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR', pick: (j) => ({ rate: j?.rates?.INR, asOf: j?.date }) },
  { name: 'ExchangeRate-API', url: 'https://open.er-api.com/v6/latest/USD', pick: (j) => ({ rate: j?.rates?.INR, asOf: j?.time_last_update_utc ? new Date(j.time_last_update_utc).toISOString().slice(0, 10) : null }) },
];

function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return null; }
}

export async function usdToInr({ force = false, sources = SOURCES } = {}) {
  const cached = readCache();
  if (!force && cached && Date.now() - cached.fetchedAt < TTL_MS) return { ...cached, cached: true };
  for (const s of sources) {
    try {
      const res = await fetch(s.url, { signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
      if (!res.ok) continue;
      const { rate, asOf } = s.pick(await res.json());
      if (typeof rate === 'number' && rate > 1 && rate < 1000) {
        const out = { rate, asOf: asOf || new Date().toISOString().slice(0, 10), source: s.name, fetchedAt: Date.now() };
        try { fs.mkdirSync(path.dirname(CACHE), { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify(out)); } catch { /* cache is optional */ }
        return { ...out, cached: false };
      }
    } catch { /* try the next source */ }
  }
  if (cached) return { ...cached, cached: true, stale: true };
  return null;
}
