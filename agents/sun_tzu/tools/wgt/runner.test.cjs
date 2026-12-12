'use strict';

const test = require('node:test'),
  a = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const {
  Match,
  normalize,
  read,
  save,
  validate
} = require('./match.cjs');
const {
  observe,
  submit,
  playwright,
  chromePath,
  movementReveal
} = require('./browser.cjs');
const {
  watch,
  interval
} = require('./watch.cjs');
const {
  report
} = require('./usage.cjs');
const {
  Driver
} = require('./wgt.cjs');
test('a second controller cannot own the same match and a separate stop wakes the owner', async t => {
  const {
    acquire,
    requestStop
  } = require('./wgt.cjs');
  const dir = temporary(t),
    match = new Match(dir, 'ipcTest');
  let stopped = false;
  const release = await acquire(match, () => {
    stopped = true;
  });
  t.after(release);
  await a.rejects(acquire(match, () => {}), /EADDRINUSE/);
  await requestStop(match.id, dir);
  a.equal(stopped, true);
});
function temporary(t) {
  const base = path.resolve(os.tmpdir()),
    dir = fs.mkdtempSync(path.join(base, 'wgt-suite-'));
  t.after(() => {
    a.equal(path.dirname(dir), base);
    a.match(path.basename(dir), /^wgt-suite-/);
    fs.rmSync(dir, {
      recursive: true,
      force: true
    });
  });
  return dir;
}
function fixture(phase = 'reinforcement') {
  const raw = {
    gameId: 'fixture_3',
    title: 'Practice',
    mapName: 'Five islands',
    viewerUsername: 'Blue',
    roundNumber: 1,
    phase,
    movementPhaseNumber: phase === 'movement' ? 1 : 0,
    settings: {
      roundLimit: 4,
      movementPhasesPerRound: 2,
      winnerLossMultiplier: .45
    },
    view: {
      mode: 'live'
    },
    reinforcementBudget: phase === 'reinforcement' ? 2 : null,
    players: ['Red', 'Blue', 'Gold'].map((username, i) => ({
      username,
      seat: i + 1,
      active: true,
      ordersSubmitted: false
    })),
    territories: ['A', 'B', 'C', 'D', 'E'].map((id, i) => ({
      id,
      ownerUsername: ['Red', 'Blue', 'Blue', null, 'Gold'][i],
      unitsHidden: false,
      hasSupplyBase: i === 0 || i === 1 || i === 4,
      totalUnits: phase === 'movement' ? [1, 1, 3, 0, 2][i] : 0,
      adjacentIds: [['B', 'E'], ['A', 'C'], ['B', 'D'], ['C', 'E'], ['A', 'D']][i]
    })),
    ownOrders: {
      reinforcements: [],
      moves: []
    }
  };
  const stats = Object.fromEntries(raw.players.map((p, i) => [p.username, {
    territories: i === 1 ? 2 : 1,
    armies: phase === 'movement' ? [1, 4, 2][i] : 0,
    bases: 1,
    plunder: 0,
    reinforcements: i === 1 ? 2 : 1
  }]));
  return {
    raw,
    stats
  };
}
test('public export preserves seat identities, neutrals, topology, asymmetric losses and budgets', t => {
  const {
      raw,
      stats
    } = fixture(),
    pos = normalize(raw, stats);
  a.equal(pos.board.territories.find(t => t.id === 'D').owner, null);
  a.equal(pos.board.rules.lossRate, .45);
  const m = new Match(temporary(t), raw.gameId);
  const d = m.prepare(pos, {});
  a.ok(d.choices.length);
  a.ok(d.brief.possibleCuts);
  validate(d.choices[0].orders, pos.board, pos.map);
  a.equal(m.prepare(pos, {}).version, d.version);
  a.throws(() => validate([['B', 99]], pos.board, pos.map));
  a.throws(() => normalize({
    ...raw,
    view: {
      mode: 'replay'
    }
  }, stats));
  a.throws(() => normalize(raw, {
    ...stats,
    Blue: {
      ...stats.Blue,
      territories: 8
    }
  }));
  const later = fixture('movement');
  m.ingest(normalize(later.raw, later.stats));
  a.throws(() => m.ingest(pos), /Stale/);
});
test('placement forecasts keep each rival alternative and each candidate outcome on its own board', t => {
  const {raw, stats} = fixture();
  for (const [player, base, staging] of [['Red','A','R'], ['Gold','E','G']]) {
    raw.territories.find(cell => cell.id === base).adjacentIds.push(staging);
    raw.territories.find(cell => cell.id === 'C').adjacentIds.push(staging);
    raw.territories.push({id:staging, ownerUsername:player, hasSupplyBase:false, unitsHidden:false,
      totalUnits:0, adjacentIds:[base,'C']});
    stats[player].territories++;
  }
  stats.Blue.reinforcements = raw.reinforcementBudget = 4;
  const candidate = (label, orders) => ({label, orders});
  const scenario = {
    forecasts: {
      1: [candidate('home', [['A',1]]), candidate('forward', [['R',1]])],
      3: [candidate('home', [['E',1]]), candidate('forward', [['G',1]])]
    },
    candidates: Array.from({length:5}, (_, back) =>
      candidate('reserve '+back, [['B',back],['C',4-back]].filter(row => row[1])))
  };
  const match = new Match(temporary(t),raw.gameId);
  const decision = match.prepare(normalize(raw,stats),scenario);
  const payout = decision.plan.payoutCheck;
  const branches = payout.scenarios.map(s => [s.reply[1].orders, s.reply[3].orders]);
  for (const [red,gold] of [['A','E'],['R','E'],['A','G'],['R','G']]) {
    a.ok(branches.some(([r,g]) => r[0][0] === red && g[0][0] === gold));
  }
  for (const c of scenario.candidates) {
    a.ok(payout.comparisons.some(item => JSON.stringify(item.orders) === JSON.stringify(c.orders)));
  }
  const planner = require(path.join(require('./match.cjs').skills,'planner.cjs'));
  const scenarioFile = match.file('test-scenario.json');
  save(scenarioFile,scenario);
  const traced = planner.run('plan',[match.dir,'--scenario',scenarioFile,'--time-ms','5000','--show-line']).payoutCheck;
  for (const comparison of traced.comparisons) {
    a.equal(comparison.outcomes.length,traced.scenarios.length);
    a.deepEqual(comparison.worstResult,comparison.outcomes[comparison.worstScenario].player);
    comparison.outcomes.forEach((outcome,index) => {
      const reply = traced.scenarios[index].reply;
      a.deepEqual(outcome.replayLine[0].placements,{1:reply[1].orders,2:comparison.orders,3:reply[3].orders});
      const file = match.file('test-line.json');
      save(file,outcome.replayLine);
      const replay = planner.run('simulate',[match.dir,'--line',file]);
      a.deepEqual(replay.phases[0].placements,outcome.replayLine[0].placements);
      a.deepEqual(replay.phases[1].orders,outcome.replayLine[1].orders);
      a.deepEqual(replay.phases.at(-1).players.find(row => row.player === '2'),outcome.player);
      const cuts = replay.phases.flatMap(phase => phase.cuts).filter(cut => cut.player === '2');
      a.deepEqual(outcome.supplyLosses,{territories:cuts.length,armies:cuts.reduce((n,cut) => n+cut.units,0)});
    });
  }
});
test('movement review saves a disconnected advance and respects a forecast where it gains land', t => {
  const {raw,stats} = fixture('movement');
  const cell = id => raw.territories.find(t => t.id === id);
  cell('A').adjacentIds.push('C');
  cell('C').adjacentIds.push('A');
  cell('C').totalUnits = 6;
  cell('A').totalUnits = 12;
  stats.Blue.armies = 7;
  stats.Red.armies = 12;
  const pos = normalize(raw,stats), match = new Match(temporary(t),raw.gameId);
  const risky = [['C','D',6]], candidate = {label:'advance',orders:risky};
  const primary = {label:'take connector',orders:[['A','C',12]]};
  const alternative = {label:'leave reserve',orders:[['A','C',8]]};
  const scenario = {candidates:[candidate], forecasts:{1:[primary,alternative],3:[{label:'hold',orders:[]}]}};
  const decision = match.prepare(pos,scenario);
  a.throws(() => match.freeze(pos,decision,risky), /Avoidable forecast supply loss/);
  a.equal(fs.existsSync(match.file(pos.key+'-intent.json')),false);
  const planner = require(path.join(require('./match.cjs').skills,'planner.cjs'));
  const review = planner.supplyReviewer(match.dir,pos.key+'-open.json',decision.plan.forecast,scenario);
  const result = review(risky);
  a.deepEqual(result.losses.map(r => [r.forecast[1],r.cuts]),
    [['take connector',[['D',6]]],['leave reserve',[['D',6]]]]);
  a.deepEqual(result.alternative,[['C','B',6]]);
  a.deepEqual(result.remainingLosses,[]);
  for (const choice of decision.choices) a.equal(review(choice.orders).alternative,undefined);
  match.freeze(pos,decision,result.alternative);
  a.deepEqual(read(match.file(pos.key+'-intent.json')).forecastSupplyLosses,[]);

  // Taking D gains land if Red holds. The forecast tradeoff remains visible.
  const holds = {label:'hold',orders:[]};
  const mixed = {...scenario,forecasts:{...scenario.forecasts,1:[holds,primary]}};
  const risk = planner.supplyReviewer(match.dir,pos.key+'-open.json',null,mixed)(risky);
  a.equal(risk.alternative,undefined);
  a.deepEqual(risk.losses.map(r => [r.forecast[1],r.armies]),[['take connector',6]]);
});
test('reinforcement review funds the connector against both legal deployment forecasts', t => {
  const {raw,stats} = fixture();
  const cell = id => raw.territories.find(t => t.id === id);
  cell('D').ownerUsername = 'Blue';
  cell('D').totalUnits = 4;
  cell('E').adjacentIds.push('G');
  cell('C').adjacentIds.push('G');
  raw.territories.push({id:'G',ownerUsername:'Gold',hasSupplyBase:false,unitsHidden:false,
    totalUnits:0,adjacentIds:['C','E']});
  stats.Blue.territories++;
  stats.Blue.armies = 4;
  stats.Blue.reinforcements = raw.reinforcementBudget = 8;
  stats.Gold.territories++;
  stats.Gold.reinforcements = 5;
  stats.Red.reinforcements = 0;
  const pos = normalize(raw,stats), match = new Match(temporary(t),raw.gameId);
  match.ingest(pos);
  const scenario = {forecasts:{3:[
    {label:'stage three',orders:[['E',2],['G',3]]}, {label:'stage five',orders:[['G',5]]}
  ]}};
  const planner = require(path.join(require('./match.cjs').skills,'planner.cjs'));
  const review = planner.supplyReviewer(match.dir,pos.key+'-open.json',null,scenario);
  const result = review([['D',8]]);
  a.deepEqual(result.losses.map(r => [r.attack,r.cuts]),
    [[[['G','C',3]],[['D',12]]],[[['G','C',5]],[['D',12]]]]);
  a.deepEqual(result.alternative,[['D',3],['C',5]]);
  a.deepEqual(review(result.alternative),{losses:[]});
  validate(result.alternative,pos.board,pos.map);
});
test('watcher keeps unchanged checks local, survives restart, wakes on inbox and aborts', async t => {
  const m = new Match(temporary(t), 'fixture_3'),
    s = {
      game: m.id,
      user: 'Blue',
      kind: 'waiting',
      phase: 'movement',
      round: 1,
      movement: 1,
      view: {
        mode: 'live'
      },
      key: 'r1-m1',
      unread: [],
      missing: []
    };
  const controller = new AbortController();
  let clock = 0,
    reads = 0;
  const delays = [];
  const opts = {
    now: () => clock,
    sleep: async ms => {
      delays.push(ms);
      clock += ms;
    }
  };
  const change = await watch(m, s, async () => ++reads === 7 ? {
    ...s,
    unread: ['Red']
  } : s, controller.signal, opts);
  a.equal(change.unread[0], 'Red');
  a.deepEqual(delays, [120000, 120000, 120000, 120000, 120000, 300000, 300000]);
  a.equal(read(m.file('wait.json')).checks, 7);
  const ready = await watch(m, s, async () => ({
    ...s,
    kind: 'orders'
  }), controller.signal, opts);
  a.equal(ready.kind, 'orders');
  a.equal(read(m.file('wait.json')).active, false);
  a.equal(interval(15), 1800000);
  let polled = false;
  const pending = watch(m, s, async () => {
    polled = true;
    return s;
  }, controller.signal);
  controller.abort();
  await a.rejects(pending);
  a.equal(polled, false);
});
test('fog keeps hidden units unknown and accepts a legal explicit plan', t => {
  const f = fixture('movement');
  f.raw.territories[0].unitsHidden = true;
  f.raw.territories[0].totalUnits = null;
  const p = normalize(f.raw, f.stats),
    m = new Match(temporary(t), f.raw.gameId);
  const d = m.prepare(p, {
    candidates: [{
      label: 'Advance to D',
      orders: [['C', 'D', 2]]
    }]
  });
  a.equal(p.board.territories[0].units, null);
  a.equal(d.plan.partial, true);
  a.equal(d.choices.length, 1);
  m.freeze(p, d, d.choices[0].orders);
});
test('usage report separates phases, deduplicates response IDs and avoids counting cache or reasoning twice', async t => {
  const dir = temporary(t),
    log = path.join(dir, 'rollout.jsonl'),
    ts = n => new Date(1700000000000 + n * 1000).toISOString();
  const u = {
    input_tokens: 100,
    cached_input_tokens: 90,
    output_tokens: 10,
    reasoning_output_tokens: 3,
    total_tokens: 110
  };
  const entries = [{
    type: 'session_meta',
    payload: {
      id: 'chat'
    }
  }, {
    type: 'turn_context',
    payload: {
      model: 'gpt-6.2-astra'
    }
  }, ...[1, 2, 3, 4].flatMap(n => [{
    timestamp: ts(n),
    type: 'token_usage_record',
    payload: {
      response_id: 'r' + (n === 4 ? 3 : n),
      usage: u
    }
  }, {
    timestamp: ts(n),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        last_token_usage: u,
        total_token_usage: {
          ...u,
          total_tokens: n * 110
        }
      }
    }
  }])];
  fs.writeFileSync(log, entries.map(e => JSON.stringify(e)).join('\n'));
  const events = [{
    session: 'chat',
    at: ts(2),
    type: 'phase',
    phase: 'r1-m1'
  }, {
    session: 'chat',
    at: ts(3),
    type: 'phase',
    phase: 'r1-m2'
  }];
  const r = await report({
    logs: [log],
    events,
    matchOnly: true
  });
  a.equal(r.totals.totalTokens, 220);
  a.equal(r.excluded.totalTokens, 110);
  a.equal(r.phases['r1-m1'].calls, 1);
  a.equal(r.phases['r1-m2'].calls, 1);
  a.equal(r.totals.output, 20);
  a.equal(r.totals.cachedInput, 180);
  fs.writeFileSync(log, entries.filter(e => e.type !== 'token_usage_record').map(e => JSON.stringify(e)).join('\n'));
  const l = await report({
    logs: [log],
    through: Date.parse(ts(3))
  });
  a.equal(l.totals.calls, 3);
});
// Isolated HTML reproduces the public WGT controls, including the open shadow roots.
async function installUI(page, fixture) {
  await page.setContent('<main-app></main-app>');
  await page.evaluate(({
    raw,
    stats
  }) => {
    const app = document.querySelector('main-app').attachShadow({
      mode: 'open'
    });
    app.innerHTML = '<game-left></game-left><game-main></game-main>';
    const left = app.querySelector('game-left').attachShadow({
        mode: 'open'
      }),
      main = app.querySelector('game-main').attachShadow({
        mode: 'open'
      });
    const html = (el, tag, props) => {
      const n = document.createElement(tag);
      Object.assign(n, props);
      el.append(n);
      return n;
    };
    const buttons = (el, name, fn) => html(el, 'button', {
      textContent: name,
      ariaLabel: name,
      onclick: fn
    });
    left.innerHTML = '<section aria-label="Match controls"><button id="review-action" hidden></button><button id="orders-action">Submit Orders</button></section>';
    main.innerHTML = '<button id="group-chat-button" aria-label="Group Chat">✉</button><div id="map"></div><div id="editor"></div>';
    for (const p of raw.players) {
      const row = html(left, 'div', {
        className: 'player-row'
      });
      html(row, 'span', {
        className: 'player-name',
        title: p.username,
        textContent: p.username
      });
      if (p.username !== raw.viewerUsername) html(row, 'button', {
        className: 'chat-envelope',
        ariaLabel: 'Message ' + p.username,
        textContent: '✉'
      });
      const stat = html(row, 'div', {
        className: 'player-stats'
      });
      for (const [k, field] of Object.entries({
        A: 'armies',
        T: 'territories',
        S: 'bases',
        P: 'plunder',
        R: 'reinforcements'
      })) html(stat, 'span', {
        textContent: k + ' ' + stats[p.username][field]
      });
    }
    const map = main.querySelector('#map'),
      editor = main.querySelector('#editor');
    const list = raw.phase === 'movement' ? raw.ownOrders.moves : raw.ownOrders.reinforcements;
    let source = null;
    const areas = new Map();
    window.calls = 0;
    function change(from, to, num) {
      const i = list.findIndex(v => to ? v.from === from && v.to === to : v.ter === from);
      if (i >= 0) list.splice(i, 1);
      if (num) list.push(to ? {
        from,
        to,
        num
      } : {
        ter: from,
        num
      });
    }
    function edit(from, to) {
      editor.replaceChildren();
      const box = html(editor, 'input', {
        ariaLabel: to ? 'Units moving from ' + from + ' to ' + to : 'Reinforcements for ' + from
      });
      box.onkeydown = e => {
        if (e.key === 'Enter') {
          change(from, to, Number(box.value));
          editor.replaceChildren();
          draw();
        }
      };
    }
    function draw() {
      map.replaceChildren();
      areas.clear();
      source = null;
      for (const t of raw.territories) {
        const n = buttons(map, t.id + ', territory', () => {
          if (raw.phase === 'reinforcement') {
            edit(t.id, null);
            return;
          }
          if (!source) {
            source = t.id;
            n.setAttribute('aria-pressed', 'true');
            return;
          }
          change(source, t.id, 1);
          edit(source, t.id);
        });
        areas.set(t.id, n);
      }
      for (const r of raw.ownOrders.moves) buttons(map, 'Move ' + r.num + ' unit' + (r.num === 1 ? '' : 's') + ' from ' + r.from + ' to ' + r.to, () => edit(r.from, r.to));
    }
    window.wgt = {
      getBoardState: () => structuredClone(raw)
    };
    window.fixture = {
      raw,
      main,
      left
    };
    draw();
    left.querySelector('#orders-action').onclick = () => {
      window.calls++;
      raw.players[1].ordersSubmitted = true;
      left.querySelector('#orders-action').textContent = 'Rescind Orders';
    };
  }, fixture);
}
test('browser runner resumes partial drafts, verifies quantities, rejects unread/stale state and submits exactly once', async t => {
  const browser = await playwright().chromium.launch({
    headless: true,
    executablePath: chromePath()
  });
  t.after(() => browser.close());
  for (const phase of ['reinforcement', 'movement']) {
    const page = await browser.newPage();
    const f = fixture(phase);
    const orders = phase === 'movement' ? [['C', 'D', 2], ['C', 'B', 1], ['B', 'A', 1]] : [['B', 1], ['C', 1]];
    if (phase === 'reinforcement') f.raw.ownOrders.reinforcements = [{
      ter: 'B',
      num: 2
    }];else f.raw.ownOrders.moves = [{
      from: 'C',
      to: 'B',
      num: 3
    }];
    await installUI(page, f);
    const s = await observe(page, true),
      pos = normalize(s.raw, s.stats),
      match = new Match(temporary(t), s.game, 'fixture-chat');
    const decision = match.prepare(pos, {}),
      signal = new AbortController().signal;
    await page.evaluate(() => window.fixture.main.querySelector('#group-chat-button').classList.add('unread'));
    await a.rejects(submit(page, match, pos, decision, orders, s, signal), /inboxes/);
    a.equal(await page.evaluate(() => window.calls), 0);
    await page.evaluate(() => window.fixture.main.querySelector('#group-chat-button').classList.remove('unread'));
    if (phase === 'reinforcement') {
      await a.rejects(submit(page,match,pos,decision,[['C',2]],s,signal), /Avoidable forecast supply loss/);
      a.equal(await page.evaluate(() => window.calls),0);
      a.deepEqual((await observe(page,true)).raw.ownOrders,s.raw.ownOrders);
      a.equal(fs.existsSync(match.file(pos.key+'-intent.json')),false);
    }
    if (phase === 'movement') {
      const dr = new Driver(page, match, undefined, () => {});
      await dr.next();
      await a.rejects(dr.command('pick wrong-version 1'), /version/);
      dr.cancel();
    }
    const result = await submit(page, match, pos, decision, orders, s, signal);
    a.equal(result.kind, 'waiting');
    a.equal(await page.evaluate(() => window.calls), 1);
    a.equal(read(match.file(pos.key + '-submission.json')).status, 'confirmed');
    await a.rejects(submit(page, match, pos, decision, orders, s, signal));
    a.equal(await page.evaluate(() => window.calls), 1);
    await page.close();
  }
});
test('crossing arrows use verified origin/destination and exclude the surviving winner arrow', async t => {
  const browser = await playwright().chromium.launch({
    executablePath: chromePath(),
    headless: true
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<button class="movement-arrow locked" role="button" aria-label="Move 2 units from A into an edge battle" data-movement-from="A" data-movement-to="B"></button><button class="movement-arrow locked" role="button" aria-label="Winner arrow: 1 surviving unit continue from the edge battle to B" data-movement-from="A" data-movement-to="B"></button>');
  const r = await movementReveal(page, {
    territories: [{
      id: 'A',
      owner: 1
    }, {
      id: 'B',
      owner: 2
    }]
  }, {
    forecast: {
      1: {}
    }
  });
  a.deepEqual(r, {
    '1': [['A', 'B', 2]]
  });
});
test('driver moves from verified placement through a review into the next decision without a model poll', async t => {
  const browser = await playwright().chromium.launch({
    headless: true,
    executablePath: chromePath()
  });
  t.after(() => browser.close());
  const page = await browser.newPage(),
    f = fixture();
  await installUI(page, f);
  const m = new Match(temporary(t), f.raw.gameId, 'test-chat'),
    events = [];
  const driver = new Driver(page, m, 20, e => events.push(e));
  t.after(() => driver.cancel());
  await driver.next();
  const first = events.at(-1);
  a.equal(first.phase, 'r1-reinforcement');
  a.equal(first.event, 'decision');
  const chosen = driver.decision.choices[0].orders;
  await driver.command('pick ' + first.version + ' 1');
  a.ok(events.some(e => e.event === 'confirmed'));
  a.equal(events.at(-1).event, 'waiting');
  await page.evaluate(orders => {
    const {
      raw,
      left
    } = window.fixture;
    const transition = () => {
      raw.view = {
        mode: 'live'
      };
      raw.players[1].ordersSubmitted = false;
      raw.phase = 'movement';
      raw.movementPhaseNumber = 1;
      raw.reinforcementBudget = null;
      raw.ownOrders = {
        reinforcements: [],
        moves: []
      };
      for (const [id, n] of [['A', 1], ['E', 1], ...orders]) raw.territories.find(t => t.id === id).totalUnits = n;
      for (const row of left.querySelectorAll('.player-row')) {
        const name = row.querySelector('.player-name').title;
        row.querySelector('.player-stats span').textContent = 'A ' + (name === 'Blue' ? 2 : 1);
      }
      left.querySelector('#orders-action').textContent = 'Submit Orders';
      left.querySelector('#review-action').hidden = true;
    };
    raw.view = {
      mode: 'reinforcement-review',
      roundNumber: 1
    };
    const button = left.querySelector('#review-action');
    button.hidden = false;
    button.textContent = 'Resolve Reinforcements';
    button.onclick = transition;
  }, chosen);
  for (let i = 0; i < 80 && !events.some(e => e.event === 'decision' && e.phase === 'r1-m1'); i++) await new Promise(r => setTimeout(r, 30));
  a.equal(events.at(-1).phase, 'r1-m1');
  a.equal(events.at(-1).event, 'decision');
  a.ok(fs.existsSync(m.file('r1-reinforcement-accuracy.json')));
  a.equal(read(m.file('r1-m1-open.json')).movement, 1);
  a.equal(await page.evaluate(() => window.calls), 1);
  await a.rejects(driver.command('pick ' + first.version + ' 1'), /version/);
});
