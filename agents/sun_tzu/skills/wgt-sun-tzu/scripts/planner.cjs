/* Offline, bounded scenario search. All commands share the battle and supply rules in board.cjs. */
'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { performance } = require('node:perf_hooks');
const { check, integer, ownerId, loadMatch, readJson, applyOrders, suppliedTerritories, distances, payout } = require('./board.cjs');

function counts(state) {
  const result = new Map(state.ids.map(id => [id, { territories: 0, armies: 0, bases: 0 }]));
  for (const t of state.territories.values()) {
    if (t.owner === null) continue;
    const row = result.get(t.owner);
    row.territories++;
    row.armies += t.units;
    if (t.base) row.bases++;
  }
  return result;
}

function initial(match, override) {
  const { board, rules } = match;
  const phaseName = String(board.phase).toLowerCase();
  const terminal = /finished|final|game over|complete/.test(phaseName);
  const placement = /reinforce|placement/.test(phaseName);
  const index = phaseName.match(/(?:movement\s*|-m)(\d+)/)?.[1];
  check(terminal || placement || /movement|-m\d+/.test(phaseName), 'Unknown planning phase: ' + board.phase);
  const ids = [...match.players].filter(id => id !== null);
  const state = { ...match, ids, round: integer(board.round, 'round', 1),
    phase: terminal ? 'finished' : placement ? 'reinforcement' : 'movement',
    movement: placement || terminal ? null : integer(board.movement ?? board.movementIndex ?? index, 'movement index', 1),
    moves: integer(rules.movementsPerRound ?? rules.movements, 'movements per round', 1),
    rounds: integer(rules.rounds ?? board.roundLimit, 'round limit', 1),
    rate: override ?? rules.lossRate ?? rules.winnerLossRate,
    plunder: new Map(), budget: new Map() };
  check(state.movement === null || state.movement <= state.moves, 'Movement exceeds round length');
  state.counts = counts(state);
  if (placement) {
    const supplied = suppliedTerritories(state);
    for (const [name,t] of state.territories) {
      check(t.owner === null || supplied.has(name), 'Use a resolved reinforcement snapshot. Unsupplied holding: ' + name);
    }
  }
  for (const id of ids) {
    const row = (Array.isArray(board.players)
      ? board.players.find(p => String(p.seat ?? p.username) === id)
      : board.totals?.[id] ?? board.players?.[id]) ?? {};
    const alive = state.counts.get(id).bases > 0;
    const plunder = row.plunder ?? row.netPlunder ?? (terminal || placement || state.movement === 1 || !alive ? 0 : undefined);
    state.plunder.set(id, integer(plunder, 'round plunder for ' + id));
    if (placement) {
      state.budget.set(id, integer(row.reinforcements ?? (!alive ? 0 : undefined), 'reinforcement budget for ' + id, 0));
    }
  }
  return state;
}

function copyPosition(state) {
  return { ...state, territories: new Map([...state.territories].map(([n, t]) => [n, { ...t }])),
    plunder: new Map(state.plunder), budget: new Map(state.budget) };
}

function validateAction(state, id, actions) {
  check(state.ids.includes(id) && Array.isArray(actions), 'Expected an order list for a known player');
  const totals = new Map();
  let allocated = 0;
  for (const row of actions) {
    const movement = state.phase === 'movement';
    check(Array.isArray(row) && row.length === (movement ? 3 : 2), 'Malformed action for ' + state.phase);
    const n = row[0], qty = integer(row.at(-1), 'units', 1);
    check(state.territories.get(n)?.owner === id, 'Player ' + id + ' does not own ' + n);
    totals.set(n, (totals.get(n) ?? 0) + qty);
    if (movement) {
      check(state.neighbors.get(n).has(row[1]), 'Illegal destination from ' + n);
      check(totals.get(n) <= state.territories.get(n).units, 'Overdrawn origin: ' + n);
    }
    allocated += qty;
  }
  if (state.phase === 'reinforcement') check(allocated === state.budget.get(id), 'Placement total differs from budget for ' + id);
}

// The board is already supplied at each phase boundary. Placements must use that pre-phase board.
function advance(state, actions, trace = false) {
  check(state.phase !== 'finished', 'Line continues past game end');
  const next = copyPosition(state);
  const events = { cuts: [], captures: [] };
  if (state.phase === 'reinforcement') {
    for (const [id, orders] of actions) {
      for (const [n, amount] of orders) next.territories.get(n).units += Number(amount);
    }
    for (const id of state.ids) {
      if (state.counts.get(id).bases) next.plunder.set(id, 0);
    }
    next.budget.clear();
    next.phase = 'movement';
    next.movement = 1;
  } else {
    applyOrders(next, [...actions.values()].flat(), state.rate);
    const supplied = suppliedTerritories(next);
    for (const [n, t] of next.territories) {
      const before = state.territories.get(n).owner;
      if (t.owner !== null && !supplied.has(n)) {
        if (trace) events.cuts.push({ territory: n, player: t.owner, units: t.units });
        t.owner = null;
        t.units = 0;
      }
      if (before === t.owner) continue;
      if (trace) events.captures.push({ territory: n, from: before, to: t.owner });
      const value = t.base ? 3 : 1;
      if (before !== null) next.plunder.set(before, next.plunder.get(before) - value);
      if (t.owner !== null) next.plunder.set(t.owner, next.plunder.get(t.owner) + value);
    }
    next.movement++;
  }
  next.counts = counts(next);
  const alive = next.ids.filter(id => next.counts.get(id).bases);
  if (alive.length <= 1 || (next.round === next.rounds && next.movement > next.moves)) {
    next.phase = 'finished';
    next.movement = null;
  } else if (next.movement > next.moves) {
    next.phase = 'reinforcement';
    next.round++;
    next.movement = null;
    for (const [id, row] of next.counts) {
      next.budget.set(id, row.bases ? payout(row.territories, next.plunder.get(id)) : 0);
    }
  }
  return { state: next, events };
}

function report(state) {
  return state.ids.map(player => {
    const row = state.counts.get(player);
    const plunder = state.plunder.get(player);
    return { player, ...row, plunder, payout: state.phase === 'finished' || !row.bases ? 0 :
      state.budget.get(player) ?? payout(row.territories, plunder) };
  });
}

function phaseLabel(s) {
  return { round: s.round, phase: s.phase, movement: s.movement };
}

function replay(state, line) {
  const toPayout = state.phase === 'reinforcement' ? state.moves + 1 : state.moves - state.movement + 1;
  check(Array.isArray(line) && line.length >= 1 && line.length <= Math.max(3, toPayout),
    'Supply up to three tactical phases or a line through the end of this round');
  const phases = [];
  for (const step of line) {
    check(step.phase === state.phase && state.phase !== 'finished', 'Replay phase differs from board');
    const actions = new Map(state.ids.map(id => [id, []]));
    if (state.phase === 'movement') {
      check(Array.isArray(step.orders), 'Expected movement orders');
      for (const order of step.orders) {
        const id = state.territories.get(order[0])?.owner;
        check(actions.has(id), 'Illegal replay origin: ' + order[0]);
        actions.get(id).push(order);
      }
    } else {
      check(step.placements && typeof step.placements === 'object' && !Array.isArray(step.placements), 'Expected placements by seat');
      for (const [id, orders] of Object.entries(step.placements)) actions.set(id, orders);
    }
    for (const [id, orders] of actions) validateAction(state, id, orders);
    const resolved = advance(state, actions, true);
    const issued = state.phase === 'movement' ? {orders:step.orders} : {placements:step.placements};
    phases.push({ ...phaseLabel(state), ...issued, ...resolved.events, players: report(resolved.state) });
    state = resolved.state;
  }
  return { phases, next: phaseLabel(state), territories: [...state.territories].map(([name,t]) => ({ name, ...t })) };
}

