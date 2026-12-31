// -----------------------------------------------------------------------------
// src/app.js: the wiring of the SDK events, run against a fake Gladys
// (review r1, I3): every handler registered, getConfig() failing in
// `connected` then the recovery, `disconnected` and the shutdown stopping the
// loop and the pending try, the caches dropped on a configuration change, no
// read before the configuration, and no read out of its interval for a
// configuration saved again unchanged or a device renamed.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { ALERTS_PATH, alertsFeed, stopTimesPayload } from './helpers/fixtures.js';
import { refreshLoopRunning, stopRefreshLoop } from '../src/devices/refreshLoop.js';
import { clearPollSchedule, dueForRead } from '../src/devices/pollSchedule.js';
import { changedStates, clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings, recordReading, sharedReading } from '../src/devices/readings.js';
import {
  clearOutages,
  OUTAGE_AFTER_MS,
  outageOf,
  recordReadFailure,
} from '../src/devices/outage.js';
import { clearSceneMemory, publishSceneEvents } from '../src/scenes/triggers.js';
import { clearStopAlerts } from '../src/api/stopAlerts.js';
import { clearTransitousCache, clearTransitousPauses } from '../src/api/transitous.js';
import { clearSuggestions } from '../src/devices/suggestions.js';
import { ACTIONS } from '../src/devices/index.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { WIDGETS } from '../src/widgets/index.js';

const STOP_ID = 'transit-stop:5100';
const STOP_KEY = 'transit-stop:5100';
const RAW_CONFIG = { stops: '5100', nearby_stops: 0, language: 'fr' };
const silent = { info() {}, warn() {}, error() {}, debug() {} };

/** A fake Gladys that keeps the handlers the app registers. */
function wiredGladys({ getConfig } = {}) {
  const gladys = createFakeGladys();
  const handlers = { events: {}, actions: {}, sceneActions: {}, widgets: {} };
  Object.assign(gladys, {
    handlers,
    discovered: [],
    connects: 0,
    getConfigCalls: 0,
    onScanRequest: (fn) => (handlers.scan = fn),
    onPoll: (fn) => (handlers.poll = fn),
    onDeviceCreated: (fn) => (handlers.created = fn),
    onDeviceUpdated: (fn) => (handlers.updated = fn),
    onAction: (key, fn) => (handlers.actions[key] = fn),
    onSceneAction: (key, fn) => (handlers.sceneActions[key] = fn),
    onWidgetGet: (key, fn) => (handlers.widgets[key] = fn),
    onConfigUpdated: (fn) => (handlers.configUpdated = fn),
    on: (event, fn) => (handlers.events[event] = fn),
    handleShutdown: (fn) => (handlers.shutdown = fn),
    async connect() {
      gladys.connects += 1;
    },
    async getConfig() {
      gladys.getConfigCalls += 1;
      return getConfig ? getConfig(gladys.getConfigCalls) : RAW_CONFIG;
    },
    async publishDiscoveredDevices(devices) {
      gladys.discovered.push(devices);
    },
  });
  gladys.devices = [
    {
      external_id: STOP_ID,
      name: 'Arrêt',
      params: [
        { name: 'stop_code', value: '5100' },
        { name: 'routes', value: '' },
      ],
    },
  ];
  return gladys;
}

/** Timers that only fire when told. */
function manualTimers() {
  const pending = new Map();
  let next = 1;
  return {
    pending,
    setTimeout(fn, ms) {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    async fireAll() {
      const due = [...pending.values()];
      pending.clear();
      for (const { fn } of due) await fn();
    },
  };
}

function feeds() {
  return stubFetch({
    '/v5/stoptimes': () => stopTimesPayload(Date.now(), [{ minutes: 3.5 }]),
    [ALERTS_PATH]: () => alertsFeed(Date.now(), []),
  });
}
const boardReads = (calls) => calls.filter((call) => call.url.includes('/v5/stoptimes')).length;

/** Wait (bounded) for the background refresh the app starts. */
async function until(predicate, what) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearStopAlerts();
  clearTransitousCache();
  clearTransitousPauses();
  clearOutages();
  clearSuggestions();
});
afterEach(() => {
  stopRefreshLoop();
  restoreFetch();
});

test('every handler is registered, and start connects', async () => {
  const gladys = wiredGladys();
  createApp({ gladys, logger: silent, timers: manualTimers() }).start();
  assert.equal(gladys.connects, 1);
  const { handlers } = gladys;
  for (const name of ['scan', 'poll', 'created', 'updated', 'configUpdated', 'shutdown']) {
    assert.equal(typeof handlers[name], 'function', name);
  }
  assert.equal(typeof handlers.events.connected, 'function');
  assert.equal(typeof handlers.events.disconnected, 'function');
  assert.deepEqual(Object.keys(handlers.actions).sort(), Object.keys(ACTIONS).sort());
  assert.deepEqual(Object.keys(handlers.sceneActions).sort(), Object.keys(SCENE_ACTIONS).sort());
  assert.deepEqual(Object.keys(handlers.widgets).sort(), Object.keys(WIDGETS).sort());
});

