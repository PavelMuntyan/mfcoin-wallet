import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { installBackgroundLock, BACKGROUND_LOCK_MS } = require(join(process.env.MFC_TEST_BUILD, 'background-lock.cjs'));

function harness() {
  const h = { time: 0, isHidden: false, locks: 0, timers: [], listener: undefined };
  installBackgroundLock({
    now: () => h.time,
    hidden: () => h.isHidden,
    onVisibilityChange: run => { h.listener = run; },
    schedule: (run, ms) => { const t = { run, ms, cancelled: false }; h.timers.push(t); return () => { t.cancelled = true; }; },
    lock: () => { h.locks += 1; }
  });
  h.go = (hidden, at) => { h.isHidden = hidden; h.time = at; h.listener(); };
  return h;
}

test('D-09: a short switch away keeps the wallet open', () => {
  const h = harness();
  h.go(true, 0);
  h.go(false, BACKGROUND_LOCK_MS - 1);
  assert.equal(h.locks, 0);
  assert.equal(h.timers[0].cancelled, true);
});

test('D-09: a minute in the background locks the wallet', () => {
  const h = harness();
  h.go(true, 0);
  assert.equal(h.timers[0].ms, 60_000);
  h.go(false, BACKGROUND_LOCK_MS);
  assert.equal(h.locks, 1);
  const g = harness();
  g.go(true, 0);
  g.timers[0].run();
  assert.equal(g.locks, 1);
});
