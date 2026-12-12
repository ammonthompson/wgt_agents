'use strict';

// Use the planner's simultaneous battle and supply resolution for every comparison.
// A placement forecast specifies deployments only. Test a separate, affordable
// attack on each exposed connector; never combine different players' armies.
function reviewer(root, us, replies, banned, inspection, advance) {
  const placing = root.phase === 'reinforcement';
  const cases = [];
  for (const reply of replies) {
    const actions = new Map([...reply].map(([id, plan]) => [id, plan.orders]));
    const forecast = Object.fromEntries([...reply].map(([id, plan]) => [id, plan.label]));
    if (!placing) {
      cases.push({forecast, actions});
      continue;
    }
    const deployed = advance(root, actions).state;
    for (const [gate, cell] of inspection.cells) {
      if (cell.owner !== us || (!cell.cut && !cell.base)) continue;
      for (const id of reply.keys()) {
        if (banned(id).has(gate)) continue;
        const raid = [];
        for (const from of cell.near) {
          const t = deployed.territories.get(from);
          if (t.owner === id && t.units) raid.push([from, gate, t.units]);
        }
        if (raid.length) cases.push({forecast, gate, actions, raid, attacker:id});
      }
    }
  }
  const forbidden = banned(us);
  const bases = [...root.territories].filter(([,t]) => t.base).map(([n]) => n);

  function resolve(orders) {
    const placements = new Map();
    return cases.map(c => {
      let before = root, actions = new Map(c.actions).set(us,orders);
      if (placing) {
        if (!placements.has(c.actions)) placements.set(c.actions,advance(root,actions).state);
        before = placements.get(c.actions);
        actions = new Map([[c.attacker,c.raid]]);
      }
      const {state, events} = advance(before,actions,true);
      const cuts = events.cuts.filter(t => t.player === us && t.units > 0);
      return {state, cuts, lost:cuts.reduce((n,t) => n+t.units,0)};
    });
  }

  // Only prefer a local change when it saves cut armies without costing a base,
  // surviving armies, land or plunder in ANY tested case. Compare rival outcomes
  // too: destroying their army or their last base can justify losing our stack.
  function dominates(after, before) {
    return after.some((a,i) => a.lost < before[i].lost) && after.every((a,i) => {
      const b = before[i];
      if (a.lost > b.lost) return false;
      for (const n of bases) {
        const beforeOwner = b.state.territories.get(n).owner;
        const afterOwner = a.state.territories.get(n).owner;
        if (beforeOwner !== afterOwner && (beforeOwner === us || (afterOwner !== us && afterOwner !== null))) return false;
      }
      for (const id of root.ids) {
        const sign = id === us ? 1 : -1;
        const x = a.state.counts.get(id), y = b.state.counts.get(id);
        if (['bases','territories','armies'].some(k => sign*(x[k]-y[k]) < 0) ||
            sign*(a.state.plunder.get(id)-b.state.plunder.get(id)) < 0) return false;
      }
      return true;
    });
  }

  function* alternatives(orders, outcomes) {
    for (const [i, outcome] of outcomes.entries()) {
      if (!outcome.lost) continue;
      const cut = new Set(outcome.cuts.map(t => t.territory));
      if (placing) {
        const {gate, raid} = cases[i];
        if (forbidden.has(gate)) continue;
        const allocation = new Map(orders);
        const defenders = root.territories.get(gate).units + (allocation.get(gate) ?? 0);
        let needed = raid.reduce((n,row) => n+row[2],0) - defenders;
        // Draw from deployments inside the pocket first, then other reserves.
        const donors = orders.filter(([n]) => n !== gate).sort(([a],[b]) => Number(cut.has(b))-Number(cut.has(a)));
        for (const [site, qty] of donors) {
          if (needed <= 0) break;
          const move = Math.min(needed,qty);
          allocation.set(site,qty-move);
          allocation.set(gate,(allocation.get(gate) ?? 0)+move);
          needed -= move;
        }
        if (needed === 0) yield [...allocation].filter(([,qty]) => qty);
        // If the link cannot hold, deploy the exposed reinforcements on a base.
        for (const base of bases.filter(n => root.territories.get(n).owner === us && !forbidden.has(n))) {
          const safe = new Map(orders);
          for (const [site, qty] of orders) {
            if (!cut.has(site)) continue;
            safe.delete(site);
            safe.set(base,(safe.get(base) ?? 0) + qty);
          }
          yield [...safe];
        }
        continue;
      }
      // Test whether staying on the lost link or supporting it from a neighbor
      // keeps the advance supplied, including pockets created by this move.
      const gates = new Set([...cut].flatMap(n => [...root.neighbors.get(n)])
        .filter(n => root.territories.get(n).owner === us && outcome.state.territories.get(n).owner !== us));
      for (const gate of gates) {
        const hold = orders.filter(([from]) => from !== gate);
        if (hold.length !== orders.length) yield hold;
        if (forbidden.has(gate)) continue;
        for (const from of root.neighbors.get(gate)) {
          const t = root.territories.get(from);
          if (t.owner === us && t.units) {
            yield [...hold.filter(([origin]) => origin !== from),[from,gate,t.units]];
          }
        }
      }
      // Keep the orders on unrelated fronts. Try holding or rerouting just the
      // contingent forecast to disappear, including defenders left behind.
      for (const [from,t] of root.territories) {
        if (t.owner !== us || !t.units) continue;
        const departures = orders.filter(row => row[0] === from);
        const endangered = departures.filter(row => cut.has(row[1]));
        if (!endangered.length && !cut.has(from)) continue;
        const held = t.units - departures.reduce((n,row) => n+row[2],0);
        function* redirect(retained, units) {
          if (!units) return;
          yield retained;
          for (const to of root.neighbors.get(from)) {
            if (forbidden.has(to) || cut.has(to)) continue;
            const existing = retained.find(row => row[0] === from && row[1] === to);
            yield [...retained.filter(row => row !== existing), [from,to,units+(existing?.[2] ?? 0)]];
          }
        }
        yield* redirect(orders.filter(row => !endangered.includes(row)),
          endangered.reduce((n,row) => n+row[2],0) + (cut.has(from) ? held : 0));
        for (const row of endangered) {
          const spare = Math.min(row[2],outcome.cuts.find(c => c.territory === row[1]).units);
          const retained = orders.filter(r => r !== row);
          if (row[2] > spare) retained.push([from,row[1],row[2]-spare]);
          yield* redirect(retained,spare);
        }
      }
    }
  }

  function describeLosses(outcomes) {
    return outcomes.flatMap((r,i) => r.lost ? [{
      forecast:cases[i].forecast, ...(placing ? {attack:cases[i].raid} : {}),
      armies:r.lost, cuts:r.cuts.map(({territory,units}) => [territory,units])
    }] : []);
  }

  return function review(orders) {
    let selected = orders, outcomes = resolve(orders);
    const losses = describeLosses(outcomes);
    // Each accepted revision strictly decreases total cut armies. Recheck the
    // whole bundle after every revision so simultaneous cuts cannot be double-counted.
    while (outcomes.some(r => r.lost)) {
      let best, bestTotal = Infinity, mostSurvivors = -1;
      const seen = new Set();
      for (const candidate of alternatives(selected,outcomes)) {
        const key = JSON.stringify(candidate);
        if (seen.has(key)) continue;
        seen.add(key);
        const trial = resolve(candidate);
        const total = trial.reduce((n,r) => n+r.lost,0);
        const survivors = trial.reduce((n,r) => n+r.state.counts.get(us).armies,0);
        if ((total < bestTotal || (total === bestTotal && survivors > mostSurvivors)) && dominates(trial,outcomes)) {
          best = {candidate, trial};
          bestTotal = total;
          mostSurvivors = survivors;
        }
      }
      if (!best) break;
      selected = best.candidate;
      outcomes = best.trial;
    }
    return {losses, ...(selected !== orders ? {alternative:selected, remainingLosses:describeLosses(outcomes)} : {})};
  };
}

module.exports = {reviewer};
