// Shared parser: reads Claude Code session files (.jsonl) and returns a cost and step summary.
// Mirrors the logic in index.html: one model call can span several log lines (one per content block),
// so calls are counted once by message id.

export const PRICES = [
  { name: 'Fable 5.2', match: 'fable-5-2', inp: 8, read: 0.20, out: 40 },
  { name: 'Fable 5.1', match: 'fable-5-1', inp: 10, read: 1.00, out: 50 },
  { name: 'Fable 5', match: 'fable-5', inp: 10, read: 1.00, out: 50 },
  { name: 'Mythos 5.2', match: 'mythos-5-2', inp: 8, read: 0.20, out: 40 },
  { name: 'Opus 5.5', match: 'opus-5-5', inp: 4, read: 0.20, out: 20 },
  { name: 'Opus 5', match: 'opus-5', inp: 5, read: 0.50, out: 25 },
  { name: 'Opus 4.x', match: 'opus-4', inp: 5, read: 0.50, out: 25 },
  { name: 'Sonnet 5.5', match: 'sonnet-5-5', inp: 2, read: 0.10, out: 10 },
  { name: 'Sonnet 5', match: 'sonnet-5', inp: 2, read: 0.20, out: 10 },
  { name: 'Sonnet 4.x', match: 'sonnet-4', inp: 3, read: 0.30, out: 15 },
  { name: 'Haiku 5.5', match: 'haiku-5-5', inp: 0.10, read: 0.01, out: 0.50, longInp: 0.50, longOut: 2.50 },
  { name: 'Haiku 4.5', match: 'haiku-4', inp: 1, read: 0.10, out: 5 },
  { name: 'Unknown model', match: '*', inp: 3, read: 0.30, out: 15 },
];

const priceFor = (model) => {
  const m = String(model || '').toLowerCase();
  return PRICES.find((p) => p.match !== '*' && m.includes(p.match)) || PRICES[PRICES.length - 1];
};

export function costOf(c, defaultTTL = '5m') {
  const p = priceFor(c.model);
  const long = p.longInp && c.context > 100000;
  const inp = long ? p.longInp : p.inp;
  const out = long ? p.longOut : p.out;
  const read = long ? p.read * (p.longInp / p.inp) : p.read;
  let { cw5, cw1h } = c;
  if (cw5 == null && cw1h == null) { if (defaultTTL === '1h') { cw1h = c.cacheWrite; cw5 = 0; } else { cw5 = c.cacheWrite; cw1h = 0; } }
  const mult = c.speed === 'fast' ? 2 : 1;
  const parts = {
    read: (c.cacheRead * read / 1e6) * mult,
    write: (((cw5 || 0) * inp * 1.25 + (cw1h || 0) * inp * 2) / 1e6) * mult,
    fresh: (c.freshIn * inp / 1e6) * mult,
    out: (c.output * out / 1e6) * mult,
  };
  return { total: parts.read + parts.write + parts.fresh + parts.out, parts };
}

const textOf = (content) => {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (!b ? '' : typeof b === 'string' ? b : b.type === 'text' ? b.text || '' : b.type === 'tool_result' ? textOf(b.content) : '')).join('\n');
  return '';
};

export const shortTool = (name) => { const m = /^mcp__(.+?)__(.+)$/.exec(name || ''); return m ? m[2] : name; };