// Connect all bases to a virtual root. A DFS low link identifies subtrees which
// lose every route to a base if their parent is captured, including their armies.
function supplyImpact(state) {
  const seen = new Map(), low = new Map(), impact = new Map();
  let sequence = 0;
  function visit(n, parent) {
    const t = state.territories.get(n);
    const index = ++sequence;
    seen.set(n, index);
    low.set(n, t.base ? 0 : index);
    let size = 1, units = t.units, cut = 0;
    for (const v of state.neighbors.get(n)) {
      if (state.territories.get(v).owner !== t.owner || v === parent) continue;
      if (seen.has(v)) {
        low.set(n, Math.min(low.get(n), seen.get(v)));
        continue;
      }
      const child = visit(v, n);
      size += child.size;
      units += child.units;
      if (low.get(v) >= index) cut += child.size + child.units;
      low.set(n, Math.min(low.get(n), low.get(v)));
    }
    impact.set(n, cut);
    return { size, units };
  }
  for (const [n, t] of state.territories) {
    if (t.base && t.owner !== null && !seen.has(n)) visit(n, null);
  }
  return impact;
}

// All players' proposals use only this public position, before any orders resolve.
function analyze(s) {
  const cut = supplyImpact(s), cells = new Map(), borders = new Map(s.ids.map(id => [id, []]));
  const bases = [];
  for (const [n, t] of s.territories) {
    const near = [...s.neighbors.get(n)], enemies = near.filter(v => s.territories.get(v).owner !== t.owner);
    const forces = new Map();
    for (const v of enemies) {
      const from = s.territories.get(v);
      if (from.owner !== null) forces.set(from.owner, (forces.get(from.owner) ?? 0) + from.units);
    }
    cells.set(n, { ...t, near, enemies, pressure: Math.max(0, ...forces.values()), cut: cut.get(n) ?? 0 });
    if (t.owner !== null && enemies.length) borders.get(t.owner).push(n);
    if (t.base) bases.push(n);
  }
  const front = new Map();
  for (const [id, starts] of borders) {
    front.set(id, distances(s.neighbors, starts, (_, n) => cells.get(n).owner === id));
  }
  return { cells, bases, front };
}

function targetValue(s, a, id, n, style) {
  const cell = a.cells.get(n);
  if (cell.owner === id) return 0;
  let value = cell.owner === null ? 4 : 7;
  if (cell.base) value += cell.owner && s.counts.get(cell.owner).bases === 1 ? 65 : 38;
  value += Math.min(44, cell.cut * (style === 'cut supply' ? 3 : 1.6));
  if (cell.near.some(v => a.cells.get(v).base && a.cells.get(v).owner !== id)) value += 6;
  return value - Math.min(24, cell.units * (0.6 + s.rate));
}

function optionsFor(s, a, id, n, style, banned) {
  const cell = a.cells.get(n), front = a.front.get(id);
  const options = [];
  for (const v of cell.near) {
    if (banned.has(v)) continue;
    const dest = a.cells.get(v);
    let value = targetValue(s, a, id, v, style);
    if (dest.owner === id) {
      const gap = Math.max(0, dest.pressure - dest.units);
      if (dest.base && gap) value = 16 + Math.min(gap, 15);
      else if (dest.cut && gap) value = 4 + Math.min(dest.cut, 18);
      else if (front.get(v) < front.get(n)) value = 2;
      if (style === 'guard' && gap && (dest.base || dest.cut)) value += 10;
      const ownExitAtRisk = cell.pressure > cell.units && cell.near.some(k => {
        const link = a.cells.get(k);
        return link.owner === id && link.cut > 0 && link.pressure > link.units;
      });
      if (style === 'guard' && ownExitAtRisk && (dest.base || dest.pressure === 0)) value += 8;
    }
    if (value > 0) options.push({ n: v, value, units: dest.units, friendly: dest.owner === id });
  }
  return options.sort((x, y) => y.value - x.value);
}

function movement(s, a, id, style, banned) {
  const orders = [];
  for (const [n, t] of a.cells) {
    if (t.owner !== id || !t.units) continue;
    let reserve = 0;
    if (t.base || (t.cut > 1 && style !== 'concentrate')) reserve = Math.min(t.pressure, t.units);
    const options = optionsFor(s, a, id, n, style, banned);
    let left = t.units - reserve;
    if (!left || !options.length) continue;
    if (style === 'expand' || style === 'balanced') {
      const limit = style === 'expand' ? 4 : 2;
      for (const opt of options.slice(1, limit)) {
        const need = opt.friendly ? 1 : opt.units + 1;
        if (left < need + Math.max(1, options[0].units + 1) || opt.value < options[0].value * 0.35) continue;
        orders.push([n, opt.n, need]);
        left -= need;
      }
    }
    orders.push([n, options[0].n, left]);
  }
  return orders;
}

function spreadPlacement(a, id, budget, banned) {
  // Value immediate crossings and the open ground behind them. Select separated
  // staging points so this tests pressure on several fronts even if one base looks urgent.
  const ranked = [];
  for (const [n, cell] of a.cells) {
    if (cell.owner !== id) continue;
    const exits = cell.enemies.filter(v => !banned.has(v));
    const beyond = new Set();
    let score = 0;
    for (const v of exits) {
      const target = a.cells.get(v);
      score += (target.base ? 8 : 3) / (1 + target.units);
      for (const k of target.near) {
        const next = a.cells.get(k);
        if (next.owner !== id && !next.units && !banned.has(k)) beyond.add(k);
      }
    }
    ranked.push({n,score:score + beyond.size});
  }
  ranked.sort((x,y) => y.score - x.score);
  const fronts = [], nearby = new Set();
  for (const {n, score} of ranked) {
    if (nearby.has(n) || (fronts.length && score <= 0)) continue;
    fronts.push(n);
    for (const v of a.cells.get(n).near) {
      nearby.add(v);
      for (const k of a.cells.get(v).near) nearby.add(k);
    }
    if (fronts.length === Math.min(3, budget)) break;
  }
  return fronts.map((n,i) => [n, Math.floor(budget / fronts.length) + Number(i < budget % fronts.length)]);
}

