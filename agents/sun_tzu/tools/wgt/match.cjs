'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  execFileSync
} = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const skills = process.env.WGT_PLANNER_DIR || path.join(root, 'skills', 'wgt-sun-tzu', 'scripts');
const {
  loadMatch,
  distances
} = require(path.join(skills, 'board.cjs'));
const planner = require(path.join(skills, 'planner.cjs'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plannerRevision = digest(['planner.cjs','supply-review.cjs'].map(name =>
  fs.readFileSync(path.join(skills,name),'utf8')));
function assert(ok, message) {
  if (!ok) throw Error(message);
}
function integer(n, field, min = 0) {
  assert(Number.isSafeInteger(n) && n >= min, 'Missing or invalid ' + field);
  return n;
}
function save(file, value) {
  fs.mkdirSync(path.dirname(file), {
    recursive: true
  });
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', {
      flag: 'wx'
    });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, {
      force: true
    });
  }
}
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
function gameId(id) {
  assert(typeof id === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(id), 'Invalid game ID');
  return id;
}
function phaseKey(b) {
  return 'r' + b.round + '-' + (b.phase === 'reinforcement' ? 'reinforcement' : 'm' + b.movement);
}
function phaseIndex(b) {
  return b.round * (b.rules.movementsPerRound + 1) + b.movement;
}
function normalize(raw, stats) {
  const id = gameId(raw.gameId);
  assert(raw.view?.mode === 'live', 'Return to the live board before planning.');
  assert(['reinforcement', 'movement'].includes(raw.phase), 'Board is outside an order phase.');
  assert(raw.mapName && raw.settings && Array.isArray(raw.players) && raw.players.length >= 2, 'Missing match settings or roster.');
  const round = integer(raw.roundNumber, 'round', 1),
    movement = raw.phase === 'reinforcement' ? 0 : integer(raw.movementPhaseNumber, 'movement', 1);
  const rules = {
    rounds: integer(raw.settings.roundLimit, 'round limit', 1),
    movementsPerRound: integer(raw.settings.movementPhasesPerRound, 'movement count', 1),
    lossRate: raw.settings.winnerLossMultiplier
  };
  assert(round <= rules.rounds && movement <= rules.movementsPerRound && Number.isFinite(rules.lossRate) && rules.lossRate >= 0 && rules.lossRate <= 1, 'Invalid phase or loss rate.');
  // Schema 1 exports usernames in roster order, without private IDs or seat numbers.
  const numbered = raw.players.some(p => p.seat != null);
  const roster = raw.players.map((p, i) => ({
    name: p.username,
    seat: numbered ? integer(p.seat, 'seat', 1) : i + 1,
    uid: p.uid,
    active: p.active !== false && !['eliminated', 'resigned', 'defeated'].includes(p.outcome)
  })).sort((a, b) => a.seat - b.seat);
  assert(roster.every(p => p.name) && new Set(roster.map(p => p.seat)).size === roster.length && new Set(roster.map(p => p.name)).size === roster.length, 'Ambiguous player roster.');
  const me = roster.find(p => raw.viewerUsername ? p.name === raw.viewerUsername : raw.viewerUid && p.uid === raw.viewerUid);
  assert(me?.active, 'No active viewer seat.');
  const cells = [...raw.territories].sort(byId);
  const adj = new Map(cells.map(t => [t.id, new Set(t.adjacentIds)])),
    connections = [];
  assert(cells.length && cells.length === adj.size, 'Empty board or duplicate territory.');
  const hidden = t => t.unitsHidden === true || t.totalUnits === null;
  const partial = cells.some(hidden);
  const territories = cells.map(t => {
    assert(t.id && Array.isArray(t.adjacentIds) && typeof t.hasSupplyBase === 'boolean', 'Incomplete territory ' + t.id);
    for (const n of adj.get(t.id)) {
      assert(n !== t.id && adj.get(n)?.has(t.id), 'Unverified map edge ' + t.id + ' / ' + n);
      if (t.id < n) connections.push([t.id, n]);
    }
    const hasName = Object.hasOwn(t, 'ownerUsername'),
      hasUid = Object.hasOwn(t, 'ownerUid');
    assert(hasName || hasUid, 'Missing owner for ' + t.id);
    const owner = hasName ? t.ownerUsername : t.ownerUid;
    const player = owner == null || owner === '' ? null : roster.find(p => hasName ? p.name === owner : p.uid === owner);
    assert(player !== undefined, 'Unknown owner at ' + t.id);
    assert(!(hidden(t) && player?.seat === me.seat), 'Cannot verify our own armies at ' + t.id);
    return {
      id: t.id,
      owner: player?.seat ?? null,
      units: hidden(t) ? null : integer(t.totalUnits, 'units at ' + t.id),
      base: t.hasSupplyBase,
      ...(hidden(t) ? {
        hidden: true
      } : {})
    };
  });
  connections.sort(([a, b], [c, d]) => a.localeCompare(c) || b.localeCompare(d));
  const players = roster.map(p => {
    const own = territories.filter(t => t.owner === p.seat),
      s = stats[p.name];
    const totals = {
      territories: own.length,
      bases: own.filter(t => t.base).length,
      armies: own.reduce((v, t) => v + t.units, 0)
    };
    if (!p.active && !own.length && !s) return {
      seat: p.seat,
      name: p.name,
      ...totals,
      plunder: 0,
      reinforcements: 0
    };
    assert(s, 'Missing public Player status row for ' + p.name);
    for (const [k, v] of Object.entries(totals)) if (!partial || p.seat === me.seat) assert(s[k] === v, 'Export and Player status disagree on ' + p.name + ' ' + k);
    return {
      seat: p.seat,
      name: p.name,
      armies: s.armies ?? null,
      bases: s.bases ?? null,
      territories: s.territories ?? null,
      plunder: integer(s.plunder, 'plunder for ' + p.name, -Infinity),
      reinforcements: raw.phase === 'reinforcement' ? integer(s.reinforcements, 'placement budget for ' + p.name) : 0
    };
  });
  if (raw.phase === 'reinforcement') assert(players.find(p => p.seat === me.seat).reinforcements === raw.reinforcementBudget, 'Placement budget mismatch.');
  const board = {
    match: id,
    map: raw.mapName,
    seat: me.seat,
    round,
    phase: raw.phase,
    movement,
    rules,
    players,
    territories,
    ...(partial ? {
      partial: true
    } : {})
  };
  const map = {
    match: id,
    map: raw.mapName,
    territories: territories.map(t => t.id),
    connections,
    unknownAdjacency: []
  };
  return {
    map,
    board,
    fingerprint: digest({
      map,
      board
    }),
    key: phaseKey(board),
    seatName: me.name
  };
}
function orderKey(row) {
  return JSON.stringify(row.slice(0, -1));
}
function validate(orders, b, map, avoid = []) {
  assert(Array.isArray(orders), 'Expected an array of orders.');
  const deploy = b.phase === 'reinforcement',
    cells = new Map(b.territories.map(t => [t.id, t])),
    spent = new Map(),
    seen = new Set();
  const edges = new Set(map.connections.flatMap(([a, c]) => [JSON.stringify([a, c]), JSON.stringify([c, a])]));
  const bound = new Set(avoid.filter(a => String(a.player) === String(b.seat) && (a.throughRound == null || a.throughRound >= b.round)).flatMap(a => a.territories));
  for (const row of orders) {
    assert(Array.isArray(row) && row.length === (deploy ? 2 : 3), 'Invalid order format.');
    const [from, to] = row,
      n = integer(row.at(-1), 'order quantity', 1),
      k = orderKey(row);
    assert(!seen.has(k) && cells.get(from)?.owner === b.seat, 'Duplicate order or invalid origin ' + from);
    seen.add(k);
    if (!deploy) assert(edges.has(k), 'Illegal edge ' + from + ' to ' + to);
    assert(!bound.has(deploy ? from : to), 'Order conflicts with an active agreement.');
    spent.set(from, (spent.get(from) || 0) + n);
    if (!deploy) assert(spent.get(from) <= cells.get(from).units, 'Overdrawn origin ' + from);
  }
  if (deploy) assert([...spent.values()].reduce((a, c) => a + c, 0) === b.players.find(p => p.seat === b.seat).reinforcements, 'Allocate the full placement budget.');
  return orders;
}
function supplyBrief(dir, b) {
  const m = loadMatch(dir),
    mine = String(b.seat),
    own = b.territories.filter(t => String(t.owner) === mine),
    opposing = b.territories.filter(t => t.owner !== null && String(t.owner) !== mine);
  const reach = distances(m.neighbors, opposing.filter(t => b.phase === 'reinforcement' || t.units > 0).map(t => t.id), () => true, b.phase === 'reinforcement' ? b.rules.movementsPerRound : 1);
  const held = new Set(own.map(t => t.id)),
    bases = own.filter(t => t.base).map(t => t.id);
  const candidates = own.filter(t => reach.has(t.id)).map(t => t.id),
    cuts = [];
  for (let i = 0; i < candidates.length; i++) for (let j = i; j < candidates.length; j++) {
    const a = candidates[i],
      c = candidates[j],
      supplied = new Set(bases.filter(n => n !== a && n !== c));
    for (const from of supplied) for (const to of m.neighbors.get(from)) if (held.has(to) && to !== a && to !== c) supplied.add(to);
    const stranded = own.length - supplied.size - (i === j ? 1 : 2);
    if (stranded > 0) cuts.push({
      take: i === j ? [a] : [a, c],
      stranded,
      armies: own.reduce((sum, t) => sum + (!supplied.has(t.id) && t.id !== a && t.id !== c ? t.units : 0), 0)
    });
  }
  const threats = b.territories.filter(t => t.base).map(t => {
    const enemy = b.territories.filter(v => v.owner !== null && v.owner !== t.owner);
    const d = distances(m.neighbors, [t.id], () => true);
    const nearest = Math.min(...enemy.map(v => d.get(v.id) ?? Infinity));
    return {
      base: t.id,
      owner: t.owner,
      nearest: Number.isFinite(nearest) ? nearest : null
    };
  });
  return {
    bases: threats,
    possibleCuts: cuts.sort((a, c) => c.stranded + c.armies - (a.stranded + a.armies) || a.take.length - c.take.length).slice(0, 3)
  };
}
class Match {
  constructor(dir, id, session) {
    this.id = gameId(id);
    this.home = path.join(dir, this.id);
    this.dir = path.join(this.home, 'runner');
    this.session = session || null;
  }
  file(n) {
    return path.join(this.dir, n);
  }
  event(type, key, extra = {}) {
    fs.mkdirSync(this.dir, {
      recursive: true
    });
    fs.appendFileSync(this.file('events.jsonl'), JSON.stringify({
      at: new Date().toISOString(),
      session: this.session,
      game: this.id,
      phase: key,
      type,
      ...extra
    }) + '\n');
  }
  note(line) {
    fs.appendFileSync(path.join(this.home, 'current.md'), '\n' + line + '\n');
  }
  ingest(pos) {
    const {
      map,
      board: b,
      key,
      fingerprint
    } = pos;
    assert(b.match === this.id, 'Wrong game.');
    fs.mkdirSync(this.dir, {
      recursive: true
    });
    const mf = this.file('map.json'),
      bf = this.file('board.json'),
      opening = this.file(key + '-open.json');
    if (fs.existsSync(mf)) assert(digest(read(mf)) === digest(map), 'Map changed within match.');else save(mf, map);
    if (fs.existsSync(bf)) {
      const old = read(bf);
      assert(phaseIndex(old) <= phaseIndex(b), 'Stale board arrived after a later phase.');
      assert(old.seat === b.seat, 'Viewer seat changed.');
      assert(old.players.every(p => b.players.some(q => p.seat === q.seat && p.name === q.name)),
        'Player identities changed. Reconcile the roster before continuing.');
    }
    if (fs.existsSync(opening)) assert(digest(read(opening)) === digest(b), 'Resolved position changed within a phase.');else save(opening, b);
    save(bf, b);
    return fingerprint;
  }
  prepare(pos, scenario = {}) {
    this.ingest(pos);
    const tag = pos.key,
      version = digest({
        board: pos.fingerprint,
        scenario,
        ...(pos.board.partial ? {} : {plannerRevision})
      }).slice(0, 20),
      prefix = tag + '-' + version;
    const planFile = this.file(prefix + '-plan.json');
    if (!fs.existsSync(planFile)) {
      save(this.file(prefix + '-scenario.json'), scenario);
      if (pos.board.partial) {
        const choices = scenario.candidates || [];
        save(planFile, {
          round: pos.board.round,
          phase: pos.board.phase,
          movement: pos.board.movement,
          player: String(pos.board.seat),
          partial: true,
          forecast: Object.fromEntries(Object.entries(scenario.forecasts || {}).map(([p, list]) => [p, list[0]])),
          recommended: choices[0] || null,
          alternatives: choices.slice(1)
        });
      } else save(planFile, planner.run('plan', [this.dir, '--scenario', prefix + '-scenario.json', '--width', '6', '--time-ms', '5000']));
    }
    const plan = read(planFile), choices = [];
    const review = pos.board.partial ? null : planner.supplyReviewer(this.dir,
      tag + '-open.json', plan.forecast, scenario);
    const reviewed = new Set(), revisions = [];
    for (const candidate of [plan.recommended, ...(plan.alternatives || []), ...(scenario.candidates || [])]) {
      if (!candidate || reviewed.has(digest(candidate.orders))) continue;
      reviewed.add(digest(candidate.orders));
      validate(candidate.orders, pos.board, pos.map, scenario.avoid);
      const supply = review?.(candidate.orders);
      let choice = candidate;
      if (supply?.alternative) {
        validate(supply.alternative, pos.board, pos.map, scenario.avoid);
        choice = {label:candidate.label + ' (supply revised)', orders:supply.alternative};
        revisions.push({candidate:candidate.label, forecastSupplyLosses:supply.losses});
      }
      if (choices.some(c => digest(c.orders) === digest(choice.orders))) continue;
      choices.push(supply ? {...choice, forecastSupplyLosses:supply.remainingLosses ?? supply.losses} : choice);
      if (choices.length === 4) break;
    }
    const threats = pos.board.partial ? {
      visibility: 'Partial board. Supply exact orders or candidates from visible evidence. Hidden armies stay unknown.',
      opening: tag + '-open.json',
      ownedStacks: pos.board.territories.filter(t => t.owner === pos.board.seat && t.units > 0).map(t => [t.id, t.units])
    } : supplyBrief(this.dir, pos.board);
    return {
      version,
      plan,
      choices,
      scenario,
      brief: {
        game: this.id,
        phase: tag,
        version,
        seat: pos.seatName,
        players: pos.board.players,
        forecast: Object.fromEntries(Object.entries(plan.forecast || {}).map(([p, v]) => [p, {
          label: v.label,
          orders: v.orders.slice(0, 5),
          count: v.orders.length
        }])),
        ...threats,
        ...(revisions.length ? {supplyRevisions:revisions} : {}),
        choices: choices.map((c, i) => ({
          pick: i + 1,
          label: c.label,
          orders: c.orders.length,
          example: c.orders.slice(0, 5),
          ...(c.forecastSupplyLosses ? {forecastSupplyLosses:c.forecastSupplyLosses} : {})
        })),
        projections: plan.payoutCheck?.comparisons?.slice(0, 4).map(({candidate, worstResult, worstScenario, outcomes}) => ({
          candidate, worstResult,
          supplyLossesThroughPayout:outcomes?.[worstScenario]?.supplyLosses,
          against: Object.fromEntries(Object.entries(plan.payoutCheck.scenarios?.[worstScenario]?.reply ?? {})
            .map(([seat, forecast]) => [seat, forecast.label]))
        })),
        detail: path.basename(planFile)
      }
    };
  }
  freeze(pos, decision, orders) {
    validate(orders, pos.board, pos.map, decision.scenario.avoid);
    const supply = pos.board.partial ? null : planner.supplyReviewer(this.dir,
      pos.key + '-open.json', decision.plan.forecast, decision.scenario)(orders);
    if (supply?.alternative) throw Error('Avoidable forecast supply loss. ' + JSON.stringify(supply));
    save(this.file(pos.key + '-plan.json'), decision.plan);
    save(this.file(pos.key + '-intent.json'), {
      game: this.id,
      key: pos.key,
      version: decision.version,
      fingerprint: pos.fingerprint,
      orders,
      ...(supply ? {forecastSupplyLosses:supply.losses} : {})
    });
  }
  score(key, orders) {
    const plan = this.file(key + '-plan.json'),
      opening = this.file(key + '-open.json');
    if (!fs.existsSync(plan) || !fs.existsSync(opening)) return;
    const b = read(opening),
      reveal = {
        round: b.round,
        phase: b.phase,
        movement: b.movement,
        orders
      };
    if (b.partial) {
      save(this.file(key + '-accuracy.json'), {
        status: 'unscored',
        reason: 'Incomplete public board'
      });
      return;
    }
    const file = this.file(key + '-reveal.json');
    if (fs.existsSync(file)) assert(digest(read(file)) === digest(reveal), 'Reveal contradicts saved evidence.');else save(file, reveal);
    const args = [path.join(skills, 'score-forecast.cjs'), this.dir, opening, plan, file];
    const result = JSON.parse(execFileSync(process.execPath, args, {
      encoding: 'utf8'
    }));
    save(this.file(key + '-accuracy.json'), result);
    return result.pooled;
  }
  scorePlacement(pos) {
    const b = pos.board,
      key = 'r' + b.round + '-reinforcement',
      f = this.file(key + '-open.json');
    if (b.phase !== 'movement' || b.movement !== 1 || !fs.existsSync(f) || !fs.existsSync(this.file(key + '-plan.json')) || fs.existsSync(this.file(key + '-accuracy.json'))) return;
    const before = read(f),
      old = new Map(before.territories.map(t => [t.id, t]));
    if (before.partial || b.partial) {
      save(this.file(key + '-accuracy.json'), {
        status: 'unscored',
        reason: 'Incomplete public board'
      });
      return;
    }
    const orders = Object.fromEntries(Object.keys(read(this.file(key + '-plan.json')).forecast || {}).map(s => [s, []]));
    for (const t of b.territories) {
      const prev = old.get(t.id);
      assert(prev?.owner === t.owner && t.units >= prev.units, 'Incomplete placement reveal.');
      if (orders[t.owner] && t.units > prev.units) orders[t.owner].push([t.id, t.units - prev.units]);
    }
    return this.score(key, orders);
  }
}
module.exports = {
  root,
  skills,
  read,
  save,
  assert,
  integer,
  digest,
  normalize,
  validate,
  phaseKey,
  Match,
  gameId,
  orderKey
};
