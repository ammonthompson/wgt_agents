'use strict';

const api = require('./browser-api.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const {
  assert,
  normalize,
  gameId,
  orderKey
} = require('./match.cjs');
function playwright() {
  for (const name of ['playwright-core', 'playwright', path.join(os.homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'node', 'node_modules', 'playwright-core')]) {
    try {
      return require(name);
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
    }
  }
  throw Error('Install playwright-core or use the bundled Codex Node runtime.');
}
function chromePath() {
  const options = [process.env.WGT_BROWSER, process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'), process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  return options.find(f => f && fs.existsSync(f));
}
const profile = () => process.env.WGT_PROFILE || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'WGT Runner', 'browser');
const regexEscape = s => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const button = (page, name) => page.getByRole('button', {
  name,
  exact: typeof name === 'string'
});
async function launch() {
  const exe = chromePath();
  assert(exe, 'Set WGT_BROWSER to the Chrome or Edge executable.');
  const context = await playwright().chromium.launchPersistentContext(profile(), {
    executablePath: exe,
    headless: false,
    viewport: null
  });
  context.setDefaultTimeout(7000);
  const page = context.pages()[0] || (await context.newPage());
  try {
    await page.goto('https://wargametheory.com/', {
      waitUntil: 'domcontentloaded'
    });
  } catch (error) {
    await context.close();
    throw error;
  }
  return {
    context,
    page
  };
}
async function lobby(page, title) {
  const cards = page.locator('.game-button[data-game-id]');
  await cards.first().waitFor({
    timeout: 12000
  }).catch(() => {});
  const found = await cards.evaluateAll(nodes => nodes.map(n => ({
    id: n.dataset.gameId,
    title: n.querySelector('.game-title')?.textContent,
    status: n.querySelector('.status-chip')?.textContent
  })));
  const matches = found.filter(c => /^active$/i.test(c.status || '') && (!title || c.id === title || c.title === title));
  assert(matches.length === 1, 'Select one current game. Lobby: ' + JSON.stringify(found) + '. If signed out, use the login command.');
  const chosen = matches[0];
  return {
    ...chosen,
    open: async () => {
      await page.locator('.game-button[data-game-id="' + gameId(chosen.id) + '"]').click();
      await page.waitForFunction(() => Boolean(window.wgt?.getBoardState?.() && (!window.wgt.getGameStatus || window.wgt.getGameStatus())), {}, {
        timeout: 12000
      });
    }
  };
}
// A transiently missing API after a modern snapshot is not a legacy match.
const apiPages = new WeakSet();
async function observe(page, full = false) {
  const snapshot = await api.readTurn(page, { controls: true, full });
  if (!snapshot) return { kind: 'disconnected' };
  const { board: b, status, ui } = snapshot;
  if (status) apiPages.add(page);
  else if (apiPages.has(page)) return { kind: 'disconnected' };
  const me = b.players.find(p => p.username === b.viewerUsername);
  const deadline = status ? status.phaseDeadlineAtMillis : b.phaseDeadlineAtMillis;
  const expired = deadline != null && !(deadline > Date.now());
  const actions = status?.availableActions;
  const submitted = status ? status.player?.ordersSubmitted :
    !!me?.ordersSubmitted || ui.orders === 'Rescind Orders' || ui.orders === 'Orders Locked' && b.view.mode === 'live';
  const movement = b.phase === 'movement' ? b.movementPhaseNumber : 0;
  // Do not treat an incomplete API, a pending snapshot or a blocked action as a legacy site.
  if (status && (status.gameId !== b.gameId || status.roundNumber !== b.roundNumber ||
      status.phase !== b.phase || status.movementPhaseNumber !== movement || status.view?.mode !== b.view.mode ||
      !status.version || !Array.isArray(actions) || !status.player)) return { kind: 'disconnected' };
  if (status && !ui.terminal && b.view.mode === 'live' && !ui.isSetup &&
      ((b.phaseDeadlineAtMillis ?? null) !== (deadline ?? null) || !me ||
        status.player.active !== me.active || submitted !== me.ordersSubmitted)) return { kind: 'disconnected' };

  let kind;
  if (ui.terminal) kind = 'ended';
  else if (!me) kind = 'unknown';
  else if (ui.isSetup) kind = ui.colors.some(c => c.selected) ? 'waiting-setup' :
    ui.colors.length || ui.positions.length ? 'setup' : 'waiting-setup';
  else if (b.view.mode === 'replay') kind = 'replay';
  else if (b.view.mode !== 'live') kind = 'review';
  else if (me.active === false || status && status.player.active !== true) kind = 'unknown';
  else if (submitted) kind = 'waiting';
  else if (expired || !(status ? actions.includes('setOrders') : ui.orders === 'Submit Orders')) kind = 'unavailable';
  else kind = 'orders';
  return {
    kind, game: b.gameId, title: b.title, user: b.viewerUsername,
    key: 'r' + b.roundNumber + '-' + (b.phase === 'reinforcement' ? 'reinforcement' : 'm' + movement),
    view: b.view, round: b.roundNumber, phase: b.phase, movement, submitted, deadline,
    orders: ui.orders, review: ui.review, colors: ui.colors, positions: ui.positions,
    unread: ui.unread, missing: ui.missing, result: ui.result,
    canSubmit: !expired && (status ? actions.includes('submitOrders') : ui.canSubmit),
    canRescind: !expired && (status ? actions.includes('rescindOrders') : ui.orders === 'Rescind Orders'),
    ...(status && { apiVersion: status.version, availableActions: actions, player: status.player }),
    ...(full && { stats: ui.stats, raw: b })
  };
}
const token = s => JSON.stringify([s.game, s.user, s.round, s.phase, s.movement, s.view?.mode, s.view?.roundNumber, s.view?.movementPhaseNumber, s.view?.stage]);
function draft(s, data = s.raw?.ownOrders) {
  assert(data, 'No editable public draft');
  return s.phase === 'reinforcement' ? data.reinforcements.map(o => [o.ter, o.num]) : data.moves.map(o => [o.from, o.to, o.num]);
}
const sorted = rows => rows.map(r => JSON.stringify(r)).sort();
function sameOrders(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}
function ready(s, pos, expected) {
  assert(s.kind === 'orders' && s.game === expected.game && token(s) === token(expected), 'Game, seat, phase or action changed.');
  assert(s.apiVersion === expected.apiVersion, 'stale: the turn or draft changed. Use plan.');
  assert(!s.unread.length && !s.missing.length, 'Inspect inboxes: ' + [...s.unread, ...s.missing].join(', '));
  assert(normalize(s.raw, s.stats).fingerprint === pos.fingerprint, 'Resolved board changed. Prepare again.');
}
async function fillDraft(page, orders, existing, phase, signal, expected) {
  const network = button(page, 'Show territory network');
  if (await network.isVisible()) await network.click();
  const wanted = new Map(orders.map(r => [orderKey(r), r])),
    current = new Map(existing.map(r => [orderKey(r), r]));
  // Reductions precede additions so a resumed draft can free committed armies.
  const changes = [...new Set([...current.keys(), ...wanted.keys()])].map(k => {
    const row = wanted.get(k) || current.get(k);
    return {
      row,
      old: current.get(k)?.at(-1) || 0,
      n: wanted.get(k)?.at(-1) || 0
    };
  }).filter(x => x.n !== x.old).sort((a, b) => a.n - a.old - (b.n - b.old));
  const territory = n => button(page, new RegExp('^' + regexEscape(n) + ','));
  for (const {
    row,
    old,
    n
  } of changes) {
    signal?.throwIfAborted();
    if (expected) {
      const current = await observe(page);
      assert(!current.apiVersion && current.kind === 'orders' && token(current) === token(expected) && !current.unread.length, 'Phase or inbox changed during order entry. Draft left unsubmitted.');
    }
    const [from, to] = row;
    let label;
    if (phase === 'reinforcement') {
      await territory(from).click();
      label = 'Reinforcements for ' + from;
    } else {
      label = 'Units moving from ' + from + ' to ' + to;
      if (old) {
        await button(page, new RegExp('^Move \\d+ units? from ' + regexEscape(from) + ' to ' + regexEscape(to) + '$')).click();
      } else {
        const source = territory(from);
        if ((await source.getAttribute('aria-pressed')) !== 'true') await source.click();
        await territory(to).click();
      }
    }
    const box = page.getByRole('textbox', {
      name: label,
      exact: true
    });
    await box.fill(String(n));
    await box.press('Enter');
  }
}
async function legacySubmit(page, s, orders) {
  // Recheck and click in one browser task. A locator retry must never submit a later phase.
  return button(page, 'Submit Orders').evaluate((el, args) => {
    const b = window.wgt?.getBoardState(),
      left = el.getRootNode();
    if (window.wgt?.getGameStatus || !b || b.gameId !== args.game || b.viewerUsername !== args.user || b.roundNumber !== args.round || b.phase !== args.phase || b.movementPhaseNumber !== args.movement || b.view?.mode !== 'live' || el.disabled || !el.getClientRects().length || el.textContent.trim() !== 'Submit Orders' || left.querySelector('.chat-envelope.unread')) return false;
    const host = left.host,
      scope = host?.getRootNode() || document;
    const main = scope.querySelector('game-main')?.shadowRoot;
    const group = main?.getElementById('group-chat-button');
    if (!group || group.hidden || group.classList.contains('unread') || !b.ownOrders) return false;
    const current = b.phase === 'reinforcement' ? b.ownOrders.reinforcements.map(o => [o.ter, o.num]) : b.ownOrders.moves.map(o => [o.from, o.to, o.num]);
    if (JSON.stringify(current.map(r => JSON.stringify(r)).sort()) !== args.orders) return false;
    el.click();
    return true;
  }, {
    game: s.game,
    user: s.user,
    round: s.round,
    phase: s.phase,
    movement: s.movement,
    orders: JSON.stringify(sorted(orders))
  }, {
    timeout: 1500
  });
}
function advanced(s, before) {
  if (s.game !== before.game || s.user !== before.user) return false;
  const v = s.view;
  return s.kind === 'ended' || s.round > before.round ||
    s.round === before.round && s.movement > before.movement ||
    s.kind === 'review' && v.roundNumber === before.round &&
      (v.mode === 'reinforcement-review' ? before.movement === 0 :
        v.mode === 'movement-review' && v.movementPhaseNumber === before.movement);
}