function placement(s, a, id, style, banned) {
  const budget = s.budget.get(id);
  if (!budget) return [];
  const ranked = [];
  for (const [n, t] of a.cells) {
    if (t.owner !== id) continue;
    const threats = t.enemies.filter(v => !banned.has(v));
    const target = threats.reduce((v, k) => Math.max(v, targetValue(s, a, id, k, style)), 0);
    const gap = Math.max(0, t.pressure - t.units);
    let score = target + Math.min(5, threats.length) + Math.min(t.cut, 20) * (gap ? .9 : .15);
    if (t.base && t.enemies.length) score += (style === 'guard' ? 25 : 8) + Math.min(25, gap * 2);
    if (t.near.some(v => a.cells.get(v).owner === id && a.cells.get(v).base && a.cells.get(v).pressure)) score += 4;
    ranked.push({ n, score });
  }
  ranked.sort((x, y) => y.score - x.score);
  const width = style === 'concentrate' ? 1 : style === 'expand' ? 5 : 3;
  const chosen = ranked.slice(0, Math.min(width, budget)).filter((x, i) => !i || x.score > 0);
  check(chosen.length > 0, 'Positive budget without an eligible territory');
  let left = budget;
  const orders = [];
  for (let i = 0; i < chosen.length; i++) {
    const amount = i === chosen.length - 1 ? left : Math.max(1, Math.ceil(left / 2));
    if (!amount) break;
    orders.push([chosen[i].n, amount]);
    left -= amount;
    if (!left) break;
  }
  return orders;
}

function avoidList(s, spec, id) {
  return new Set((spec.avoid ?? []).filter(x => String(x.player) === id && s.round <= x.throughRound)
    .flatMap(x => x.territories));
}

function proposal(s, a, id, style, banned) {
  return s.phase === 'movement' ? movement(s, a, id, style, banned) : placement(s, a, id, style, banned);
}

function orderKey(orders) {
  return JSON.stringify(orders.map(o => JSON.stringify(o)).sort());
}

function pathsTowardBase(state, base, attacker, choices) {
  const toward = new Map(), cost = new Map([[base,0]]);
  // The choices are in increasing distance from the base. All lead one step closer.
  for (const [n,nearer] of choices) {
    const via = nearer.reduce((best,v) => cost.get(v) < cost.get(best) ? v : best);
    const cell = state.territories.get(n);
    toward.set(n,via);
    cost.set(n,cost.get(via) + (cell.owner === attacker ? 0 : cell.units));
  }
  return {toward,cost};
}

// Model a separate legal attack on each owned base from each rival in range.
// All origins of one attacker share its single budget and resolve their moves together.
function baseRaids(s, a, spec, checked) {
  const horizon = s.phase === 'reinforcement' ? s.moves : s.moves - s.movement + 1;
  const raids = [], suppliedWithout = new Map();
  for (const base of a.bases) {
    const defender = a.cells.get(base).owner;
    if (defender === null) continue;
    const restricted = avoidList(s,spec,defender);
    const defendDistance = distances(s.neighbors, [base], (closer,n) =>
      !restricted.has(closer) && a.cells.get(n).owner === defender, horizon);
    for (const attacker of s.ids) {
      checked();
      if (attacker === defender || !s.counts.get(attacker).bases) continue;
      const banned = avoidList(s,spec,attacker), budget = s.budget.get(attacker) ?? 0;
      if (banned.has(base)) continue;
      const steps = distances(s.neighbors,[base],closer => !banned.has(closer),horizon);
      const choices = new Map(), origins = [];
      for (const [n,d] of steps) {
        if (!d) continue;
        const cell = a.cells.get(n);
        choices.set(n,cell.near.filter(v => steps.get(v) === d-1 && !banned.has(v)));
        if (cell.owner === attacker && (budget || cell.units)) origins.push(n);
      }
      if (!origins.length) continue;
      const {cost} = pathsTowardBase(s,base,attacker,choices);
      const strength = n => a.cells.get(n).units - cost.get(n) * s.rate;
      origins.sort((n,v) => strength(v)-strength(n) || steps.get(n)-steps.get(v) || cost.get(n)-cost.get(v));
      // Include all equally short approaches, including forks beyond the launching site.
      const corridor = new Set(origins);
      for (const n of corridor) for (const via of choices.get(n) ?? []) corridor.add(via);
      const screens = [...corridor].filter(n => n !== base && a.cells.get(n).owner === defender);
      const gates = [];
      for (const [n, cell] of a.cells) {
        if (!cell.cut || cell.owner !== attacker || restricted.has(n)) continue;
        const sources = cell.near.filter(v => a.cells.get(v).owner === defender);
        if (!sources.length) continue;
        if (!suppliedWithout.has(n)) {
          const bases = a.bases.filter(v => v !== n && a.cells.get(v).owner === attacker);
          suppliedWithout.set(n, distances(s.neighbors, bases, (_,v) => v !== n && a.cells.get(v).owner === attacker));
        }
        const staging = sources.reduce((best,v) => a.cells.get(v).units > a.cells.get(best).units ? v : best);
        gates.push({name:n, impact:cell.cut, staging});
      }
      gates.sort((a,b) => b.impact-a.impact);
      // Once placements are known the attacking columns advance together.
      for (const launch of (budget ? origins : origins.slice(0,1))) {
        const link = gates.find(g => g.name !== launch && !suppliedWithout.get(g.name).has(launch));
        const gate = link?.name, staging = link?.staging;
        const guard = gate && budget > 1 ? Math.max(0, Math.min(budget-1,
          Math.ceil((budget+a.cells.get(launch).units-a.cells.get(gate).units)/2))) : 0;
        raids.push({base, defender, attacker, steps, choices, screens, origins, launch, gate, staging, guard, defendDistance, restricted});
      }
    }
  }
  return raids;
}

// Allocate a reserve, leaving the rest in the ordinary deployment's priority order.
function reserveAt(orders, site, need, budget) {
  const reserve = Math.min(budget, Math.max(0,need));
  if (!reserve || orders.some(([n,q]) => n===site && q>=reserve)) return orders;
  const split = new Map([[site,reserve]]);
  let left = budget-reserve;
  for (const [n,q] of orders) {
    if (!left || n===site) continue;
    const take = Math.min(left,q);
    split.set(n,take); left-=take;
  }
  split.set(site,split.get(site)+left);
  return [...split];
}

function raidMoves(state, raid, side, gateOrder) {
  const attack = side===raid.attacker, remaining = state.moves-state.movement+1, orders=[];
  const distance = attack ? raid.steps : raid.defendDistance;
  const toward = attack ? pathsTowardBase(state,raid.base,side,raid.choices).toward : null;
  const cutGate = gateOrder === 'cut' && state.territories.get(raid.gate).owner !== side;
  for (const [n,cell] of state.territories) {
    if (cell.owner !== side || !cell.units || n === raid.base || (gateOrder === 'hold' && n === raid.gate)) continue;
    const d = distance.get(n);
    let next;
    if (cutGate && state.neighbors.get(n).has(raid.gate)) next=raid.gate;
    else if (d<=remaining) next=attack ? toward.get(n) :
      [...state.neighbors.get(n)].find(v => distance.get(v)===d-1 && state.territories.get(v).owner===side && !raid.restricted.has(v));
    if (next) orders.push([n,next,cell.units]);
  }
  return orders;
}