test('`connected` reads the configuration, starts the loop and publishes', async () => {
  const gladys = wiredGladys();
  const calls = feeds();
  createApp({ gladys, logger: silent, timers: manualTimers() });
  await gladys.handlers.events.connected();
  assert.equal(gladys.getConfigCalls, 1);
  assert.equal(refreshLoopRunning(), true);
  assert.equal(gladys.discovered.length, 1);
  await until(() => boardReads(calls) === 1, 'the first read');
  assert.equal(gladys.connectionStatuses.at(-1).connected, true);

  // A reconnection (maybe another Gladys) publishes everything again.
  await until(() => gladys.published.length > 0, 'the first read published');
  const before = gladys.published.length;
  await gladys.handlers.events.connected();
  assert.deepEqual(
    changedStates([{ device_feature_external_id: `${STOP_ID}:departure_1`, state: 3 }]).length,
    1,
    'the state cache was dropped',
  );
  assert.ok(gladys.published.length >= before);
});

test('getConfig failing on `connected` is tried again, then the app starts', async () => {
  const gladys = wiredGladys({
    getConfig: (call) => {
      if (call === 1) throw new Error('busy');
      return RAW_CONFIG;
    },
  });
  const timers = manualTimers();
  const calls = feeds();
  createApp({ gladys, logger: silent, timers });
  await gladys.handlers.events.connected();
  assert.equal(gladys.discovered.length, 0);
  assert.match(gladys.connectionStatuses.at(-1).message.en, /Could not read the configuration/);
  assert.equal(gladys.connectionStatuses.at(-1).connected, false);
  assert.equal(timers.pending.size, 1);

  // Nothing read with the default configuration in the meantime.
  await gladys.handlers.poll({ external_id: STOP_ID });
  assert.equal(calls.length, 0);

  await timers.fireAll();
  assert.equal(gladys.getConfigCalls, 2);
  assert.equal(gladys.discovered.length, 1);
  await until(() => boardReads(calls) > 0, 'the first read');
  assert.equal(gladys.connectionStatuses.at(-1).connected, true);
});

test('`disconnected` stops the loop and cancels the pending getConfig try', async () => {
  const gladys = wiredGladys({
    getConfig: () => {
      throw new Error('busy');
    },
  });
  const timers = manualTimers();
  createApp({ gladys, logger: silent, timers });
  await gladys.handlers.events.connected();
  assert.equal(timers.pending.size, 1);
  gladys.handlers.events.disconnected();
  assert.equal(timers.pending.size, 0);
  assert.equal(gladys.getConfigCalls, 1);

  feeds();
  const ok = wiredGladys();
  createApp({ gladys: ok, logger: silent, timers: manualTimers() });
  await ok.handlers.events.connected();
  assert.equal(refreshLoopRunning(), true);
  ok.handlers.events.disconnected();
  assert.equal(refreshLoopRunning(), false);
});

test('the shutdown stops the loop and the pending getConfig try', async () => {
  const gladys = wiredGladys({
    getConfig: (call) => {
      if (call === 1) throw new Error('busy');
      return RAW_CONFIG;
    },
  });
  const timers = manualTimers();
  feeds();
  createApp({ gladys, logger: silent, timers });
  await gladys.handlers.events.connected();
  assert.equal(timers.pending.size, 1);
  await gladys.handlers.configUpdated(RAW_CONFIG);
  assert.equal(refreshLoopRunning(), true);
  await gladys.handlers.shutdown('SIGTERM');
  assert.equal(refreshLoopRunning(), false);
  assert.equal(timers.pending.size, 0);
});

test('after the shutdown, an outage no longer reports the status (M3)', async () => {
  const gladys = wiredGladys();
  feeds();
  createApp({ gladys, logger: silent, timers: manualTimers() });
  await gladys.handlers.events.connected();
  await settle();
  // Before: a device entering an outage reports the status line again.
  let count = gladys.connectionStatuses.length;
  for (const at of [0, 1, OUTAGE_AFTER_MS]) recordReadFailure('before', null, at);
  await settle();
  assert.equal(gladys.connectionStatuses.length, count + 1);
  await gladys.handlers.shutdown('SIGTERM');
  count = gladys.connectionStatuses.length;
  for (const at of [0, 1, OUTAGE_AFTER_MS]) recordReadFailure('after', null, at);
  await settle();
  assert.equal(gladys.connectionStatuses.length, count, 'nothing reported after the shutdown');
});