async function confirmChange(page, before, signal, rescinding = false) {
  // Successful writes can precede the authoritative listener update. Only read
  // during this bounded wait. Usually the first snapshot is sufficient.
  for (const ms of [0, 75, 150, 300, 600, 1200, 1800]) {
    if (ms) await delay(ms, undefined, { signal });
    signal?.throwIfAborted();
    const after = await observe(page, true);
    if (after.kind === 'disconnected') continue;
    assert(after.game === before.game && after.user === before.user, 'Game or player changed during confirmation.');
    if (advanced(after, before)) return after;
    if (token(after) === token(before) && after.kind === (rescinding ? 'orders' : 'waiting')) return after;
  }
  throw Error('Confirmation pending. Check status before any further action. No automatic retry.');
}

async function failedWrite(page, action, result, before, orders) {
  const code = result.code;
  const s = await observe(page, true).catch(() => null);
  const sameSeat = s && s.game === before.game && s.user === before.user;
  const state = sameSeat ? {
    phase: s.key, kind: s.kind, submitted: s.submitted,
    draftMatches: orders && s.raw.ownOrders && token(s) === token(before) ? sameOrders(orders, draft(s)) : undefined
  } : { kind: 'unavailable' };
  const advice = code === 'invalid-orders' ? 'Correct the complete order list locally.' :
    code === 'unknown' ? 'Delivery uncertain. Inspect status and the saved draft before deciding how to proceed.' :
    'Check status and plan again when available.';
  throw Object.assign(Error(action + ' ' + code + '. ' + advice), { code, state });
}

