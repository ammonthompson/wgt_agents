'use strict';

const fs = require('node:fs');
const {
  setTimeout: sleep
} = require('node:timers/promises');
const {
  read,
  save,
  assert
} = require('./match.cjs');
const {
  token
} = require('./browser.cjs');
function interval(checks, override) {
  return override ?? (checks < 5 ? 120000 : checks < 10 ? 300000 : checks < 15 ? 600000 : 1800000);
}
function actionable(s) {
  if (!['waiting', 'waiting-setup'].includes(s.kind)) return true;
  return Boolean(s.unread?.length || s.missing?.length || s.canSubmit || /^Resolve (Movements|Reinforcements|Battles)/.test(s.review || ''));
}
async function watch(match, initial, observe, signal, options = {}) {
  const now = options.now || Date.now,
    wait = options.sleep || ((ms, s) => sleep(ms, undefined, {
      signal: s
    }));
  if (actionable(initial)) return initial;
  const signature = token(initial),
    file = match.file('wait.json');
  const previous = fs.existsSync(file) ? read(file) : null;
  let state = previous?.signature === signature && previous.active ? previous : {
    signature,
    active: true,
    checks: 0,
    next: now() + interval(0, options.interval)
  };
  if (options.interval !== undefined) assert(Number.isFinite(options.interval) && options.interval > 0, 'Invalid polling interval.');
  save(file, state);
  for (;;) {
    signal.throwIfAborted();
    await wait(Math.max(0, state.next - now()), signal);
    signal.throwIfAborted();
    const s = await observe();
    state.checks++;
    if (token(s) !== signature || actionable(s) || s.kind !== initial.kind) {
      const sameWait = token(s) === signature && s.kind === initial.kind;
      state = {
        ...state,
        active: sameWait,
        next: now() + interval(state.checks, options.interval)
      };
      save(file, state);
      return s;
    }
    state.next = now() + interval(state.checks, options.interval);
    save(file, state);
  }
}
module.exports = {
  watch,
  interval,
  actionable
};