export function summarize(files) {
  // files: [{ name, text }]
  const calls = new Map();
  const order = [];
  const results = new Map();
  const prompts = [];
  let compactions = 0;
  let ccCost = null;
  let firstTs = null, lastTs = null;
  for (const f of files) {
    const isAgentFile = /subagents|(^|[\\/])agent-[^\\/]*\.jsonl$/i.test(f.name);
    for (const line of f.text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      const ts = r.timestamp ? Date.parse(r.timestamp) : NaN;
      if (Number.isFinite(ts)) { firstTs = firstTs == null ? ts : Math.min(firstTs, ts); lastTs = lastTs == null ? ts : Math.max(lastTs, ts); }
      if (r.type === 'cost-state' && typeof r.totalCostUSD === 'number') { ccCost = r.totalCostUSD; continue; }
      const agent = r.agentId ? 'helper:' + r.agentId : isAgentFile ? 'helper:' + f.name : r.isSidechain ? 'helper' : 'main';
      if (r.type === 'assistant' && r.message && typeof r.message === 'object') {
        const m = r.message; const id = m.id || r.requestId || r.uuid;
        let c = calls.get(id);
        if (!c) {
          const u = m.usage || {}; const cc = u.cache_creation || null;
          c = { id, agent, ts, model: m.model || '', freshIn: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0,
            cw5: cc && cc.ephemeral_5m_input_tokens != null ? cc.ephemeral_5m_input_tokens : null, cw1h: cc && cc.ephemeral_1h_input_tokens != null ? cc.ephemeral_1h_input_tokens : null,
            output: u.output_tokens || 0, speed: u.speed || 'standard', tools: [], lines: 0 };
          c.context = c.freshIn + c.cacheRead + c.cacheWrite;
          calls.set(id, c); order.push(c);
        }
        c.lines++;
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b && (b.type === 'tool_use' || b.type === 'server_tool_use') && !c.tools.some((t) => t.id === b.id)) c.tools.push({ id: b.id, name: b.name });
        }
        continue;
      }
      if (r.type === 'user' && r.message) {
        const content = r.message.content;
        if (Array.isArray(content) && content.some((b) => b && b.type === 'tool_result')) {
          for (const b of content) if (b && b.type === 'tool_result') results.set(b.tool_use_id, { chars: textOf(b.content).length, isError: !!b.is_error });
          continue;
        }
        if (r.isCompactSummary) { compactions++; continue; }
        if (r.isMeta || agent !== 'main') continue;
        const t = textOf(content).trim(); if (t) prompts.push(t);
        continue;
      }
      if (r.type === 'system' && (r.subtype === 'compact_boundary' || r.compactMetadata)) compactions++;
    }
  }
  const byTool = new Map();
  let total = 0; const parts = { read: 0, write: 0, fresh: 0, out: 0 };
  let rebuildCost = 0, rebuilds = 0, peak = 0, tokensRead = 0, cacheRead = 0, errors = 0, helperCost = 0, helperCalls = 0;
  const helpers = new Set(); const models = new Set();
  const top = [];
  for (const c of order) {
    const { total: t, parts: p } = costOf(c);
    c.cost = t; total += t; for (const k in parts) parts[k] += p[k];
    peak = Math.max(peak, c.context); tokensRead += c.context; cacheRead += c.cacheRead; models.add(c.model);
    if (c.cacheWrite > 10000 && c.cacheWrite > 0.5 * c.context) { rebuilds++; rebuildCost += p.write; }
    if (c.agent !== 'main') { helpers.add(c.agent); helperCost += t; helperCalls++; }
    for (const tl of c.tools) {
      const r = results.get(tl.id); const k = shortTool(tl.name);
      if (!byTool.has(k)) byTool.set(k, { tool: k, calls: 0, errors: 0, resultTokens: 0 });
      const x = byTool.get(k); x.calls++; if (r) { x.resultTokens += r.chars / 4; if (r.isError) { x.errors++; errors++; } }
    }
    top.push(c);
  }
  top.sort((a, b) => b.cost - a.cost);
  return {
    costUSD: total, claudeCodeCostUSD: ccCost, parts, calls: order.length, duplicateLines: order.reduce((s, c) => s + c.lines - 1, 0),
    messages: prompts.length, firstMessage: prompts[0] || '', toolCalls: order.reduce((s, c) => s + c.tools.length, 0), toolErrors: errors,
    helpers: helpers.size, helperCalls, helperCostUSD: helperCost, peakContext: peak, tokensRead, cacheReadShare: tokensRead ? cacheRead / tokensRead : 0,
    cacheRebuilds: rebuilds, cacheRebuildCostUSD: rebuildCost, compactions, models: [...models].filter(Boolean),
    durationMs: firstTs != null && lastTs != null ? lastTs - firstTs : null, startedAt: firstTs ? new Date(firstTs).toISOString() : null,
    tools: [...byTool.values()].sort((a, b) => b.calls - a.calls),
    topCalls: top.slice(0, 5).map((c, i) => ({ rank: i + 1, costUSD: c.cost, context: c.context, agent: c.agent === 'main' ? 'main' : 'helper', tools: c.tools.map((t) => shortTool(t.name)) })),
  };
}