async function submit(page, match, pos, decision, orders, expected, signal) {
  const { read, save } = require('./match.cjs');
  const file = match.file(pos.key + '-submission.json');
  const pending = match.file('pending.json');
  let s = await observe(page, true);
  ready(s, pos, expected);
  assert(!fs.existsSync(file) && !fs.existsSync(pending), 'A submission attempt already exists. Inspect its recorded result before any retry.');
  match.freeze(pos, decision, orders);
  signal?.throwIfAborted();
  let version = s.apiVersion;
  if (version) {
    // A failed/pending save can leave only setOrders available. An identical,
    // already submittable draft (including a hold) needs no further save.
    if (!sameOrders(orders, draft(s)) || !s.canSubmit) {
      const saved = await api.setOrders(page, version, api.toDraft(s.phase, orders));
      if (!saved.ok) return failedWrite(page, 'setOrders', saved, s, orders);
      const key = s.phase === 'movement' ? 'moves' : 'reinforcements';
      assert(saved.version && saved.version !== version && saved.orders &&
        Object.keys(saved.orders).length === 1 && Array.isArray(saved.orders[key]) &&
        sameOrders(orders, draft(s, saved.orders)),
        'Saved draft or version differs from intent. Inspect the draft. Nothing submitted.');
      version = saved.version;
    }
  } else {
    await fillDraft(page, orders, draft(s), s.phase, signal, expected);
    s = await observe(page, true);
    ready(s, pos, expected);
    assert(s.canSubmit && sameOrders(orders, draft(s)), 'Draft differs from intent or Submit Orders is disabled. Nothing submitted.');
  }

  signal?.throwIfAborted();
  save(pending, { game: s.game, user: s.user, key: pos.key, round: s.round, movement: s.movement });
  save(file, {
    status: 'attempted', version: decision.version, fingerprint: pos.fingerprint,
    at: new Date().toISOString()
  });
  if (version) {
    const result = await api.submitOrders(page, version, { controls: true });
    if (!result.ok) {
      if (result.code !== 'unknown') {
        fs.unlinkSync(file);
        fs.unlinkSync(pending);
      }
      return failedWrite(page, 'submitOrders', result, s, orders);
    }
    save(file, { ...read(file), outcome: result.outcome });
  } else if (!await legacySubmit(page, s, orders)) {
    fs.unlinkSync(file);
    fs.unlinkSync(pending);
    throw Error('Phase, inbox or draft changed at submission. No click was issued.');
  }
  const after = await confirmChange(page, s, signal);
  save(file, { ...read(file), status: 'confirmed', after: after.kind });
  save(match.file('wait.json'), { active: false });
  match.event('submitted', pos.key, { orders: orders.length });
  match.note(pos.key + ' submitted and verified. See runner/' + pos.key + '-intent.json.');
  fs.unlinkSync(pending);
  return after;
}

