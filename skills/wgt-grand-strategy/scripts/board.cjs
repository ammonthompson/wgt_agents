/* Offline calculations on public WGT snapshots. Uses only Node built-ins. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function integer(value, label, minimum = Number.MIN_SAFE_INTEGER) {
  check(/^-?\d+$/.test(String(value)), label + ' must be an integer');
  const n = Number(value);
  check(Number.isSafeInteger(n) && n >= minimum, 'Invalid ' + label);
  return n;
}

function ownerId(value) {
  if (value === null || value === 0 || value === '0' || value === 'neutral') return null;
  check((typeof value === 'number' || typeof value === 'string') && String(value).length,
    'Missing owner ID');
  return String(value);
}

function loadMatch(directory, snapshot = 'board.json') {
  const map = readJson(path.join(directory, 'map.json'));
  const board = readJson(path.resolve(directory, snapshot));
  check(map.map && board.map === map.map, 'Map identity differs between board and map');
  const title = board.match ?? board.id;
  if (map.match && title) check(map.match === title, 'Snapshots belong to different matches');
  check(Array.isArray(map.connections) && Array.isArray(map.territories), 'Incomplete map');
  if (map.unknownAdjacency !== undefined) {
    check(Array.isArray(map.unknownAdjacency) && !map.unknownAdjacency.length,
      'Verify the unknown map connections before calculating');
  }
  const neighbors = new Map(map.territories.map(id => [id, new Set()]));
  check(neighbors.size === map.territories.length, 'Duplicate map territory');
  for (const [a, b] of map.connections) {
    check(neighbors.has(a) && neighbors.has(b) && a !== b, 'Invalid map connection');
    neighbors.get(a).add(b);
    neighbors.get(b).add(a);
  }
  const territories = new Map();
  for (const row of board.territories) {
    const id = row.id ?? row.name;
    check(neighbors.has(id) && !territories.has(id), 'Invalid board territory: ' + id);
    check(typeof row.base === 'boolean', 'Unknown base status: ' + id);
    territories.set(id, { owner: ownerId(row.owner), base: row.base, units: integer(row.units, id + ' units', 0) });
  }
  check(territories.size === neighbors.size, 'Board is missing territories');
  const seat = typeof board.seat === 'object' && board.seat ? board.seat.username : board.seat ?? board.ourSeat;
  const players = new Set([...territories.values()].map(t => t.owner));
  const roster = Array.isArray(board.players)
    ? board.players.map(p => p.seat ?? p.username)
    : Object.keys(board.players ?? board.totals ?? {});
  for (const id of roster) players.add(ownerId(id));
  if (seat != null) players.add(ownerId(seat));
  return { territories, neighbors, rules: board.rules ?? board.settings ?? {}, seat, players, board };
}

function distances(neighbors, sources, allowed, limit = Infinity) {
  const queue = [...sources];
  const steps = new Map(queue.map(id => [id, 0]));
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i];
    const nextStep = steps.get(from) + 1;
    if (nextStep > limit) continue;
    for (const to of neighbors.get(from)) {
      if (steps.has(to) || !allowed(from, to)) continue;
      steps.set(to, nextStep);
      queue.push(to);
    }
  }
  return steps;
}

function suppliedTerritories({ territories, neighbors }) {
  const bases = [...territories].filter(([, t]) => t.base && t.owner !== null).map(([id]) => id);
  return distances(neighbors, bases, (a, b) => territories.get(a).owner === territories.get(b).owner);
}

function reach(match, player, limit, baseFilter) {
  const { territories, neighbors } = match;
  if (baseFilter !== undefined) check(territories.get(baseFilter)?.base, 'Unknown supply base: ' + baseFilter);
  const supplied = suppliedTerritories(match);
  const results = [];
  for (const [base, t] of territories) {
    if (!t.base || t.owner === null || (baseFilter !== undefined && base !== baseFilter)) continue;
    const approaches = [];
    for (const [origin, steps] of distances(neighbors, [base], () => true, limit)) {
      const from = territories.get(origin);
      if (!supplied.has(origin) || from.owner === t.owner) continue;
      if (t.owner !== player && from.owner !== player) continue;
      approaches.push({ origin, owner: from.owner, steps, units: from.units });
    }
    if (approaches.length || baseFilter !== undefined) results.push({ base, owner: t.owner, approaches });
  }
  return results;
}

function addForce(forces, owner, units) {
  if (units > 0) forces.set(owner, (forces.get(owner) ?? 0) + units);
}

function battle(forces, rate) {
  const ranked = [...forces].sort((a, b) => b[1] - a[1]);
  const [winner, strength] = ranked[0];
  const runnerUp = ranked[1]?.[1] ?? 0;
  return { winner, units: strength - Math.round(rate * runnerUp), tie: strength === runnerUp };
}

// An order file supplies all candidate moves, including guessed rival orders.
// Resolve simultaneous crossings first, then the destination fights, then supply.
function applyOrders({ territories, neighbors }, orders, rate) {
  check(typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && rate <= 1,
    'A verified winner loss rate from 0 to 1 is required for orders');
  check(Array.isArray(orders), 'Orders must be an array of [origin, destination, units]');
  const traffic = new Map();
  const arrivals = new Map();
  const routes = new Map();
  for (const [id] of territories) {
    traffic.set(id, new Map());
    arrivals.set(id, new Map());
  }
  for (const order of orders) {
    check(Array.isArray(order) && order.length === 3, 'Malformed order');
    const [from, to, count] = order;
    const units = integer(count, 'moving units', 1);
    const t = territories.get(from);
    check(t && t.owner !== null && neighbors.get(from).has(to), 'Illegal move: ' + from + ' -> ' + to);
    check(t.units >= units, 'Overdrawn origin: ' + from);
    t.units -= units;
    addForce(traffic.get(from), to, units);
    const edge = [from, to].sort();
    routes.set(JSON.stringify(edge), edge);
  }
  for (const [a, b] of routes.values()) {
    const ab = traffic.get(a).get(b) ?? 0;
    const ba = traffic.get(b).get(a) ?? 0;
    const first = territories.get(a).owner;
    const second = territories.get(b).owner;
    if (ab && ba && first !== second) {
      const fight = battle(new Map([[first, ab], [second, ba]]), rate);
      if (!fight.tie) addForce(arrivals.get(fight.winner === first ? b : a), fight.winner, fight.units);
    } else {
      addForce(arrivals.get(b), first, ab);
      addForce(arrivals.get(a), second, ba);
    }
  }
  for (const [id, forces] of arrivals) {
    if (!forces.size) continue;
    const t = territories.get(id);
    addForce(forces, t.owner, t.units);
    const fight = battle(forces, rate);
    if (!fight.tie) t.owner = fight.winner;
    t.units = fight.tie ? 0 : fight.units;
  }
}

function supply(match, player, original) {
  const supplied = suppliedTerritories(match);
  const cut = [], gained = [], lost = [], bases = [];
  let held = 0, cutUnits = 0;
  for (const [id, t] of match.territories) {
    const keeps = t.owner === player && supplied.has(id);
    if (keeps) {
      held++;
      if (t.base) bases.push(id);
      if (original.get(id) !== player) gained.push(id);
    } else {
      if (original.get(id) === player) lost.push(id);
      if (t.owner === player) {
        cut.push(id);
        cutUnits += t.units;
      }
    }
  }
  return { owner: player, supplied: held, bases, gained, lost, cut, cutUnits };
}

function payout(territories, plunder) {
  return Math.max(0, Math.round(territories / 2) + plunder);
}

function run(args) {
  const [command, ...rest] = args;
  if (command === 'plan' || command === 'simulate') return require('./planner.cjs').run(command, rest);
  if (command === 'payout') {
    check(rest.length === 2, 'Usage: payout TERRITORIES NET_PLUNDER');
    const territories = integer(rest[0], 'territories', 0);
    const plunder = integer(rest[1], 'net plunder');
    return { territories, plunder, reinforcements: payout(territories, plunder) };
  }
  check(['reach', 'supply'].includes(command), 'Expected reach, supply or payout; see references/calculations.md');
  const keys = ['player', 'orders', 'loss-rate'];
  if (command === 'reach') keys.push('moves', 'base');
  const options = Object.fromEntries(keys.map(key => [key, { type: 'string' }]));
  const { values, positionals } = parseArgs({ args: rest, options, allowPositionals: true });
  check(positionals.length === 1, 'Supply the match folder containing board.json and map.json');
  const match = loadMatch(positionals[0]);
  const player = ownerId(values.player ?? match.seat);
  check(player !== null && match.players.has(player), 'Use a player ID from the board');
  const original = new Map([...match.territories].map(([id, t]) => [id, t.owner]));
  if (values.orders !== undefined) {
    if (values['loss-rate'] !== undefined) check(values['loss-rate'].trim(), 'Empty loss rate');
    const rate = values['loss-rate'] === undefined ? match.rules.lossRate : Number(values['loss-rate']);
    applyOrders(match, readJson(values.orders), rate);
  }
  if (command === 'reach') {
    const limit = integer(values.moves ?? match.rules.movements ?? match.rules.movementsPerRound, 'moves', 0);
    return reach(match, player, limit, values.base);
  }
  return supply(match, player, original);
}

module.exports = { loadMatch, readJson, check, integer, ownerId, applyOrders, suppliedTerritories, distances, payout };
if (require.main === module) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
