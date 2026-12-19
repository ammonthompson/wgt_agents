'use strict';

const fs = require('node:fs'),
  path = require('node:path'),
  readline = require('node:readline'),
  {
    parseArgs
  } = require('node:util');
const {
  Match,
  read,
  save,
  assert,
  normalize,
  phaseKey,
  gameId,
  orderKey,
  digest
} = require('./match.cjs');
const {
  launch,
  lobby,
  observe,
  button,
  submit,
  rescind,
  advanced,
  draft,
  sameOrders,
  token,
  movementReveal,
  chromePath,
  profile
} = require('./browser.cjs');
const {
  watch,
  actionable
} = require('./watch.cjs');
const {
  usage
} = require('./usage.cjs');
const games = process.env.WGT_GAMES_DIR || path.join(require('node:os').homedir(), 'Documents', 'Codex', 'wgt', 'games');
const print = x => process.stdout.write(JSON.stringify(x) + '\n');
const help = 'Commands: login | play [lobby title or ID] [--session CHAT-ID] [--interval SECONDS] | stop GAME-ID | replay MATCH-DIR SNAPSHOT [--scenario FILE] | usage --match GAME-ID or --log CHAT-ID/JSONL [--through ISO] [--rates FILE]. In play: status, draft, plan [scenario JSON/path], detail, pick VERSION N, edit VERSION [rows], orders VERSION [rows], color N, position ID, inbox "name", say ["name","message"], rescind, stop.';
function safeSummary(s) {
  const {
    raw,
    stats,
    apiVersion,
    ...publicState
  } = s;
  return publicState;
}
function jsonOrFile(value) {
  const s = value.trim();
  return s.startsWith('{') || s.startsWith('[') ? JSON.parse(s) : read(path.resolve(s));
}
function revised(base, updates) {
  const rows = new Map(base.map(r => [orderKey(r), r]));
  for (const r of updates) {
    assert(Array.isArray(r) && Number.isSafeInteger(r.at(-1)) && r.at(-1) >= 0, 'Invalid amendment');
    if (r.at(-1) === 0) rows.delete(orderKey(r));else rows.set(orderKey(r), r);
  }
  return [...rows.values()];
}
class Driver {
  constructor(page, match, interval, out = print) {
    this.page = page;
    this.match = match;
    this.interval = interval;
    this.out = out;
    this.abort = new AbortController();
    this.observed = null;
    this.ended = false;
  }
  async state(full = false) {
    this.abort.signal.throwIfAborted();
    let s = await observe(this.page, full);
    // Synchronizing status or board is not permission to try the old UI.
    for (const ms of [100, 300, 700, 1500]) {
      if (s.kind !== 'disconnected') break;
      await require('node:timers/promises').setTimeout(ms, undefined, { signal: this.abort.signal });
      s = await observe(this.page, full);
    }
    assert(s.game === this.match.id, 'Match changed or board unavailable.');
    assert(!this.user || s.user === this.user, 'Viewer changed. Reconnect the assigned account.');
    this.user = s.user;
    return s;
  }
  mark(s) {
    const phase = s.view?.mode === 'movement-review' ? 'r' + s.view.roundNumber + '-m' + s.view.movementPhaseNumber : s.view?.mode === 'reinforcement-review' ? 'r' + s.view.roundNumber + '-reinforcement' : s.key;
    if (this.lastPhase !== phase) {
      this.match.event('phase', phase);
      this.lastPhase = phase;
    }
  }
  async next(scenario, initial) {
    this.decision = null;
    for (let i = 0; i < 7; i++) {
      const s = initial ?? await this.state(true);
      initial = undefined;
      this.observed = s;
      this.mark(s);
      this.reconcile(s);
      if (s.kind === 'ended') {
        this.ended = true;
        this.decision = null;
        save(this.match.file('result.json'), {
          at: new Date().toISOString(),
          result: s.result,
          phase: s.key
        });
        this.match.note('Match ended. Last displayed result: ' + s.result);
        this.out({
          event: 'ended',
          result: s.result,
          phase: s.key
        });
        return;
      }
      if (s.unread.length || s.missing.length && !['setup', 'waiting-setup'].includes(s.kind)) {
        this.decision = null;
        this.out({
          event: 'inbox',
          unread: s.unread,
          missing: s.missing,
          phase: s.key
        });
        return;
      }
      if (s.kind === 'review') {
        this.decision = null;
        const v = s.view;
        const known = ['Resolve Reinforcements', 'Resolve Movements', 'Resolve Battles & Supply', 'Resolve'];
        if (!known.includes(s.review)) {
          this.out({
            event: 'review',
            state: safeSummary(s)
          });
          return;
        }
        if (v.mode === 'movement-review' && v.stage === 'moves') {
          const key = 'r' + v.roundNumber + '-m' + v.movementPhaseNumber,
            opening = this.match.file(key + '-open.json'),
            plan = this.match.file(key + '-plan.json');
          if (fs.existsSync(opening) && fs.existsSync(plan) && !fs.existsSync(this.match.file(key + '-accuracy.json'))) {
            const intent = this.match.file(key + '-intent.json');
            const orders = await movementReveal(this.page, read(opening), read(plan), fs.existsSync(intent) ? read(intent) : null);
            this.match.score(key, orders);
          }
        }
        await button(this.page, s.review).click();
        initial = await this.waitChange(s);
        continue;
      }
      if (s.kind === 'waiting' || s.kind === 'waiting-setup') {
        this.decision = null;
        if (actionable(s)) {
          this.out({
            event: 'attention',
            state: safeSummary(s)
          });
          return;
        }
        this.out({
          event: 'waiting',
          phase: s.key,
          deadline: s.deadline,
          availableActions: s.availableActions
        });
        return this.startWatch(s);
      }
      if (s.kind !== 'orders') {
        this.out({
          event: s.kind,
          state: safeSummary(s)
        });
        return;
      }
      const pos = normalize(s.raw, s.stats);
      this.match.scorePlacement(pos);
      const file = this.match.file(pos.key + '-strategy.json');
      if (scenario !== undefined) save(file, scenario);
      const spec = scenario ?? (fs.existsSync(file) ? read(file) : {});
      const agreements = this.match.file('agreements.json');
      if (scenario?.avoid !== undefined) save(agreements, scenario.avoid);
      if (fs.existsSync(agreements)) spec.avoid = read(agreements);
      const decision = this.match.prepare(pos, spec);
      this.pos = pos;
      this.decision = decision;
      // Keep the planner cache independent of draft changes, but invalidate
      // outstanding runner commands on every new API version.
      if (s.apiVersion) decision.version = digest([decision.version, s.apiVersion]).slice(0, 20);
      this.out({
        event: 'decision',
        ...decision.brief,
        version: decision.version,
        deadline: s.deadline,
        availableActions: s.availableActions,
        transport: s.apiVersion ? 'api' : 'legacy'
      });
      return;
    }
    throw Error('Review did not return to a playable phase. Use status.');
  }
  reconcileRescind(s, pending) {
    const p = read(pending);
    if (s.game !== p.game || s.user !== p.user) return;
    if (advanced(s, p)) return fs.unlinkSync(pending);
    if (s.kind !== 'orders' || s.key !== p.key) return;
    const suffix = '.rescinded-' + Date.now();
    const file = this.match.file(p.key + '-submission.json');
    if (fs.existsSync(file)) fs.renameSync(file, file + suffix);
    for (const label of ['intent', 'plan']) {
      const f = this.match.file(p.key + '-' + label + '.json');
      if (fs.existsSync(f)) fs.copyFileSync(f, f + suffix);
    }
    this.match.event('rescinded', p.key);
    fs.unlinkSync(pending);
  }
  reconcile(s) {
    const rescinding = this.match.file('rescind-pending.json');
    if (fs.existsSync(rescinding)) this.reconcileRescind(s, rescinding);
    const attempt = this.match.file('pending.json');
    if (!fs.existsSync(attempt)) return;
    const p = read(attempt),
      f = this.match.file(p.key + '-submission.json');
    if (!fs.existsSync(f)) return;
    const record = read(f);
    if (record.status === 'confirmed') {
      fs.unlinkSync(attempt);
      return;
    }
    if (s.user !== p.user || s.game !== p.game) return;
    if (advanced(s, p) || s.kind === 'waiting' && s.key === p.key) {
      save(f, {
        ...record,
        status: 'confirmed',
        after: s.kind,
        recovered: true
      });
      this.match.event('submitted', p.key, {
        recovered: true
      });
      this.match.note(p.key + ' submission reconciled from the public match state.');
      fs.unlinkSync(attempt);
    }
  }
  async waitChange(before) {
    for (let i = 0; i < 30; i++) {
      const after = await this.state(true);
      if (token(after) !== token(before) || after.kind !== before.kind || after.review !== before.review) return after;
      await require('node:timers/promises').setTimeout(125, undefined, {
        signal: this.abort.signal
      });
    }
    throw Error('Control was used, but the page has not confirmed the transition. Use status before retrying.');
  }
  async recover() {
    const file = this.match.file('pending.json');
    assert(fs.existsSync(file), 'There is no unconfirmed submission.');
    const pending = read(file);
    const statusFile = this.match.file(pending.key + '-submission.json');
    const state = await this.state(true);
    this.reconcile(state);
    if (!fs.existsSync(file)) return this.next(undefined, state);
    assert(state.kind === 'orders' && state.key === pending.key && state.user === pending.user, 'Submission is still ambiguous. No retry issued.');
    const intent = read(this.match.file(pending.key + '-intent.json'));
    if (state.apiVersion) {
      assert(state.canSubmit && !state.unread.length && !state.missing.length &&
        normalize(state.raw, state.stats).fingerprint === intent.fingerprint &&
        sameOrders(intent.orders, draft(state)) && !read(statusFile).outcome,
        'Cannot verify an editable, unsubmitted copy of the original draft. No retry issued.');
      fs.renameSync(statusFile, statusFile + '.unconfirmed-' + Date.now());
      fs.unlinkSync(file);
      this.match.event('editable-after-recheck', state.key);
      return this.next(undefined, state);
    }
    const fresh = await this.page.context().newPage();
    try {
      await fresh.goto('https://wargametheory.com/', {waitUntil:'domcontentloaded'});
      const sameMatch = await lobby(fresh, this.match.id);
      await sameMatch.open();
      const independent = await observe(fresh, true);
      this.reconcile(independent);
      if (fs.existsSync(file)) {
        assert(independent.kind === 'orders' && token(independent) === token(state) &&
          normalize(independent.raw, independent.stats).fingerprint === intent.fingerprint &&
          !independent.unread.length && !independent.missing.length,
          'Fresh public state did not confirm the original phase is editable.');
        this.abort.signal.throwIfAborted();
        fs.renameSync(statusFile, statusFile + '.unconfirmed-' + Date.now());
        fs.unlinkSync(file);
        this.match.event('editable-after-reconnect', state.key);
      }
    } finally {
      await fresh.close();
    }
    return this.next();
  }
  startWatch(s) {
    if (this.watcher) this.watcher.abort();
    const owner = new AbortController();
    this.watcher = owner;
    watch(this.match, s, () => this.state(), AbortSignal.any([owner.signal, this.abort.signal]), {
      interval: this.interval
    }).then(after => {
      if (this.watcher === owner && !this.abort.signal.aborted) {
        this.enqueue(() => this.next(undefined, after.kind === 'orders' ? undefined : after));
      }
    }).catch(e => {
      if (!owner.signal.aborted && !this.abort.signal.aborted) this.out({
        event: 'error',
        message: e.message,
        code: e.code,
        state: e.state
      });
    });
  }
  enqueue(fn) {
    this.queue = (this.queue || Promise.resolve()).then(() => {
      this.abort.signal.throwIfAborted();
      return fn();
    }).catch(e => {
      if (!this.abort.signal.aborted) this.out({
        event: 'error',
        message: e.message,
        code: e.code,
        state: e.state
      });
    });
    return this.queue;
  }
  async chat(who, text) {
    const s = await this.state(true);
    assert(who === 'Group Chat' || s.raw.players.some(p => p.username === who && p.username !== s.user), 'Unknown recipient.');
    const target = who === 'Group Chat' ? this.page.locator('#group-chat-button') : button(this.page, s.unread.includes(who) ? 'New message from ' + who : 'Message ' + who);
    await target.click();
    const dialog = this.page.getByRole('dialog', {
      name: who,
      exact: true
    });
    await dialog.waitFor();
    try {
      if (text !== undefined) {
        assert(typeof text === 'string' && text.trim(), 'Empty message.');
        await dialog.getByRole('textbox', {
          name: 'Message',
          exact: true
        }).fill(text);
        this.abort.signal.throwIfAborted();
        await dialog.getByRole('button', {
          name: 'Send',
          exact: true
        }).click();
        this.out({
          event: 'send-attempted',
          recipient: who
        });
      } else this.out({
        event: 'inbox-history',
        recipient: who,
        history: (await dialog.getByRole('region', {
          name: 'Conversation history'
        }).innerText()).slice(-5000)
      });
    } finally {
      if (!this.ended && (await dialog.isVisible())) await dialog.getByRole('button', {
        name: 'Close chat'
      }).click();
    }
  }
  async command(line) {
    const [, name, rest = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(line.trim()) || [];
    if (!name) return;
    if (this.ended) {
      assert(name === 'say', 'Match ended. Use stop.');
      assert(!this.farewell, 'Farewell already attempted.');
      const [to, text] = JSON.parse(rest);
      assert(to === 'Group Chat', 'Use Group Chat for the final farewell.');
      this.farewell = true;
      this.match.note('Final Group Chat farewell attempt recorded: ' + text);
      await this.chat(to, text);
      return;
    }
    if (name === 'status' || name === 'draft') {
      const state = await this.state(name === 'draft');
      this.reconcile(state);
      if (state.kind === 'waiting') this.observed = state;
      this.out({
        event: name,
        ...safeSummary(state),
        ...(name === 'draft' && { ownOrders: state.raw.ownOrders })
      });
      return;
    }
    if (this.watcher) {
      this.watcher.abort();
      this.watcher = null;
    }
    if (name === 'plan' || name === 'next') {
      return this.next(rest ? jsonOrFile(rest) : undefined);
    }
    if (name === 'recover') return this.recover();
    if (name === 'detail') {
      assert(this.decision, 'Prepare a phase first.');
      this.out({
        choices: this.decision.choices,
        forecast: this.decision.plan.forecast
      });
      return;
    }
    if (name === 'inbox') {
      this.decision = null;
      return this.chat(rest.startsWith('"') ? JSON.parse(rest) : rest);
    }
    if (name === 'say') {
      this.decision = null;
      const [who, text] = JSON.parse(rest);
      return this.chat(who, text);
    }
    if (name === 'color' || name === 'position') {
      const s = await this.state();
      assert(s.kind === 'setup', 'Setup choice is unavailable.');
      if (name === 'color') {
        const c = s.colors.find(v => v.name === 'Choose color ' + rest);
        assert(c, 'Unavailable color');
        await button(this.page, c.name).click();
      } else {
        const c = s.positions.find(v => v.id === rest);
        assert(c, 'Unavailable position');
        await this.page.locator('.character-option').filter({
          hasText: c.name.split('\n')[0]
        }).click();
        await button(this.page, 'Select This Position').click();
      }
      return this.next(undefined, await this.waitChange(s));
    }
    if (name === 'rescind') {
      const s = await this.state();
      assert(this.observed?.kind === 'waiting' && token(s) === token(this.observed) &&
        s.apiVersion === this.observed.apiVersion, 'Submission changed. Check status before rescinding.');
      assert(s.canRescind, 'Orders are locked or already editable.');
      this.reconcile(s);
      const pending = this.match.file('rescind-pending.json');
      save(pending, { game: s.game, user: s.user, key: s.key, round: s.round, movement: s.movement });
      this.observed = null;
      const open = await rescind(this.page, s, this.abort.signal).catch(error => {
        if (error.code && error.code !== 'unknown') fs.unlinkSync(pending);
        throw error;
      });
      return this.next(undefined, open);
    }
    assert(['pick', 'orders', 'edit'].includes(name), 'Unknown command. ' + help);
    const split = rest.indexOf(' '),
      version = rest.slice(0, split),
      arg = rest.slice(split + 1);
    assert(split > 0 && this.decision?.version === version, 'Decision version changed. Use plan.');
    const orders = name === 'pick' ? this.decision.choices[Number(arg) - 1]?.orders : name === 'edit' ? revised(this.decision.choices[0]?.orders || [], jsonOrFile(arg)) : jsonOrFile(arg);
    assert(Array.isArray(orders), 'Unknown plan choice.');
    const decision = this.decision;
    this.decision = null;
    const after = await submit(this.page, this.match, this.pos, decision, orders, this.observed, this.abort.signal);
    this.out({
      event: 'confirmed',
      phase: this.pos.key,
      orders: orders.length
    });
    return this.next(undefined, after);
  }
  cancel() {
    this.abort.abort();
    this.watcher?.abort();
  }
}
function socketName(dir) {
  const label = 'wgt-' + digest(path.resolve(dir)).slice(0, 28);
  if (process.platform === 'win32') return '\\\\.\\pipe\\' + label;
  if (process.platform === 'linux') return '\0' + label;
  return path.join(require('node:os').tmpdir(), label + '.sock');
}
async function acquire(match, stop) {
  const server = require('node:net').createServer(socket => {
    socket.setTimeout(2000, () => socket.destroy());
    socket.setEncoding('utf8');
    let message = '';
    socket.on('error', () => {});
    socket.on('data', data => {
      message += data;
      if (message === 'stop\n') {
        socket.end('stopping\n');
        stop();
      } else if (!'stop\n'.startsWith(message)) socket.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({
      path: socketName(match.dir),
      readableAll: false,
      writableAll: false
    }, resolve);
  });
  return () => server.close();
}
function requestStop(id, base = games) {
  const dir = path.join(base, gameId(id), 'runner');
  return new Promise((resolve, reject) => {
    const socket = require('node:net').connect(socketName(dir));
    socket.setEncoding('utf8');
    let reply = '';
    socket.once('connect', () => socket.write('stop\n'));
    socket.on('data', data => reply += data);
    socket.once('error', reject);
    socket.once('end', () => reply.trim() === 'stopping' ? resolve() : reject(Error('Stop was not confirmed.')));
  });
}
async function play(title, options) {
  const interval = options.interval === undefined ? undefined : Number(options.interval) * 1000;
  assert(interval === undefined || Number.isFinite(interval) && interval > 0, 'Interval must be positive seconds.');
  const {
    context,
    page
  } = await launch();
  let match,
    release,
    driver,
    reader,
    finish,
    closed = false;
  const done = new Promise(resolve => {
    finish = resolve;
  });
  async function close() {
    if (closed) return;
    closed = true;
    driver?.cancel();
    reader?.close();
    try {
      await context.close();
    } finally {
      finish();
    }
  }
  const end = () => close().catch(e => {
    process.exitCode = 1;
    console.error(e.message);
  });
  process.once('SIGINT', end);
  process.once('SIGTERM', end);
  try {
    const game = await lobby(page, title);
    match = new Match(games, game.id, options.session || process.env.CODEX_THREAD_ID);
    const handoff = path.join(match.home, 'current.md');
    if (fs.existsSync(handoff) && /(?:official(?:ly)? (?:eliminated|defeated|resigned)|match (?:complete[.!]|ended\.)|play and monitoring ended|user reported.{0,25}won)/i.test(fs.readFileSync(handoff, 'utf8').split('\n').slice(-5).join('\n'))) {
      throw Error('The saved handoff records a closed match. ' + handoff);
    }
    release = await acquire(match, end);
    match.event('start', 'setup');
    await game.open();
    driver = new Driver(page, match, interval);
    reader = readline.createInterface({
      input: process.stdin,
      terminal: false
    });
    reader.on('line', line => {
      if (line.trim() === 'stop') {
        end();
        return;
      }
      driver.enqueue(() => driver.command(line));
    });
    reader.on('close', end);
    context.on('close', end);
    print({
      event: 'opened',
      game: game.id,
      title: game.title,
      session: match.session
    });
    await driver.enqueue(() => driver.next());
    await done;
  } finally {
    driver?.cancel();
    reader?.close();
    await context.close().catch(() => {});
    if (release) {
      try {
        match.event('end', driver?.lastPhase || 'setup');
        save(match.file('wait.json'), {
          active: false,
          reason: 'runner stopped'
        });
        match.note('Runner stopped at ' + (driver?.lastPhase || 'setup') + '. No polling is active.');
        if (match.session) {
          try {
            const r = await usage({
              match: match.id
            }, games);
            save(match.file('usage.json'), r);
            print({
              event: 'usage',
              file: match.file('usage.json'),
              calls: r.totals.calls
            });
          } catch (e) {
            print({
              event: 'usage-unavailable',
              message: e.message
            });
          }
        }
      } finally {
        release();
      }
    }
    process.removeListener('SIGINT', end);
    process.removeListener('SIGTERM', end);
  }
}
async function main(argv) {
  const {
    values,
    positionals
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: Object.fromEntries(['log', 'session', 'through', 'rates', 'match', 'interval', 'scenario'].map(n => [n, {
      type: 'string'
    }]))
  });
  const [cmd, arg, snapshot] = positionals;
  if (cmd === 'usage') return print(await usage(values, games));
  if (cmd === 'play') return play(arg, values);
  if (cmd === 'stop') {
    await requestStop(arg);
    return print({
      event: 'stopping',
      game: arg
    });
  }
  if (cmd === 'login') {
    const exe = chromePath();
    assert(exe, 'Set WGT_BROWSER to the Chrome or Edge executable.');
    const cp = require('node:child_process').spawn(exe, ['--user-data-dir=' + profile(), 'https://wargametheory.com/'], {
      stdio: 'ignore',
      detached: true
    });
    cp.unref();
    console.log('Sign in to WGT in the opened browser, then close that browser before play.');
    return;
  }
  if (cmd === 'replay') {
    assert(arg && snapshot, 'Supply match folder and snapshot file.');
    const dir = path.resolve(arg),
      file = path.resolve(dir, snapshot);
    const b = read(file),
      map = read(path.join(dir, 'map.json')),
      temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wgt-replay-'));
    try {
      const m = new Match(temp, 'offline');
      b.match = 'offline';
      map.match = 'offline';
      const pos = {
        board: b,
        map,
        key: phaseKey(b),
        seatName: b.players.find(p => String(p.seat) === String(b.seat))?.name,
        fingerprint: require('./match.cjs').digest({
          map,
          board: b
        })
      };
      print(m.prepare(pos, values.scenario ? read(path.resolve(dir, values.scenario)) : {}).brief);
    } finally {
      assert(path.dirname(path.resolve(temp)) === path.resolve(require('node:os').tmpdir()) && path.basename(temp).startsWith('wgt-replay-'), 'Unexpected replay directory.');
      fs.rmSync(temp, {
        recursive: true,
        force: true
      });
    }
    return;
  }
  if (!cmd || cmd === 'help') return console.log(help);
  throw Error(help);
}
if (require.main === module) main(process.argv.slice(2)).catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
module.exports = {
  Driver,
  main,
  revised,
  acquire,
  requestStop
};