function candidates(s, a, id, spec, seeds, preferred, width = 4, tacticalOnly = false) {
  const pool = [], seen = new Map(), banned = avoidList(s, spec, id);
  function add(label, orders, priority = false, baseTarget) {
    const key = orderKey(orders);
    if (!seen.has(key)) {
      const action = { label, orders, priority, targets: [] };
      seen.set(key,action);
      pool.push(action);
    }
    const action = seen.get(key);
    if (priority) action.priority = true;
    if (baseTarget) action.targets.push(baseTarget);
  }
  for (const item of seeds) add(item.label, item.orders, true);
  const baseline = proposal(s, a, id, preferred, banned);
  add(preferred, baseline);
  const allocated = s.phase === 'reinforcement' ? s.budget.get(id) : null;
  // Keep explicit convergences on every immediately reachable base, including last-base defenses.
  for (const base of a.bases) {
    const t = a.cells.get(base), ours = t.owner === id;
    if (banned.has(base) || (ours && !t.enemies.length)) continue;
    const sources = t.near.filter(n => a.cells.get(n).owner === id);
    if (s.phase === 'reinforcement') {
      if (!allocated) continue;
      if (ours) add('defend ' + base, [[base, allocated]], true);
      else if (sources.length) {
        const best = sources.reduce((x,y) => a.cells.get(x).units >= a.cells.get(y).units ? x : y);
        add('stage for ' + base, [[best, allocated]], true, base);
      }
    } else {
      const available = sources.filter(n => a.cells.get(n).units);
      if (!available.length && !ours) continue;
      const origins = new Set(available);
      if (ours) origins.add(base);
      const rest = baseline.filter(o => !origins.has(o[0]));
      add((ours ? 'defend ' : 'converge on ') + base,
        rest.concat(available.map(n => [n, base, a.cells.get(n).units])), true, ours ? undefined : base);
    }
  }
  add('cut supply', proposal(s,a,id,'cut supply',banned));
  if (tacticalOnly) return pool;
  for (const style of ['guard','expand','concentrate']) add(style, proposal(s, a, id, style, banned));
  if (allocated) add('spread across fronts', spreadPlacement(a,id,allocated,banned));
  // A vulnerable connector can justify a combined defense, an attack from two
  // origins, or an evacuation that opens a second link before the supply check.
  const gates = [...a.cells].filter(([n,t]) => t.cut && t.enemies.length && !banned.has(n))
    .sort((x,y) => y[1].cut - x[1].cut);
  let testedGates = 0;
  for (const [n,t] of gates) {
    const origins = t.near.filter(k => a.cells.get(k).owner === id);
    if (!origins.length || (t.owner === id && !t.pressure) || t.base) continue;
    if (++testedGates > width) break;
    if (s.phase === 'reinforcement') {
      if (allocated && t.owner === id) add('cover supply at ' + n, [[n,allocated]]);
      continue;
    }
    const ready = origins.filter(k => a.cells.get(k).units);
    const replace = new Set(ready);
    if (t.owner === id) replace.add(n);
    const rest = baseline.filter(o => !replace.has(o[0]));
    add((t.owner === id ? 'cover ' : 'cut ') + n, rest.concat(ready.map(k => [k,n,a.cells.get(k).units])));
    if (t.owner !== id) continue;
    const safe = distances(s.neighbors, a.bases.filter(k => a.cells.get(k).owner === id),
      (_,k) => k !== n && a.cells.get(k).owner === id);
    const escape = new Map();
    for (const [origin,cell] of a.cells) {
      if (cell.owner !== id || !cell.units || safe.has(origin)) continue;
      const exits = cell.near.filter(v => !banned.has(v) &&
        (safe.has(v) || (a.cells.get(v).owner !== id && a.cells.get(v).near.some(k => safe.has(k)))));
      exits.sort((x,y) => a.cells.get(x).units - a.cells.get(y).units);
      if (exits.length) escape.set(origin,[origin,exits[0],cell.units]);
    }
    if (escape.size) add('escape cut at ' + n, baseline.filter(o => !escape.has(o[0])).concat([...escape.values()]));
  }
  // Vary one important front at a time. Orders on all other fronts stay paired across comparisons.
  if (s.phase === 'movement') {
    const origins = [...a.cells].filter(([,t]) => t.owner === id && t.units && t.enemies.length)
      .sort((x,y) => (y[1].units + y[1].cut) - (x[1].units + x[1].cut)).slice(0, width);
    for (const [n, t] of origins) {
      const rest = baseline.filter(o => o[0] !== n);
      add('hold ' + n, rest);
      for (const opt of optionsFor(s, a, id, n, 'cut supply', banned).slice(0, 3)) {
        add(n + ' to ' + opt.n, [...rest, [n, opt.n, t.units]]);
        if (t.units > 1) {
          const send = Math.min(t.units - 1, opt.units + 1);
          add('split ' + n + ' to ' + opt.n, [...rest, [n, opt.n, send]]);
          if (width > 4) add('half ' + n + ' to ' + opt.n, [...rest,[n,opt.n,Math.ceil(t.units/2)]]);
        }
      }
    }
    add('hold position', []);
  } else {
    for (const [origin, qty] of baseline.slice(0, 3)) {
      const rest = baseline.filter(o => o[0] !== origin);
      const neighbors = a.cells.get(origin).near.filter(n => a.cells.get(n).owner === id);
      for (const n of neighbors) {
        const moved = new Map(rest);
        moved.set(n, (moved.get(n) ?? 0) + qty);
        add('shift ' + qty + ' from ' + origin + ' to ' + n, [...moved]);
      }
    }
  }
  return pool;
}

function evaluate(s, a, id) {
  const own = s.counts.get(id);
  if (!own.bases) return -10000;
  const rivals = [...s.counts].filter(([p]) => p !== id);
  const lead = own.territories - Math.max(0, ...rivals.map(([,r]) => r.territories));
  if (s.phase === 'finished') return Math.sign(lead) * 8000 + lead;
  let exposure = 0, mobility = 0;
  for (const [n,t] of a.cells) {
    if (t.owner !== id) continue;
    if (t.base) {
      const cover = t.near.reduce((v,k) => v + (a.cells.get(k).owner === id ? a.cells.get(k).units : 0), t.units);
      const gap = Math.max(0, t.pressure - cover);
      exposure += Math.min(20, gap) * (own.bases === 1 ? 4 : 1.2);
    }
    if (t.cut && t.pressure > t.units) exposure += .12 * Math.min(25, t.cut);
    if (t.enemies.length) {
      const attackBase = t.enemies.some(k => a.cells.get(k).base);
      mobility += Math.min(8, t.units) * (attackBase ? .7 : .15);
    }
  }
  const income = s.budget.get(id) ?? payout(own.territories, s.plunder.get(id));
  return own.territories * 1.8 + own.bases * 9 + own.armies * .5 + income * .8 + lead * .35 + mobility - exposure;
}

function stateKey(s) {
  return JSON.stringify([s.round, s.phase, s.movement, [...s.plunder.values()], [...s.budget],
    [...s.territories.values()].map(t => [t.owner, t.units])]);
}

