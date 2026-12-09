'use strict';

const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  readline = require('node:readline');
const {
  read,
  assert,
  gameId
} = require('./match.cjs');
const rates = {
  'gpt-6.2-astra': [8, .4, 40],
  'gpt-6.2-sol': [2, .1, 10]
};
function findLog(session) {
  if (fs.existsSync(session) && fs.statSync(session).isFile()) return path.resolve(session);
  assert(/^[a-f0-9-]{32,36}$/i.test(session), 'Use a chat ID or a session JSONL path.');
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, {
      withFileTypes: true
    })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        const hit = walk(f);
        if (hit) return hit;
      } else if (e.name.endsWith(session + '.jsonl')) return f;
    }
  }
  const file = walk(path.join(home, 'sessions')) || walk(path.join(home, 'archived_sessions'));
  assert(file, 'Session log not found: ' + session);
  return file;
}
async function* jsonLines(file) {
  const size = fs.statSync(file).size;
  if (!size) return;
  const handle = fs.openSync(file, 'r');
  const last = Buffer.alloc(1);
  try { fs.readSync(handle, last, 0, 1, size - 1); }
  finally { fs.closeSync(handle); }
  const terminated = last[0] === 10;
  const lines = readline.createInterface({
    input: fs.createReadStream(file, {
      encoding: 'utf8', end: size - 1
    }),
    crlfDelay: Infinity
  });
  let number = 0, invalid = null;
  for await (const line of lines) {
    if (invalid) throw invalid;
    number++;
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line);
    } catch {
      invalid = Error('Invalid JSON at ' + file + ' line ' + number);
    }
  }
  if (invalid && terminated) throw invalid;
}
function empty() {
  return {
    calls: 0,
    uncachedInput: 0,
    cachedInput: 0,
    output: 0,
    totalTokens: 0,
    estimatedUSD: 0,
    unpricedCalls: 0
  };
}
function add(group, u, rate) {
  for (const n of ['input_tokens', 'cached_input_tokens', 'output_tokens']) assert(Number.isSafeInteger(u[n] ?? 0) && (u[n] ?? 0) >= 0, 'Invalid usage counter ' + n);
  const cached = u.cached_input_tokens || 0,
    input = u.input_tokens - cached,
    out = u.output_tokens;
  assert(input >= 0, 'Cached input exceeds input total.');
  group.calls++;
  group.uncachedInput += input;
  group.cachedInput += cached;
  group.output += out;
  group.totalTokens += input + cached + out;
  if (rate) group.estimatedUSD += (input * rate[0] + cached * rate[1] + out * rate[2]) / 1e6;else group.unpricedCalls++;
}
async function report({
  logs,
  events = [],
  through = Infinity,
  customRates,
  matchOnly = false
}) {
  const totals = empty(),
    perPhase = new Map(),
    excluded = empty(),
    models = new Set(),
    seen = new Set(),
    sources = [];
  for (const ref of [...new Set(logs)]) {
    const f = findLog(ref);
    if (sources.includes(f)) continue;
    sources.push(f);
    let session,
      model = 'unknown',
      tier = 'unspecified',
      previous = null;
    const modern = [],
      legacy = [];
    for await (const e of jsonLines(f)) {
      const v = e.payload || {},
        at = Date.parse(e.timestamp);
      if (e.type === 'session_meta') {
        session = v.session_id || v.id;
        continue;
      }
      if (e.type === 'turn_context') {
        model = v.model || 'unknown';
        tier = v.service_tier || v.serviceTier || 'unspecified';
        continue;
      }
      if (at > through) continue;
      if (e.type === 'token_usage_record' && v.usage) {
        modern.push({
          at,
          u: v.usage,
          id: v.response_id,
          model,
          tier
        });
        continue;
      }
      if (e.type === 'event_msg' && v.type === 'token_count' && v.info?.total_token_usage) {
        const cum = v.info.total_token_usage;
        if (previous && cum.total_tokens === previous.total_tokens) continue;
        const u = v.info.last_token_usage || Object.fromEntries(Object.keys(cum).map(k => [k, cum[k] - (previous && cum.total_tokens >= previous.total_tokens ? previous[k] || 0 : 0)]));
        legacy.push({
          at,
          u,
          model,
          tier
        });
        previous = cum;
      }
    }
    const markers = events.filter(e => e.session === session && (e.type === 'phase' || e.type === 'start' || e.type === 'end')).map(e => ({
      ...e,
      time: Date.parse(e.at)
    })).sort((a, b) => a.time - b.time);
    let i = 0,
      phase = null;
    const records = modern.length ? [...legacy.filter(r => r.at < modern[0].at), ...modern] : legacy;
    for (const row of records) {
      if (row.id && seen.has(row.id)) continue;
      if (row.id) seen.add(row.id);
      while (i < markers.length && markers[i].time <= row.at) {
        const e = markers[i++];
        phase = e.type === 'end' ? null : e.phase || 'setup';
      }
      const key = row.model + '@' + row.tier;
      models.add(key);
      const price = customRates?.[key] || customRates?.[row.model] || (['unspecified', 'default', 'standard', 'auto'].includes(row.tier) ? rates[row.model] : null);
      if (price) assert(Array.isArray(price) && price.length === 3 && price.every(n => Number.isFinite(n) && n >= 0), 'Invalid USD rate for ' + key);
      if (!phase && matchOnly) {
        add(excluded, row.u, price);
        continue;
      }
      const name = phase || 'unattributed';
      if (!perPhase.has(name)) perPhase.set(name, empty());
      add(perPhase.get(name), row.u, price);
      add(totals, row.u, price);
    }
  }
  for (const row of [totals, excluded, ...perPhase.values()]) row.estimatedUSD = Number(row.estimatedUSD.toFixed(8));
  return {
    totals,
    phases: Object.fromEntries(perPhase),
    excluded,
    models: [...models],
    sessions: sources.length,
    pricing: 'USD estimate for uncached input, cached input and output. Bundled rates are 2026-12-06 Standard. Unspecified speed assumes Standard. Unpriced calls are excluded from USD; ChatGPT allowances can cover usage.'
  };
}
async function usage(options, games) {
  let events = [],
    logs = [],
    matchOnly = false;
  if (options.match) {
    const f = path.join(games, gameId(options.match), 'runner', 'events.jsonl');
    assert(fs.existsSync(f), 'No runner timing records for this match. Use --log for whole-chat totals.');
    for await (const e of jsonLines(f)) events.push(e);
    logs = [...new Set(events.map(e => e.session).filter(Boolean))];
    matchOnly = true;
  }
  if (options.log) logs = [options.log];
  assert(logs.length, 'Supply --log CHAT-ID or --match GAME-ID with a recorded chat ID.');
  const through = options.through ? Date.parse(options.through) : Infinity;
  assert(!Number.isNaN(through), 'Invalid --through timestamp.');
  const result = await report({
    logs,
    events,
    through,
    customRates: options.rates ? read(options.rates) : undefined,
    matchOnly
  });
  if (options.match) {
    const dir = path.join(games, gameId(options.match), 'runner');
    const phases = {};
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^(r\d+-(?:reinforcement|m\d+))-(submission|accuracy)\.json$/);
      if (!m) continue;
      const entry = read(path.join(dir, f)),
        row = phases[m[1]] ??= {};
      if (m[2] === 'submission') row.submission = entry.status;else row.forecastAccuracy = entry.pooled || entry.status;
    }
    result.verification = phases;
  }
  return result;
}
module.exports = {
  usage,
  report,
  findLog
};
