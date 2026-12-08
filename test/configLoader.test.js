// -----------------------------------------------------------------------------
// getConfig() failing in `connected`: retried, spaced, without end; the status
// says so; a disconnection or a newer connection cancels the pending retry.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIG_UNREADABLE,
  createConfigLoader,
  FIRST_RETRY_MS,
  MAX_RETRY_MS,
} from '../src/configLoader.js';

/** A fake timer queue: the tests run the pending timer by hand. */
function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      pending.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      const index = pending.indexOf(timer);
      if (index !== -1) pending.splice(index, 1);
    },
    async fire() {
      const timer = pending.shift();
      await timer.fn();
    },
  };
}

function fakeGladys(failures) {
  let calls = 0;
  return {
    statuses: [],
    get calls() {
      return calls;
    },
    async getConfig() {
      calls += 1;
      if (calls <= failures) throw new Error('HTTP 503');
      return { stops: '5100' };
    },
    async setConnectionStatus(ok, message) {
      this.statuses.push({ ok, message });
    },
  };
}

test('a failing getConfig is retried, spaced and growing, then the start goes on', async () => {
  const timers = fakeTimers();
  const gladys = fakeGladys(8);
  const received = [];
  const loader = createConfigLoader(gladys, {
    onConfig: async (raw) => received.push(raw),
    ...timers,
  });
  await loader.start();
  const delays = [];
  while (timers.pending.length > 0) {
    delays.push(timers.pending[0].ms);
    await timers.fire();
  }
  assert.equal(gladys.calls, 9);
  assert.deepEqual(delays.slice(0, 4), [
    FIRST_RETRY_MS,
    FIRST_RETRY_MS * 2,
    FIRST_RETRY_MS * 4,
    FIRST_RETRY_MS * 8,
  ]);
  assert.equal(Math.max(...delays), MAX_RETRY_MS);
  assert.deepEqual(gladys.statuses[0], { ok: false, message: CONFIG_UNREADABLE });
  assert.deepEqual(received, [{ stops: '5100' }]);
});

test('a disconnection cancels the pending retry; a reconnection starts over', async () => {
  const timers = fakeTimers();
  const gladys = fakeGladys(1);
  const received = [];
  const loader = createConfigLoader(gladys, {
    onConfig: async (raw) => received.push(raw),
    ...timers,
  });
  await loader.start();
  assert.equal(timers.pending.length, 1);
  loader.stop();
  assert.equal(timers.pending.length, 0);
  await loader.start();
  assert.equal(gladys.calls, 2);
  assert.deepEqual(received, [{ stops: '5100' }]);
});

test('an answer to an older connection is dropped', async () => {
  let release;
  const gladys = {
    getConfig: () => new Promise((resolve) => (release = resolve)),
    setConnectionStatus: async () => {},
  };
  const received = [];
  const loader = createConfigLoader(gladys, { onConfig: async (raw) => received.push(raw) });
  const first = loader.start();
  loader.stop();
  release({ stale: true });
  await first;
  assert.deepEqual(received, []);
});