function validateScenario(s, spec, us) {
  check(spec && typeof spec === 'object' && !Array.isArray(spec), 'Expected a scenario object');
  for (const key of Object.keys(spec)) check(['avoid','candidates','forecasts','styles'].includes(key), 'Unknown scenario key: ' + key);
  for (const rule of spec.avoid ?? []) {
    check(s.ids.includes(String(rule.player)) && Array.isArray(rule.territories), 'Invalid avoided destinations');
    integer(rule.throughRound, 'last round of restriction', 1);
    for (const n of rule.territories) check(s.territories.has(n), 'Unknown avoided territory: ' + n);
  }
  for (const [id, style] of Object.entries(spec.styles ?? {})) {
    check(s.ids.includes(id) && ['balanced','guard','expand','cut supply','concentrate'].includes(style), 'Invalid player style');
  }
  const inputs = [[us, spec.candidates ?? []], ...Object.entries(spec.forecasts ?? {})];
  for (const [id, entries] of inputs) {
    check(s.ids.includes(id) && Array.isArray(entries), 'Invalid scenario player or candidates');
    const banned = avoidList(s, spec, id);
    for (const item of entries) {
      check(typeof item.label === 'string' && item.label.length > 0, 'A supplied candidate needs a label');
      validateAction(s, id, item.orders);
      if (s.phase === 'movement') check(item.orders.every(o => !banned.has(o[1])), 'Candidate breaks a destination restriction');
    }
  }
  check(!Object.hasOwn(spec.forecasts ?? {}, us), 'Use candidates for our own seat');
}

// Isolate each supplied alternative, then test simultaneous threats on the same terms.
function forecastReplies(forecast, spec, us) {
  const replies = [forecast], joint = [];
  for (const id of forecast.keys()) {
    if (id === us) continue;
    for (const [index,alternative] of (spec.forecasts?.[id] ?? []).slice(1).entries()) {
      replies.push(new Map(forecast).set(id, alternative));
      joint[index] ??= new Map(forecast);
      joint[index].set(id, alternative);
    }
  }
  return distinctReplies([...replies, ...joint], us);
}

function deploymentReplies(root, analysis, forecast, spec, finalists, us, suppliedReplies) {
  const spread = new Map(forecast), concentrated = new Map(forecast);
  for (const [id,budget] of root.budget) {
    if (id === us || !budget) continue;
    const banned = avoidList(root,spec,id);
    spread.set(id,{label:'spread across fronts', orders:spreadPlacement(analysis,id,budget,banned)});
    concentrated.set(id,{label:'concentrate', orders:placement(root,analysis,id,'concentrate',banned)});
  }
  return distinctReplies([...suppliedReplies, ...finalists.map(row => row.worstReply), spread, concentrated], us);
}

