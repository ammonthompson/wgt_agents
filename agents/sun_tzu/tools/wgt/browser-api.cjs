'use strict';

// Playwright transport. Only public window.wgt methods and visible match controls.
// Keep this function self-contained so Playwright can serialize it into the game tab.
function inGameTab({ action, version, orders, controls, full }) {
  const api = window.wgt;
  const modern = api && ['getGameStatus', 'setOrders', 'submitOrders', 'rescindOrders']
    .some(name => name in api);
  const status = modern ? api.getGameStatus?.() : undefined;
  const failure = code => ({ ok: false, code });
  if (action) {
    if (!status || typeof api[action] !== 'function') return failure('unavailable');
    if (!version || status.version !== version) return failure('stale');
    if (!['movement', 'reinforcement'].includes(status.phase) ||
        status.view?.mode !== 'live' || !status.player?.active ||
        status.player.ordersSubmitted !== (action === 'rescindOrders') ||
        !status.availableActions?.includes(action) ||
        (status.phaseDeadlineAtMillis != null && !(status.phaseDeadlineAtMillis > Date.now()))) {
      return failure('unavailable');
    }
    if (action === 'setOrders') return api.setOrders(version, orders);
    if (action === 'rescindOrders') return api.rescindOrders(version);
    if (!controls) return api.submitOrders(version);
  }

  const board = api?.getBoardState?.();
  if (!board || (modern && !status)) return action ? failure('unavailable') : null;
  if (!controls) return { status, board };

  // The API has no inboxes, setup choices, review controls, final scores or
  // public plunder/budget rows. Collect these in the same task as the snapshot.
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
  if (!left || !main) return action ? failure('unavailable') : null;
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
    if (full) for (const el of row.querySelectorAll('.player-stats span')) {
      const m = el.textContent.trim().match(/^([ATSPR])\s+(-?\d+)$/);
      if (m) stat[keys[m[1]]] = Number(m[2]);
    }
    stats[name] = stat;
    const envelope = row.querySelector('.chat-envelope');
    if (envelope?.classList.contains('unread') || /^New message/i.test(envelope?.ariaLabel || '')) unread.push(name);
    else if (name !== user && board.players.find(p => p.username === name)?.active && !envelope) missing.push(name);
  }
  const group = main.getElementById('group-chat-button');
  if (group?.classList.contains('unread') || /^New messages/i.test(group?.ariaLabel || '')) unread.push('Group Chat');
  if (!visible(group)) missing.push('Group Chat');
  const order = q('orders-action'),
    rev = q('review-action');
  const orderLabel = visible(order) ? order.textContent.trim() : '',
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
  const terminal = eliminated || visible(q('final-score-panel')) || /^(finished|complete|game over)$/i.test(board.phase) ||
    (status?.player ?? me)?.active === false && /eliminated|resigned|defeat/i.test((status?.player ?? me).outcome || '');
  const isSetup = visible(q('color-panel')) || visible(q('character-panel'));

  if (action === 'submitOrders') {
    if (terminal || isSetup || unread.length || missing.length || !board.ownOrders ||
        board.view?.mode !== 'live' || board.gameId !== status.gameId || !me?.active || me.ordersSubmitted) {
      return failure('unavailable');
    }
    return api.submitOrders(version);
  }
  return {
    status, board: full ? board : {
      gameId: board.gameId, title: board.title, viewerUsername: user, players: board.players,
      phase: board.phase, roundNumber: board.roundNumber, movementPhaseNumber: board.movementPhaseNumber,
      view: board.view, phaseDeadlineAtMillis: board.phaseDeadlineAtMillis
    },
    ui: {
      unread, missing, colors, positions, review, isSetup, terminal,
      orders: orderLabel, canSubmit: visible(order) && !order.disabled && orderLabel === 'Submit Orders',
      result: terminal ? q('final-score-list')?.innerText || me?.outcome || board.phase : undefined,
      stats: full ? stats : undefined
    }
  };
}

function readTurn(page, { controls = false, full = true } = {}) {
  return page.evaluate(inGameTab, { controls, full });
}

const outcomes = {
  setOrders: ['saved'],
  submitOrders: ['submitted', 'advanced'],
  rescindOrders: ['rescinded', 'advanced']
};

async function write(page, action, version, orders, controls = false) {
  // A closed tab, lost response or malformed receipt is not proof of failure.
  try {
    const result = await page.evaluate(inGameTab, { action, version, orders, controls });
    if (result?.ok === false && ['stale', 'busy', 'unavailable', 'invalid-orders', 'rejected', 'unknown'].includes(result.code)) return result;
    if (result?.ok === true && outcomes[action].includes(result.outcome)) return result;
  } catch {
    // Never repeat a write here.
  }
  return { ok: false, code: 'unknown' };
}

const setOrders = (page, version, orders) => write(page, 'setOrders', version, orders);
const submitOrders = (page, version, { controls = false } = {}) => write(page, 'submitOrders', version, undefined, controls);
const rescindOrders = (page, version) => write(page, 'rescindOrders', version);

function toDraft(phase, rows) {
  if (phase === 'movement') return { moves: rows.map(([from, to, num]) => ({ from, to, num })) };
  if (phase === 'reinforcement') return { reinforcements: rows.map(([ter, num]) => ({ ter, num })) };
  throw Error('Unsupported order phase.');
}

module.exports = { readTurn, setOrders, submitOrders, rescindOrders, toDraft };