test('a changed configuration drops every cache and restarts the loop', async () => {
  const gladys = wiredGladys();
  const calls = feeds();
  createApp({ gladys, logger: silent, timers: manualTimers() });
  await gladys.handlers.configUpdated(RAW_CONFIG);
  await until(() => gladys.published.length > 0, 'the first read published');
  stopRefreshLoop();
  assert.equal(
    await sharedReading({ key: 'probe', read: async () => 'x' }, {}, { maxAgeMs: 1 }),
    'x',
  );
  const probe = { key: 'probe', read: async () => 'fresh' };
  recordReading('probe', 'old');
  recordReadFailure(STOP_KEY, null, 0);
  recordReadFailure(STOP_KEY, null, 1);
  recordReadFailure(STOP_KEY, null, OUTAGE_AFTER_MS);
  assert.equal(outageOf([STOP_KEY]).keys.length, 1);
  const reads = boardReads(calls);

  await gladys.handlers.configUpdated({ ...RAW_CONFIG, max_departures: 2 });
  assert.equal(refreshLoopRunning(), true, 'the loop runs again');
  assert.equal(outageOf([STOP_KEY]).keys.length, 0, 'outages forgotten');
  // The poll schedule was forgotten: the restarted loop read again.
  await until(() => boardReads(calls) > reads, 'the read after a change');
  // The state cache was dropped: the same value is published again.
  await until(
    () =>
      gladys.published.filter((entry) => entry.featureExternalId === `${STOP_ID}:departure_1`)
        .length >= 2,
    'the same countdown published again',
  );
  // The readings were dropped: a shared reading reads again.
  assert.equal(await sharedReading(probe, {}, { maxAgeMs: 3_600_000 }), 'fresh');
});

test('the configuration saved again unchanged reads nothing out of its interval', async () => {
  const gladys = wiredGladys();
  const calls = feeds();
  createApp({ gladys, logger: silent, timers: manualTimers() });
  await gladys.handlers.configUpdated(RAW_CONFIG);
  await until(() => gladys.published.length > 0, 'the first read published');
  const afterFirst = boardReads(calls);
  assert.equal(afterFirst, 1);
  await gladys.handlers.configUpdated(RAW_CONFIG);
  await gladys.handlers.configUpdated({ ...RAW_CONFIG });
  await settle();
  assert.equal(boardReads(calls), afterFirst);
  assert.equal(gladys.discovered.length, 3, 'still published, for the status line');
  assert.equal(dueForRead(STOP_KEY, 120_000), false, 'the schedule was kept');
});

test('onPoll reads a due device; a renamed device is not read, a created one is', async () => {
  const gladys = wiredGladys();
  const calls = feeds();
  createApp({ gladys, logger: silent, timers: manualTimers() });
  await gladys.handlers.events.connected();
  await until(() => gladys.published.length > 0, 'the first read published');
  stopRefreshLoop();
  const before = boardReads(calls);
  await gladys.handlers.poll({ external_id: STOP_ID });
  assert.equal(boardReads(calls), before, 'inside its interval');
  clearPollSchedule();
  await gladys.handlers.poll({ external_id: STOP_ID });
  assert.equal(boardReads(calls), before + 1, 'onPoll is wired');

  const published = gladys.published.length;
  await gladys.handlers.updated({ external_id: STOP_ID });
  assert.equal(boardReads(calls), before + 1);
  const statuses = gladys.connectionStatuses.length;
  await gladys.handlers.created({ external_id: STOP_ID });
  assert.equal(boardReads(calls), before + 2);
  assert.ok(gladys.published.length > published, 'the created device is published whole');
  assert.equal(gladys.connectionStatuses.length, statuses + 1, 'the status line is told');
});

test('a changed configuration forgets the readings, not the buses already announced', async () => {
  const gladys = wiredGladys();
  feeds();
  createApp({ gladys, logger: silent, timers: manualTimers() });
  await gladys.handlers.configUpdated(RAW_CONFIG);
  const blueprint = { key: 'stop', type: 'transit-stop', deviceExternalId: () => 'stop' };
  const events = [];
  const scenes = { publishSceneEvent: async (key, data) => events.push(data.threshold) };
  const read = (minutes) => {
    const time = Date.now() / 1000 + minutes * 60;
    return publishSceneEvents(scenes, blueprint, 'Stop', [
      { run: 'A', passage: 'A', route: '1', minutes, time },
    ]);
  };
  await read(6);
  await read(4);
  assert.deepEqual(events, ['5']);
  await read(6);
  await gladys.handlers.configUpdated({ ...RAW_CONFIG, max_departures: 2 });
  await read(2);
  assert.deepEqual(events, ['5'], 'nothing to compare the first reading with');
  await read(6);
  await read(4);
  assert.deepEqual(events, ['5']);
});