function distinctReplies(bundles,us) {
  const seen = new Set();
  return bundles.filter(bundle => {
    const key = JSON.stringify([...bundle].filter(([id]) => id !== us).map(([id,p]) => [id,orderKey(p.orders)]));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function plan(root, us, spec, depth, timeMs, started, width, showLine, checkPayout) {
  // Leave time to emit the selected line and its supply trace.
  const endTime = started + timeMs - Math.min(35, timeMs * .05), stop = Symbol('deadline');
  let deadline = endTime - (checkPayout ? Math.min(120, timeMs * .18) : 0);
  let transitions = 0, hits = 0, depthDone = 0, jointReplies = 0, compared = 0, rootCompared = 0;
  const checked = () => { if (performance.now() >= deadline) throw stop; };
  const stats = reason => ({ reason, depth: depthDone, evaluatedBoards: transitions,
    reusedBoards: hits, jointReplies, rootCandidates:rootCompared, finalists: compared, elapsedMs: Math.round(performance.now() - started) });
  const intro = { ...phaseLabel(root), player: us };
  const output = (name, orders, reason) => ({ ...intro, recommended: { label: name, orders },
    ...(checkPayout ? {payoutCheck:{status:reason, candidatesTested:0, scenarios:[]}} : {}), search: stats(reason) });
  if (root.phase === 'finished' || !root.counts.get(us).bases) return output('game finished for this seat', [], 'finished');
  validateScenario(root, spec, us);
  const forced = root.phase === 'movement' ? !root.counts.get(us).armies : !root.budget.get(us);
  if (forced) return output('no units to order', [], 'forced');
  check(typeof root.rate === 'number' && root.rate >= 0 && root.rate <= 1, 'Supply a known --loss-rate from 0 to 1');
  if (timeMs <= 10 || performance.now() >= deadline) {
    const base = [...root.territories].find(([,t]) => t.owner === us && t.base)[0];
    const supplied = spec.candidates?.[0];
    const orders = root.phase === 'movement' ? [] : [[base,root.budget.get(us)]];
    return output(supplied?.label ?? (orders.length ? 'reinforce owned base' : 'hold position'),
      supplied?.orders ?? orders, 'time budget');
  }
  const analysis = new WeakMap(), states = new Map(), policyCache = new WeakMap(), actionCache = new WeakMap();
  const selectedPolicies = new WeakMap();
  const inspect = s => {
    if (!analysis.has(s)) analysis.set(s, analyze(s));
    return analysis.get(s);
  };
  function transition(s, bundle) {
    checked();
    let cache = actionCache.get(s);
    if (!cache) { cache = new Map(); actionCache.set(s, cache); }
    const key = JSON.stringify([...bundle].map(([id, p]) => [id,p.orders]));
    if (cache.has(key)) { hits++; return cache.get(key); }
    const resolved = advance(s, new Map([...bundle].map(([id,p]) => [id,p.orders])));
    const signature = stateKey(resolved.state);
    let result = states.get(signature);
    if (result) hits++;
    else {
      result = resolved.state;
      if (states.size >= 256) states.delete(states.keys().next().value);
      states.set(signature, result);
    }
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    transitions++;
    return result;
  }
  function usual(s, id) {
    const label = spec.styles?.[id] ?? 'balanced';
    return { label, orders: proposal(s, inspect(s), id, label, avoidList(s, spec, id)) };
  }
  function replace(bundle, id, p) { return new Map(bundle).set(id,p); }
  const baseline = new Map(root.ids.map(id => [id, spec.forecasts?.[id]?.[0] ?? usual(root,id)]));
  let raids=[];
  // Replay the whole remaining round against an advance on this base. When a supply
  // link is exposed, also test an attacker who spends part of the same budget holding it.
  function survives(raid, candidate, guard, cutGate) {
    let state=root;
    if (state.phase==='reinforcement') {
      const deployments=new Map([...baseline].map(([seat,p])=>[seat,p.orders]));
      const budget=state.budget.get(raid.attacker);
      const attack=budget ? [[raid.launch,budget-guard]] : [];
      if (guard) attack.push([raid.gate,guard]);
      deployments.set(raid.attacker,attack);
      deployments.set(raid.defender,candidate.orders);
      state=advance(state,deployments).state;
    }
    while (state.round===root.round && state.phase==='movement') {
      checked();
      const attack=raidMoves(state,raid,raid.attacker,guard ? 'hold' : null);
      if (!attack.length) break;
      const defense=state===root ? candidate.orders : raidMoves(state,raid,raid.defender,cutGate ? 'cut' : null);
      state=advance(state,new Map([[raid.attacker,attack],[raid.defender,defense]])).state;
      if (state.territories.get(raid.base).owner!==raid.defender) return false;
    }
    return true;
  }
  function rootCandidates(id, seeds) {
    const pool=candidates(root,inspect(root),id,spec,seeds,spec.styles?.[id]??'balanced',width);
    const defending=raids.filter(r=>r.defender===id), budget=root.budget.get(id);
    const byOrders=new Map(pool.map(p=>[orderKey(p.orders),p]));
    function add(label,orders) {
      const key=orderKey(orders);
      if (!byOrders.has(key)) {
        const candidate = {label, orders, priority:false, targets:[]};
        pool.push(candidate);
        byOrders.set(key,candidate);
      }
      byOrders.get(key).baseDefense=true;
    }
    for (const r of defending) {
      if (root.phase==='reinforcement') {
        const force=r.origins.reduce((sum,n)=>sum+root.territories.get(n).units,root.budget.get(r.attacker));
        const reserve = Math.min(budget,Math.max(0,force-root.territories.get(r.base).units));
        const garrison = reserveAt(baseline.get(id).orders,r.base,reserve,budget);
        add('defend '+r.base,garrison);
        // Relocate the same reserve while preserving every other commitment.
        for (const site of new Set([...r.screens,r.staging].filter(n=>n && n!==r.base))) {
          if (!reserve) break;
          const allocation = new Map(garrison);
          allocation.set(r.base,allocation.get(r.base)-reserve);
          allocation.set(site,(allocation.get(site)??0)+reserve);
          add('defend '+r.base+' from '+site,[...allocation].filter(([,q])=>q>0));
        }
        if (r.gate) {
          const need=root.territories.get(r.gate).units+r.guard+1-root.territories.get(r.staging).units;
          add('stage to cut '+r.gate+' for '+r.base, reserveAt(baseline.get(id).orders,r.staging,need,budget));
        }
      } else {
        const elsewhere=baseline.get(id).orders.filter(([n]) => !r.defendDistance.has(n));
        add('rally to '+r.base,[...elsewhere,...raidMoves(root,r,id)]);
        if (r.gate) add('cut '+r.gate+' for '+r.base,[
          ...elsewhere.filter(([n]) => !root.neighbors.get(n).has(r.gate)),...raidMoves(root,r,id,'cut')]);
      }
    }
    for (const p of pool) {
      const exposed=new Set();
      for (const r of defending) {
        if (exposed.has(r.base)) continue;
        for (const guard of r.guard ? [0,r.guard] : [0]) {
          if (!survives(r,p,guard,false) && !(r.gate && survives(r,p,guard,true))) {
            exposed.add(r.base); break;
          }
        }
      }
      p.exposed=exposed.size;
    }
    return pool;
  }
  const fallback = spec.candidates?.[0] ?? baseline.get(us);
  let result = output(fallback.label, fallback.orders, 'legal fallback');
  let forecast = baseline;
  function continueFrom(s) {
    if (s.phase === 'finished') return s;
    if (policyCache.has(s)) { hits++; return policyCache.get(s); }
    // Each participant selects against the same visible-board forecast. The joint
    // orders are locked only after all decisions, including ours, have been selected.
    const expected = new Map(s.ids.map(id => [id, usual(s,id)]));
    const chosen = new Map(expected);
    for (const id of s.ids) {
      if (!s.counts.get(id).bases) continue;
      const baselineScore = expected.get(id);
      const pool = candidates(s, inspect(s), id, spec, [], baselineScore.label, width, true);
      let best = -Infinity;
      for (const p of pool.filter(x => x.priority || x.label === baselineScore.label || x.label === 'cut supply')) {
        const next = transition(s, replace(expected,id,p));
        const value = evaluate(next,inspect(next),id);
        if (value > best) { best = value; chosen.set(id,p); }
      }
    }
    const next = transition(s,chosen);
    policyCache.set(s,next);
    selectedPolicies.set(s,chosen);
    return next;
  }
  const describe = p => ({label:p.label, orders:p.orders});
  const rivalsOnly = bundle => Object.fromEntries([...bundle].filter(([id]) => id !== us && root.counts.get(id).bases)
    .map(([id,p]) => [id,describe(p)]));
  function measure(p, replies, horizon) {
    let total = 0, worst = Infinity, worstState, worstReply, worstPath;
    for (const bundle of replies) {
      let next = transition(root, replace(bundle,us,p));
      const path = [next];
      let score = evaluate(next,inspect(next),us);
      for (let i = 1; i < horizon && next.phase !== 'finished' && next.counts.get(us).bases; i++) {
        next = continueFrom(next);
        path.push(next);
        const later = evaluate(next,inspect(next),us);
        score = next.phase === 'finished' || !next.counts.get(us).bases ? later : .15 * score + .85 * later;
      }
      total += score;
      if (score < worst) { worst = score; worstState = next; worstReply = bundle; worstPath = path; }
    }
    return { p, value: .65 * worst + .35 * total / replies.length, worst, worstState, worstReply, worstPath };
  }
  const byExposure = (a,b) => (a.exposed??0)-(b.exposed??0);
  const rank = rows => rows.sort((a,b) => byExposure(a.p,b.p) || b.value - a.value);
  function lineEvidence(path, firstBundle) {
    let before = root;
    const replayLine = [];
    const steps = path.map(after => {
      const bundle = before === root ? firstBundle : selectedPolicies.get(before);
      const actions = new Map([...bundle].map(([id,p]) => [id,p.orders]));
      replayLine.push(before.phase === 'movement' ? {phase:'movement', orders:[...actions.values()].flat()} :
        {phase:'reinforcement', placements:Object.fromEntries(actions)});
      const { events } = advance(before,actions,true);
      const bases = events.captures.filter(x => before.territories.get(x.territory).base);
      const cuts = events.cuts.filter(x => x.units);
      const contested = new Set([...bases,...cuts].map(x => x.territory));
      const held = new Set(), exits = [];
      if (before.phase === 'movement') {
        for (const [id,orders] of actions) for (const [from,to,units] of orders) {
          const target = inspect(before).cells.get(to);
          const end = after.territories.get(to);
          if (id !== us && target.owner === us && end.owner === us && (target.base || target.cut)) {
            held.add(to);
            contested.add(to);
          }
          if (id === us && after.territories.get(from).owner !== us && end.owner === us && end.units) {
            exits.push({from,to,unitsSent:units,finalArmiesAtDestination:end.units});
            contested.add(to);
          }
        }
      }
      const changes = events.captures.filter(x => x.from === us || x.to === us)
        .sort((x,y) => inspect(before).cells.get(y.territory).cut - inspect(before).cells.get(x.territory).cut);
      for (const x of changes.slice(0,3)) contested.add(x.territory);
      if (cuts.length) for (const x of events.captures) {
        if (inspect(before).cells.get(x.territory).cut) contested.add(x.territory);
      }
      const routes = [...actions].flatMap(([id,rows]) =>
        rows.filter(o => contested.has(before.phase === 'movement' ? o[1] : o[0])).map(order => ({player:id,order})));
      const step = { ...phaseLabel(before), ourOrders:actions.get(us), baseChanges:bases, cutArmies:cuts,
        defended:[...held], movesFromLostHoldings:exits,
        ourTerritoryChanges:changes.length,
        decisiveRoutes:routes, players:report(after) };
      before = after;
      return step;
    });
    for (let i = 0; i < steps.length - 1; i++) {
      if (steps[i].phase !== 'reinforcement') continue;
      const routes = steps[i+1].decisiveRoutes;
      steps[i].decisiveRoutes = Object.entries(replayLine[i].placements).flatMap(([id,orders]) =>
        orders.filter(([n]) => routes.some(r => r.player === id && r.order[0] === n))
          .map(order => ({player:id,order})));
    }
    return {steps,replayLine};
  }
  let witness, tacticalRows = [], tacticalReplies = [];
  const rankedRivals = new Map(), defenseComparisons = {};
  function commit(rows, replies, horizon, alreadyRanked = false) {
    const best = alreadyRanked ? rows[0] : rank(rows)[0], final = best.worstState;
    tacticalRows = rows.slice();
    tacticalReplies = replies;
    depthDone = horizon; jointReplies = replies.length; compared = rows.length;
    if (horizon === 1) rootCompared = Math.max(rootCompared,rows.length);
    const bundle = replace(best.worstReply,us,best.p);
    witness = {path:best.worstPath,bundle};
    const explicitKeys = new Set((spec.candidates ?? []).map(p => orderKey(p.orders)));
    result = { ...intro, recommended: describe(best.p), forecast: rivalsOnly(forecast), strongestTestedReply: rivalsOnly(best.worstReply),
      consequence: {remainingBases: final.counts.get(us).bases, remainingArmies: final.counts.get(us).armies},
      comparisons:rows.filter(x => explicitKeys.has(orderKey(x.p.orders))).map(x => ({
        ...describe(x.p), worstResult:report(x.worstState).find(p => p.player === us) })),
      alternatives: rows.slice(1,4).map(x => ({ label:x.p.label, orders:x.p.orders,
        worstResult:report(x.worstState).find(p => p.player === us) })) };
  }
  let reason = 'completed';
  try {
    const first = measure(fallback,[baseline],1);
    commit([first],[baseline],1);
    raids=baseRaids(root,inspect(root),spec,checked);
    const pool = rootCandidates(us,spec.candidates??[]);
    for (const id of root.ids.filter(id => id !== us && root.counts.get(id).bases)) {
      const seeded = spec.forecasts?.[id] ?? [];
      const rivalPool = rootCandidates(id,seeded);
      const scored = rivalPool.map(p => {
        const next = transition(root,replace(baseline,id,p));
        return { p, value:evaluate(next,inspect(next),id) };
      });
      rank(scored);
      rankedRivals.set(id,scored.map(r => r.p));
    }
    forecast = new Map(baseline);
    for (const [id,ranked] of rankedRivals) forecast.set(id,spec.forecasts?.[id]?.[0] ?? ranked[0]);
    const replies = [], seen = new Set();
    function addReply(bundle) {
      const key = JSON.stringify([...bundle].filter(([id]) => id !== us).map(([id,p]) => [id,orderKey(p.orders)]));
      if (!seen.has(key)) { seen.add(key); replies.push(bundle); }
    }
    addReply(forecast);
    const threatened = inspect(root).bases.filter(n => root.territories.get(n).owner === us);
    const atBase = (p,n) => p.targets.includes(n);
    for (const n of threatened) {
      const joint = new Map(forecast);
      for (const [id,ranked] of rankedRivals) {
        const assault = ranked.find(p => atBase(p,n));
        if (assault) { addReply(replace(forecast,id,assault)); joint.set(id,assault); }
      }
      addReply(joint);
    }
    for (const [id,ranked] of rankedRivals) {
      for (const p of [...(spec.forecasts?.[id] ?? []),...ranked.slice(0,width-1),baseline.get(id)]) {
        addReply(replace(forecast,id,p));
      }
    }
    addReply(baseline);
    // Commit only fully evaluated candidates facing identical rival replies.
    let rows = [];
    for (const p of pool) {
      rows.push(measure(p,replies,1));
      if (rows.length === 1 || rows.length % 4 === 0) commit(rows,replies,1);
    }
    commit(rows,replies,1);
    // Check whether a staging move pays off for the rival after the next public
    // reveal. Preserve the original forecasts as stress cases when its choice changes.
    if (depth > 1 && !(root.round === root.rounds && root.movement === root.moves)) {
      const refined = new Map(forecast);
      for (const [id,ranked] of rankedRivals) {
        if (spec.forecasts?.[id]?.length || ranked.length === 1) continue;
        const shortlist = ranked.filter((p,i) => i<width || (p.baseDefense && p.exposed===ranked[0].exposed));
        const reviewed = rank(shortlist.map(p => {
          const next = transition(root,replace(forecast,id,p));
          const later = next.counts.get(id).bases ? continueFrom(next) : next;
          return {p, value:.25*evaluate(next,inspect(next),id) + .75*evaluate(later,inspect(later),id)};
        }));
        if (showLine) defenseComparisons[id]=reviewed.filter(row=>row.p.baseDefense)
          .map(({p,value})=>({...describe(p), exposedBases:p.exposed, score:value}));
        refined.set(id,reviewed[0].p);
      }
      const before = replies.length;
      addReply(refined);
      if (replies.length > before) {
        const keep = new Set((spec.candidates ?? []).map(x => orderKey(x.orders)));
        const shortlisted = rows.filter((x,i) => i < width * 2 || keep.has(orderKey(x.p.orders)));
        rows = rank(shortlisted.map(x => measure(x.p,replies,1)));
      }
      forecast = refined;
      commit(rows,replies,1);
    }
    for (let h = 2; h <= depth; h++) {
      const best = rows[0], nearTie = rows.length > 1 && best.value - rows[1].value < 10;
      const exposed = threatened.some(n => inspect(root).cells.get(n).pressure > 0);
      if (root.phase === 'movement' && root.round === root.rounds && root.movement + h - 2 >= root.moves) break;
      const changed = best.worstState.counts.get(us);
      const cutsOrLosses = changed.bases !== root.counts.get(us).bases || changed.armies < root.counts.get(us).armies;
      const newPlacements = best.worstState.phase === 'reinforcement';
      if (root.phase !== 'reinforcement' && !nearTie && !exposed && !cutsOrLosses && !newPlacements) break;
      const explicit = new Set((spec.candidates ?? []).map(p => orderKey(p.orders)));
      const finalists = rows.filter((x,i) => i < width || explicit.has(orderKey(x.p.orders)));
      const deeper = finalists.map(x => measure(x.p,replies,h));
      rows = rank(deeper);
      commit(rows,replies,h);
    }
  } catch (err) {
    if (err !== stop) throw err;
    reason = 'time budget';
  }
  if (checkPayout) {
    deadline = endTime;
    const explicitPlacements = new Set(root.phase === 'reinforcement'
      ? (spec.candidates ?? []).map(p => orderKey(p.orders)) : []);
    const finalists = tacticalRows.filter((row, i) => i < 3 || explicitPlacements.has(orderKey(row.p.orders)));
    const suppliedReplies = forecastReplies(forecast,spec,us);
    const replies = root.phase === 'reinforcement'
      ? deploymentReplies(root,inspect(root),forecast,spec,finalists,us,suppliedReplies)
      : distinctReplies([...suppliedReplies,...finalists.map(row => row.worstReply),...tacticalReplies],us)
          .slice(0,Math.max(3,suppliedReplies.length));
    const completed = [];
    // Use one cheap, board-dependent policy per seat after the first reveal.
    // Keep the tactical search for contested decisions; do not branch at every movement.
    function throughPayout(candidate, reply) {
      let state = root;
      const cuts = new Map(root.ids.map(id => [id,{territories:0,armies:0}]));
      const replayLine = [];
      let phases = 0;
      while (state.phase !== 'finished' && state.round === root.round) {
        checked();
        const bundle = phases === 0 ? replace(reply,us,candidate) :
          new Map(state.ids.map(id => [id,usual(state,id)]));
        const orders = new Map([...bundle].map(([id,p]) => [id,p.orders]));
        if (showLine) replayLine.push(state.phase === 'movement' ?
          {phase:'movement',orders:[...orders.values()].flat()} :
          {phase:'reinforcement',placements:Object.fromEntries(orders)});
        const resolved = advance(state,orders,true);
        for (const cut of resolved.events.cuts) {
          const loss = cuts.get(cut.player);
          loss.territories++;
          loss.armies += cut.units;
        }
        state = resolved.state;
        transitions++;
        phases++;
      }
      const players = report(state);
      const rivalIncome = Math.max(0,...players.filter(p => p.player !== us).map(p => p.payout));
      // Price forecast supply losses at the same unit value used in evaluate().
      // At game end the actual victory condition takes precedence.
      const supplyCost = state.phase === 'finished' ? 0 : .5 * cuts.get(us).armies;
      const score = evaluate(state,inspect(state),us) - (state.counts.get(us).bases ? .8 * rivalIncome : 0) - supplyCost;
      return {score, evidence:{reply:rivalsOnly(reply), next:phaseLabel(state), phases, players,
        supplyLosses:Object.fromEntries(cuts), ...(showLine ? {replayLine} : {})}};
    }
    try {
      for (const row of finalists) {
        const projections = replies.map(reply => throughPayout(row.p,reply));
        const worst = projections.reduce((a,b) => a.score <= b.score ? a : b);
        const average = projections.reduce((sum,r) => sum+r.score,0) / projections.length;
        const roundScore = .65 * worst.score + .35 * average;
        completed.push({row, score:.4 * row.value + .6 * roundScore, projections,
          worst:projections.indexOf(worst)});
      }
    } catch (err) {
      if (err !== stop) throw err;
      reason = 'time budget';
    }
    if (completed.length) {
      completed.sort((a,b) => byExposure(a.row.p,b.row.p) || b.score - a.score);
      const tested = new Set(completed.map(c => c.row));
      commit([...completed.map(c => c.row), ...tacticalRows.filter(r => !tested.has(r))],
        tacticalReplies, depthDone, true);
    }
    const best = completed[0];
    result.payoutCheck = {
      status:best && completed.length === finalists.length ? 'complete' : 'time budget',
      candidatesTested:completed.length, worstScenario:best?.worst ?? null,
      scenarios:best?.projections.map(p => p.evidence) ?? [],
      comparisons:completed.map(c => ({candidate:c.row.p.label, orders:c.row.p.orders, worstScenario:c.worst,
        worstResult:c.projections[c.worst].evidence.players.find(p => p.player === us),
        outcomes:c.projections.map(({evidence}) => ({
          player:evidence.players.find(p => p.player === us), supplyLosses:evidence.supplyLosses[us],
          ...(showLine ? {replayLine:evidence.replayLine} : {})
        }))}))
    };
  }
  if (witness) {
    const {steps,replayLine} = lineEvidence(witness.path,witness.bundle);
    result.worstLine = steps;
    if (showLine) result.replayLine = replayLine;
    const turning = steps.find(x => x.baseChanges.some(c => c.from === us || c.to === us)) ??
      steps.find(x => x.cutArmies.some(c => c.player === us) || x.defended.length || x.movesFromLostHoldings.length) ??
      steps.find(x => x.ourTerritoryChanges) ??
      steps.find(x => x.baseChanges.length || x.cutArmies.length) ?? steps.at(-1);
    result.consequence.decisivePhase = phaseLabel(turning);
  }
  result.baseThreats = raids.filter(r => r.launch === r.origins[0]).map(r => ({
    base:r.base, defender:r.defender, attacker:r.attacker,
    approaches:r.origins.map(n => ({territory:n, movesToBase:r.steps.get(n)})),
    screeningTerritories:r.screens,
    supplyLinks:[...new Set(raids.filter(other => other.base === r.base && other.attacker === r.attacker)
      .map(other => other.gate).filter(Boolean))]
  }));
  if (showLine) result.baseDefenseComparisons=defenseComparisons;
  result.search = stats(reason);
  return result;
}

function run(command, args) {
  const started = performance.now();
  const names = command === 'plan' ? ['snapshot','loss-rate','player','scenario','depth','time-ms','width'] :
    ['snapshot','loss-rate','line'];
  const options = Object.fromEntries(names.map(n => [n,{ type:'string' }]));
  if (command === 'plan') options['show-line'] = {type:'boolean'};
  const {values,positionals} = parseArgs({args, options, allowPositionals:true});
  check(positionals.length === 1, 'Supply one match directory');
  const directory = positionals[0];
  const match = loadMatch(directory,values.snapshot);
  const override = values['loss-rate'];
  if (override !== undefined) check(override.trim() && Number(override) >= 0 && Number(override) <= 1, 'Invalid loss rate');
  const state = initial(match,override === undefined ? undefined : Number(override));
  if (command === 'simulate') {
    check(values.line, 'Supply --line FILE');
    return replay(state,readJson(path.resolve(directory,values.line)));
  }
  const player = ownerId(values.player ?? state.seat);
  check(state.ids.includes(player), 'Unknown planning seat');
  const depth = integer(values.depth ?? 3,'depth',1), ms = integer(values['time-ms'] ?? 1500,'time budget',1);
  check(depth <= 3 && ms <= 5000, 'Maximum depth is 3 and maximum search time is 5000 ms');
  const width = integer(values.width ?? 4,'search width',2);
  check(width <= 12, 'Maximum search width is 12');
  return plan(state,player,values.scenario ? readJson(path.resolve(directory,values.scenario)) : {},
    depth,ms,started,width,values['show-line'],values.depth === undefined);
}

// Review the exact order list, including edits to a previously ranked candidate.
function supplyReviewer(directory, snapshot, primary, spec) {
  const state = initial(loadMatch(directory,snapshot));
  const us = ownerId(state.seat);
  if (state.phase === 'finished' || !state.counts.get(us).bases) return () => ({losses:[]});
  const inspection = analyze(state);
  const forecast = new Map(state.ids.filter(id => id !== us && state.counts.get(id).bases).map(id => {
    const style = spec.styles?.[id] ?? 'balanced';
    return [id, primary?.[id] ?? spec.forecasts?.[id]?.[0] ??
      {label:style, orders:proposal(state,inspection,id,style,avoidList(state,spec,id))}];
  }));
  return require('./supply-review.cjs').reviewer(state, us, forecastReplies(forecast,spec,us),
    id => avoidList(state,spec,id), inspection, advance);
}

module.exports = { run, supplyReviewer };