async function rescind(page, s, signal) {
  assert(s.kind === 'waiting' && s.canRescind, 'Orders are locked or already editable.');
  signal?.throwIfAborted();
  if (s.apiVersion) {
    const result = await api.rescindOrders(page, s.apiVersion);
    if (!result.ok) return failedWrite(page, 'rescindOrders', result, s);
  } else {
    await button(page, 'Rescind Orders').click();
  }
  return confirmChange(page, s, signal, true);
}

async function movementReveal(page, opening, plan, intent) {
  const arrows = await page.locator('.movement-arrow.locked[role="button"][aria-label]').evaluateAll(nodes => nodes.map(n => ({
    label: n.ariaLabel || n.getAttribute('aria-label'),
    from: n.dataset.movementFrom,
    to: n.dataset.movementTo
  })));
  const orders = Object.fromEntries(Object.keys(plan.forecast || {}).map(p => [p, []]));
  const owner = new Map(opening.territories.map(t => [t.id, t.owner])),
    seen = new Map(),
    ours = [];
  const unavailable = () => Object.fromEntries(Object.keys(orders).map(k => [k, null]));
  for (const a of arrows) {
    if (/^Winner arrow:/.test(a.label)) continue;
    if (/involving a visible territory/.test(a.label)) return unavailable();
    const m = a.label.match(/Move (\d+) units? from /);
    assert(m && owner.has(a.from) && owner.has(a.to), 'Unrecognized movement reveal.');
    const key = JSON.stringify([a.from, a.to]),
      num = Number(m[1]);
    if (seen.has(key)) {
      assert(seen.get(key) === num, 'Conflicting reveal arrows.');
      continue;
    }
    seen.set(key, num);
    const bucket = orders[owner.get(a.from)];
    if (bucket) bucket.push([a.from, a.to, num]);
    if (String(owner.get(a.from)) === String(opening.seat)) ours.push([a.from, a.to, num]);
  }
  if (intent && !sameOrders(intent.orders, ours)) return unavailable();
  return orders;
}
module.exports = {
  playwright,
  chromePath,
  profile,
  launch,
  lobby,
  observe,
  button,
  ready,
  token,
  submit,
  rescind,
  advanced,
  draft,
  movementReveal,
  sameOrders,
  fillDraft
};
