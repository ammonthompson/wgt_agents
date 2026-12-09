'use strict';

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
      await page.waitForFunction(() => Boolean(window.wgt?.getBoardState()), {}, {
        timeout: 12000
      });
    }
  };
}
// Read only the published board API and the visible match controls, across WGT's open shadow roots.
async function observe(page, full = false) {
  return page.evaluate(include => {
    const app = document.querySelector('main-app')?.shadowRoot;
    function findHost(name, root = document) {
      const direct = root.querySelector(name);
      if (direct) return direct;
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
        const v = findHost(name, el.shadowRoot);
        if (v) return v;
      }
      return null;
    }
    const left = findHost('game-left', app || document)?.shadowRoot,
      main = findHost('game-main', app || document)?.shadowRoot;
    const board = window.wgt?.getBoardState();
    if (!left || !main || !board) return {
      kind: 'disconnected'
    };
    const q = id => left.getElementById(id);
    const visible = el => Boolean(el && !el.hidden && el.getClientRects().length);
    const user = board.viewerUsername,
      me = board.players.find(p => p.username === user);
    const rows = [...left.querySelectorAll('.player-row')].filter(visible);
    const stats = Object.create(null),
      unread = [],
      missing = [];
    for (const row of rows) {
      const label = row.querySelector('.player-name');
      if (!label) continue;
      const name = label.title || label.textContent;
      const stat = {};
      const keys = {
        A: 'armies',
        T: 'territories',
        S: 'bases',
        P: 'plunder',
        R: 'reinforcements'
      };
      for (const el of row.querySelectorAll('.player-stats span')) {
        const m = el.textContent.trim().match(/^([ATSPR])\s+(-?\d+)$/);
        if (m) stat[keys[m[1]]] = Number(m[2]);
      }
      stats[name] = stat;
      const envelope = row.querySelector('.chat-envelope');
      if (envelope?.classList.contains('unread') || /^New message/i.test(envelope?.ariaLabel || '')) unread.push(name);else if (name !== user && board.players.find(p => p.username === name)?.active && !envelope) missing.push(name);
    }
    const group = main.getElementById('group-chat-button');
    if (group?.classList.contains('unread') || /^New messages/i.test(group?.ariaLabel || '')) unread.push('Group Chat');
    if (!visible(group)) missing.push('Group Chat');
    const order = q('orders-action'),
      rev = q('review-action');
    const orders = visible(order) ? order.textContent.trim() : '',
      review = visible(rev) && !rev.disabled ? rev.textContent.trim() : '';
    const colors = visible(q('color-panel')) ? [...q('color-grid').querySelectorAll('button:not(:disabled)')].map(e => ({
      name: e.ariaLabel,
      color: e.dataset.color,
      selected: e.getAttribute('aria-pressed') === 'true'
    })) : [];
    const positions = visible(q('character-panel')) ? [...q('character-list').querySelectorAll('button:not(:disabled)')].map(e => ({
      id: e.dataset.characterId,
      name: e.innerText.trim()
    })) : [];
    for (const p of board.players) if (p.active && p.username !== user && !stats[p.username]) missing.push(p.username);
    const eliminated = visible(q('eliminated-player-panel')) && [...q('eliminated-player-panel').querySelectorAll('.player-name')].some(n => n.title === user);
    const terminal = eliminated || visible(q('final-score-panel')) || /^(finished|complete|game over)$/i.test(board.phase) || me?.active === false && /eliminated|resigned|defeat/i.test(me.outcome || '');
    const isSetup = visible(q('color-panel')) || visible(q('character-panel'));
    const submitted = !!me?.ordersSubmitted || orders === 'Rescind Orders' || orders === 'Orders Locked' && board.view.mode === 'live';
    const key = 'r' + board.roundNumber + '-' + (board.phase === 'reinforcement' ? 'reinforcement' : 'm' + board.movementPhaseNumber);
    const state = {
      game: board.gameId,
      title: board.title,
      user,
      key,
      view: board.view,
      round: board.roundNumber,
      phase: board.phase,
      movement: board.movementPhaseNumber,
      submitted,
      orders,
      canSubmit: visible(order) && !order.disabled && orders === 'Submit Orders',
      review,
      unread,
      missing,
      deadline: board.phaseDeadlineAtMillis,
      colors,
      positions
    };
    state.kind = terminal ? 'ended' : !me ? 'unknown' : isSetup ? colors.some(c => c.selected) ? 'waiting-setup' : colors.length || positions.length ? 'setup' : 'waiting-setup' : board.view.mode === 'replay' ? 'replay' : board.view.mode !== 'live' ? 'review' : submitted ? 'waiting' : orders === 'Submit Orders' ? 'orders' : 'unknown';
    if (terminal) state.result = q('final-score-list')?.innerText || me?.outcome || board.phase;
    if (include) {
      state.stats = stats;
      state.raw = board;
    }
    return state;
  }, full);
}
const token = s => JSON.stringify([s.game, s.user, s.round, s.phase, s.movement, s.view?.mode, s.view?.roundNumber, s.view?.movementPhaseNumber, s.view?.stage]);
function draft(s) {
  assert(s.raw?.ownOrders, 'No editable public draft');
  return s.phase === 'reinforcement' ? s.raw.ownOrders.reinforcements.map(o => [o.ter, o.num]) : s.raw.ownOrders.moves.map(o => [o.from, o.to, o.num]);
}
const sorted = rows => rows.map(r => JSON.stringify(r)).sort();
function sameOrders(a, b) {
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}
function ready(s, pos, expected) {
  assert(s.kind === 'orders' && s.game === expected.game && token(s) === token(expected), 'Game, seat, phase or action changed.');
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
      assert(current.kind === 'orders' && token(current) === token(expected) && !current.unread.length, 'Phase or inbox changed during order entry. Draft left unsubmitted.');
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
async function submit(page, match, pos, decision, orders, expected, signal) {
  const {
      read,
      save
    } = require('./match.cjs'),
    file = match.file(pos.key + '-submission.json');
  let s = await observe(page, true);
  ready(s, pos, expected);
  assert(!fs.existsSync(file), 'A submission attempt already exists for this phase. Inspect its recorded result before any retry.');
  match.freeze(pos, decision, orders);
  await fillDraft(page, orders, draft(s), s.phase, signal, expected);
  s = await observe(page, true);
  ready(s, pos, expected);
  assert(s.canSubmit && sameOrders(orders, draft(s)), 'Draft differs from intent or Submit Orders is disabled. Nothing submitted.');
  signal?.throwIfAborted();
  const pending = match.file('pending.json');
  save(pending, {
    game: s.game,
    user: s.user,
    key: pos.key,
    round: s.round,
    movement: s.movement
  });
  save(file, {
    status: 'attempted',
    version: decision.version,
    fingerprint: pos.fingerprint,
    at: new Date().toISOString()
  });
  // Recheck and click in one browser task. A locator retry must never submit a later phase.
  const clicked = await button(page, 'Submit Orders').evaluate((el, args) => {
    const b = window.wgt?.getBoardState(),
      left = el.getRootNode();
    if (!b || b.gameId !== args.game || b.viewerUsername !== args.user || b.roundNumber !== args.round || b.phase !== args.phase || b.movementPhaseNumber !== args.movement || b.view?.mode !== 'live' || el.disabled || !el.getClientRects().length || el.textContent.trim() !== 'Submit Orders' || left.querySelector('.chat-envelope.unread')) return false;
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
  if (!clicked) {
    fs.unlinkSync(file);
    fs.unlinkSync(pending);
    throw Error('Phase, inbox or draft changed at submission. No click was issued.');
  }
  for (let i = 0; i < 30; i++) {
    signal?.throwIfAborted();
    const after = await observe(page);
    if (after.game === expected.game && after.user === expected.user && (after.submitted || after.kind === 'ended' || token(after) !== token(expected))) {
      save(file, {
        ...read(file),
        status: 'confirmed',
        after: after.kind
      });
      save(match.file('wait.json'), {
        active: false
      });
      match.event('submitted', pos.key, {
        orders: orders.length
      });
      match.note(pos.key + ' submitted and verified. See runner/' + pos.key + '-intent.json.');
      fs.unlinkSync(pending);
      return after;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw Error('Delivery uncertain. The attempt is recorded. Use status to reconcile; automatic submission is blocked.');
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
  draft,
  movementReveal,
  sameOrders,
  fillDraft
};
