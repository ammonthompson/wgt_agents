'use strict';

const path = require('node:path');
const { check, integer, loadMatch, readJson } = require('./board.cjs');

function add(counts, key, quantity) {
  counts.set(key, (counts.get(key) ?? 0) + quantity);
}

function allocation(orders, match, seat, movement) {
  check(Array.isArray(orders), 'Expected a complete order list for seat ' + seat);
  const counts = new Map();
  const remaining = new Map();
  for (const [id, t] of match.territories) {
    if (t.owner === seat) remaining.set(id, t.units);
  }
  for (const order of orders) {
    check(Array.isArray(order) && order.length === (movement ? 3 : 2), 'Invalid order for seat ' + seat);
    const from = order[0];
    check(remaining.has(from), 'Seat ' + seat + ' does not own ' + from + ' on the opening board');
    const count = integer(order.at(-1), 'order quantity', 1);
    if (movement) {
      const to = order[1];
      check(from === to || match.neighbors.get(from).has(to), 'Illegal route from ' + from + ' to ' + to);
      const left = remaining.get(from) - count;
      check(left >= 0, 'Orders exceed starting armies at ' + from);
      remaining.set(from, left);
      add(counts, JSON.stringify([from, to]), count);
    } else {
      add(counts, from, count);
    }
  }
  if (movement) {
    for (const [id, left] of remaining) {
      if (left > 0) add(counts, JSON.stringify([id, id]), left);
    }
  }
  return counts;
}

function sum(counts) {
  return [...counts.values()].reduce((total, n) => total + n, 0);
}

function fraction(correct, total) {
  return { correct, total, percent: total ? Math.round(10000 * correct / total) / 100 : null };
}

function score(match, plan, reveal) {
  const { board } = match;
  const movement = board.phase === 'movement';
  check(movement || board.phase === 'reinforcement', 'Expected a reinforcement or movement opening board');
  for (const entry of [plan, reveal]) {
    check(entry.phase === board.phase && entry.round === board.round, 'Round or phase mismatch');
    if (movement) check(entry.movement === board.movement, 'Movement index mismatch');
    if (entry.match != null) check(entry.match === (board.match ?? board.id), 'Match mismatch');
  }
  check(String(plan.player) === String(match.seat), 'Plan belongs to a different seat');
  check(reveal.orders && typeof reveal.orders === 'object' && !Array.isArray(reveal.orders), 'Expected revealed orders by seat');
  const opponents = new Set([...match.territories.values()]
    .filter(t => t.base && t.owner !== null && t.owner !== String(match.seat)).map(t => t.owner));
  for (const seat of Object.keys(reveal.orders)) check(opponents.has(seat), 'Unexpected reveal seat ' + seat);

  const results = [];
  let correctTotal = 0, armyTotal = 0, scored = 0;
  for (const seat of opponents) {
    const forecast = plan.forecast?.[seat]?.orders;
    const actual = reveal.orders[seat];
    if (forecast == null || actual == null) {
      results.push({ seat, status: forecast == null ? 'missing primary forecast' : 'unavailable reveal' });
      continue;
    }
    const predicted = allocation(forecast, match, seat, movement);
    const observed = allocation(actual, match, seat, movement);
    const predictedTotal = sum(predicted), observedTotal = sum(observed);
    if (!movement) {
      const player = Array.isArray(board.players)
        ? board.players.find(p => String(p.seat ?? p.username) === seat)
        : (board.players ?? board.totals)?.[seat];
      if (player?.reinforcements != null) {
        const budget = integer(player.reinforcements, 'placement budget', 0);
        check(predictedTotal === budget && observedTotal === budget, 'Placements do not reconcile to the known budget for seat ' + seat);
      }
    }
    let correct = 0;
    let correctStays = 0;
    for (const [key, count] of predicted) {
      const matched = Math.min(count, observed.get(key) ?? 0);
      correct += matched;
      if (movement) {
        const [from, to] = JSON.parse(key);
        if (from === to) correctStays += matched;
      }
    }
    const total = Math.max(predictedTotal, observedTotal);
    const result = { seat, status: total ? 'scored' : 'no armies to score', ...fraction(correct, total) };
    if (movement) Object.assign(result, { correctStays, correctMoves: correct - correctStays });
    results.push(result);
    correctTotal += correct;
    armyTotal += total;
    if (total) scored++;
  }
  return { round: board.round, phase: board.phase, movement: movement ? board.movement : null,
    opponents: results, pooled: { ...fraction(correctTotal, armyTotal), scored, eligible: opponents.size } };
}

if (require.main === module) {
  try {
    const [dir, openingFile, planFile, revealFile] = process.argv.slice(2);
    check(process.argv.length === 6, 'Usage: node score-forecast.cjs MATCH OPENING.json PLAN.json REVEAL.json');
    const match = loadMatch(dir, openingFile);
    const report = score(match, readJson(path.resolve(dir, planFile)), readJson(path.resolve(dir, revealFile)));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
