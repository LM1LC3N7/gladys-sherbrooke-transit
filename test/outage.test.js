// -----------------------------------------------------------------------------
// What a stop shows when a source goes wrong (review r1, I1, I2, I5, M1, M2,
// M3, M5, M6; review r2, I6, M8, M2', M3'): an empty Transitous board whose
// probe at noon of the next service day is empty too is an error, a source that keeps failing leaves "Horaire indisponible" / 999 on
// screen and says so in the status line, alerts that stay unknown read
// "Inconnu", and the reads are scheduled on the monotonic clock.
// The monotonic clock is a counter the tests move: no real waiting.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { ALERTS_PATH, alertsFeed, stopTimesPayload } from './helpers/fixtures.js';
import { encodeFeed } from './helpers/gtfsRealtimeEncoder.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import {
  clearPollSchedule,
  dueForRead,
  readFailed,
  RETRY_AFTER_FAILURE_MS,
} from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearPublishReports, PublishError } from '../src/devices/publish.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  clearOutages,
  LONG_FAILURE_MS,
  OUTAGE_AFTER_MS,
  outageOf,
  recordReadFailure,
  recordReadSuccess,
  setOutageListener,
} from '../src/devices/outage.js';
import { NO_DATA_SUMMARY, NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import {
  ALERTS_FUTURE_SECONDS,
  ALERTS_UNKNOWN_AFTER_MS,
  ALERTS_MIN_INTERVAL_MS,
  clearStopAlerts,
  fetchStopAlerts,
  StopAlertsError,
} from '../src/api/stopAlerts.js';
import { setBackoffClock } from '../src/api/backoff.js';
import { REQUEST_TIMEOUT_MS, request } from '../src/api/http.js';
import {
  clearTransitousCache,
  clearTransitousPauses,
  describeStop,
  NIGHT_BELIEVED_MS,
  nextServiceNoon,
  FILTERED_COUNT,
  scheduledDepartures,
  serviceDay,
  setTimetableEnd,
  stopTimes,
  timetableEnd,
  timetableOver,
  TransitousError,
} from '../src/api/transitous.js';
import { describeStatus } from '../src/status.js';
import { NETWORK } from '../src/network.js';
import { lastServiceDay } from '../scripts/update-stops.mjs';

const STOP_ID = 'transit-stop:5100';
const config = normalizeConfig({ stops: '5100', language: 'fr', max_departures: 2 });

let mono = 0;
const advance = (ms) => {
  mono += ms;
};

function createdGladys() {
  const gladys = createFakeGladys();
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

const lastText = (gladys, key) =>
  gladys.published.filter((entry) => entry.featureExternalId === `${STOP_ID}:${key}`).at(-1)?.text;
const lastState = (gladys, key) =>
  gladys.published.filter((entry) => entry.featureExternalId === `${STOP_ID}:${key}`).at(-1)?.state;

const MINUTE = 60_000;
/** The failures, a minute apart, that make an outage: the last one is 3 minutes after the first. */
const OUTAGE_POLLS = 4;

/** Poll the stop as if its interval had elapsed. */
async function poll(gladys) {
  clearPollSchedule();
  return pollDevice(gladys, { external_id: STOP_ID }, config).then(
    () => 'ok',
    (err) => err,
  );
}

beforeEach(() => {
  mono = 1_000_000;
  setBackoffClock(() => mono);
  setTimetableEnd(null);
  clearPollSchedule();
  clearStateCache();
  clearPublishReports();
  clearReadings();
  clearSceneMemory();
  clearStopAlerts();
  clearTransitousCache();
  clearTransitousPauses();
  clearOutages();
  setOutageListener(null);
});
afterEach(() => {
  restoreFetch();
  setBackoffClock(null);
  setTimetableEnd(undefined);
  setOutageListener(null);
});

// --- I1: an empty board is the night only while it can be ----------------------

test('a body without a stopTimes list is an error, not an empty board', async () => {
  for (const body of [{}, { error: 'no such stop' }, { stopTimes: null }]) {
    clearTransitousPauses();
    stubFetch({ '/v5/stoptimes': body });
    await assert.rejects(stopTimes('5100'), (err) => {
      assert.ok(err instanceof TransitousError);
      assert.match(err.message, /without a stopTimes list/);
      return true;
    });
  }
});

// A fake Transitous that honours `time` (review r2, I6, M8): the departures of
// `schedule` (ms) at or after `time` (default: `clock()`), within `horizonMs`
// of it — MOTIS has no such horizon (it walks to the end of its timetable),
// the fake keeps one to show that a limited search still passes a weekend.
function motis(schedule, { clock = Date.now, horizonMs = Infinity } = {}) {
  const requests = [];
  const route = (href) => {
    const url = new URL(href);
    const time = url.searchParams.get('time');
    requests.push(time);
    const from = time === null ? clock() : Date.parse(time);
    const n = Number(url.searchParams.get('n'));
    const times = schedule.filter((at) => at >= from && at - from <= horizonMs).slice(0, n);
    return {
      stopTimes: times.map((at, index) => ({
        place: {
          stopId: `${NETWORK.transitousPrefix}5100`,
          departure: new Date(at).toISOString(),
          scheduledDeparture: new Date(at).toISOString(),
        },
        headsign: 'Carrefour Estrie',
        tripId: `T${at}_${index}`,
        routeId: `${NETWORK.transitousPrefix}1`,
        routeShortName: '1',
      })),
    };
  };
  return { route, requests };
}

// Sherbrooke in December is UTC-5.
const local = (day, hours, minutes = 0) => Date.UTC(2026, 11, day, hours + 5, minutes);

test('an empty board is the night when Transitous has departures at noon the next service day', async () => {
  // Wednesday 16 December, 01:00 local: the service day of the 15th.
  const now = local(16, 1);
  const requests = [];
  let probeAnswer = [local(16, 12, 10)];
  stubFetch({
    '/v5/stoptimes': (href) => {
      const time = new URL(href).searchParams.get('time');
      requests.push(time);
      return motis(time === null ? [] : probeAnswer).route(href);
    },
  });
  assert.deepEqual((await stopTimes('5100', { now })).departures, []);
  assert.deepEqual(requests, [null, '2026-12-16T17:00:00Z'], 'noon local of the next service day');
  // Believed for a while: no probe on every read of the night.
  advance(NIGHT_BELIEVED_MS - 1);
  assert.deepEqual((await stopTimes('5100', { now })).departures, []);
  assert.equal(requests.length, 3);
  // Then checked again.
  advance(1);
  assert.deepEqual((await stopTimes('5100', { now })).departures, []);
  assert.equal(requests.length, 5);
  // An empty probe now: the departures are unknown, not "no departure".
  probeAnswer = [];
  advance(NIGHT_BELIEVED_MS);
  await assert.rejects(stopTimes('5100', { now }), (err) => {
    assert.ok(err instanceof TransitousError);
    assert.match(err.message, /now nor at noon on 2026-12-16/);
    assert.match(err.userMessage.fr, /ni maintenant ni demain midi/);
    return true;
  });
});

test('a departure on the board ends the belief: the next empty board is probed again', async () => {
  const now = local(16, 1);
  let board = [];
  const requests = [];
  stubFetch({
    '/v5/stoptimes': (href) => {
      const time = new URL(href).searchParams.get('time');
      requests.push(time);
      return motis(time === null ? board : [local(16, 12)], { clock: () => now }).route(href);
    },
  });
  assert.deepEqual((await stopTimes('5100', { now })).departures, []);
  assert.equal(requests.length, 2);
  board = [now + 60_000];
  assert.equal((await stopTimes('5100', { now })).departures.length, 1);
  board = [];
  assert.deepEqual((await stopTimes('5100', { now })).departures, []);
  assert.equal(requests.length, 5, 'probed again after a departure');
});

test('no date in the code decides: a night after the shipped calendar end stays "no departure"', async () => {
  setTimetableEnd('2026-12-20');
  // 22 December, 02:00 local: past the calendar end, Transitous has the next one.
  const now = local(22, 2);
  const fake = motis([local(22, 6), local(22, 12, 20)], { clock: () => now, horizonMs: 3_600_000 });
  stubFetch({ '/v5/stoptimes': fake.route });
  assert.deepEqual((await stopTimes('5100', { now })).departures, []);
  assert.deepEqual(fake.requests, [null, '2026-12-22T17:00:00Z']);
  // The calendar end is only a hint, in the message of an empty probe.
  clearTransitousCache();
  restoreFetch();
  stubFetch({ '/v5/stoptimes': { stopTimes: [] } });
  await assert.rejects(stopTimes('5100', { now }), (err) => {
    assert.match(err.message, /shipped STS calendar ended on 2026-12-20/);
    assert.match(err.userMessage.fr, /finissait le 2026-12-20/);
    return true;
  });
  // Before that date, no hint, the same verdict.
  setTimetableEnd('2030-01-01');
  await assert.rejects(stopTimes('5100', { now }), (err) => {
    assert.doesNotMatch(err.message, /calendar/);
    return true;
  });
});

test('a weekday stop from Friday evening to Monday morning: never an outage (M8)', async () => {
  // Every 30 min from 06:00 to 22:00 local, Monday to Friday, 7 to 18 December
  // (Friday 11 to Monday 14 is the weekend tested).
  const schedule = [];
  for (const day of [7, 8, 9, 10, 11, 14, 15, 16, 17, 18]) {
    for (let minutes = 6 * 60; minutes <= 22 * 60; minutes += 30) {
      schedule.push(local(day, 0, minutes));
    }
  }
  let now = local(11, 18);
  // A search limited to 48 h, harder than MOTIS (no limit).
  const fake = motis(schedule, { clock: () => now, horizonMs: 48 * 3_600_000 });
  stubFetch({ '/v5/stoptimes': fake.route });
  const empty = [];
  // Every 2 minutes would take 2 000 reads; every 20 minutes covers each hour.
  for (; now <= local(14, 8); now += 20 * 60_000) {
    advance(20 * 60_000);
    const { departures } = await stopTimes('5100', { now });
    if (departures.length === 0) empty.push(now);
  }
  // Friday 22:00 was the last bus: with the 48 h horizon the board is empty
  // until Saturday 06:00 (Monday 06:00 is then in reach), and believed.
  assert.ok(empty.length >= 20, `${empty.length} empty boards`);
  assert.ok(empty[0] > local(11, 22) && empty.at(-1) < local(12, 6));
  const monday = await stopTimes('5100', { now: local(14, 8) });
  assert.ok(monday.departures.length > 0);
  // Probes: few, never on each read.
  const probes = fake.requests.filter((time) => time !== null);
  assert.ok(probes.length >= 1 && probes.length <= 4, `${probes.length} probes`);
  assert.ok(probes.includes('2026-12-12T17:00:00Z'), 'Saturday noon');
});

test('an empty board and an empty probe, for three minutes: "Horaire indisponible" on the device', async () => {
  const gladys = createdGladys();
  stubFetch({
    '/v5/stoptimes': { stopTimes: [] },
    [ALERTS_PATH]: alertsFeed(Date.now(), []),
  });
  for (let i = 1; i < OUTAGE_POLLS; i += 1) {
    await poll(gladys);
    advance(MINUTE);
  }
  assert.equal(lastState(gladys, 'departure_1'), undefined);
  const err = await poll(gladys);
  assert.ok(err instanceof TransitousError);
  assert.equal(lastState(gladys, 'departure_1'), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, 'departures'), NO_DATA_SUMMARY.fr);
  assert.match(describeStatus(gladys, config).message.fr, /ni maintenant ni demain midi/);
});

test('the probe asks noon of the next service day, in Sherbrooke time', () => {
  // Winter: noon EST is 17:00 UTC; 03:59 still the day before.
  assert.equal(nextServiceNoon(local(16, 3, 59)), Date.UTC(2026, 11, 16, 17));
  assert.equal(nextServiceNoon(local(16, 4)), Date.UTC(2026, 11, 17, 17));
  assert.equal(nextServiceNoon(local(11, 23)), Date.UTC(2026, 11, 12, 17));
  // Summer: noon EDT is 16:00 UTC.
  assert.equal(nextServiceNoon(Date.UTC(2026, 6, 2, 0)), Date.UTC(2026, 6, 2, 16));
  // Across the change of time: Saturday 7 March 2026 22:00 EST, Sunday is EDT.
  assert.equal(nextServiceNoon(Date.UTC(2026, 2, 8, 3)), Date.UTC(2026, 2, 8, 16));
  // Saturday 31 October 2026 22:00 EDT, Sunday is EST.
  assert.equal(nextServiceNoon(Date.UTC(2026, 10, 1, 2)), Date.UTC(2026, 10, 1, 17));
  // End of year.
  assert.equal(nextServiceNoon(Date.UTC(2026, 11, 31, 20)), Date.UTC(2027, 0, 1, 17));
});

test('the service day is the Sherbrooke one: time zones and daylight saving', () => {
  // Midnight UTC is 19:00 or 20:00 the day before in Sherbrooke.
  assert.equal(serviceDay(Date.UTC(2026, 11, 21, 0, 0)), '2026-12-20');
  // Winter (UTC-5): 04:00 local is 09:00 UTC.
  assert.equal(serviceDay(Date.UTC(2026, 11, 21, 8, 59)), '2026-12-20');
  assert.equal(serviceDay(Date.UTC(2026, 11, 21, 9, 0)), '2026-12-21');
  // Summer (UTC-4): 04:00 local is 08:00 UTC.
  assert.equal(serviceDay(Date.UTC(2026, 6, 2, 7, 59)), '2026-07-01');
  assert.equal(serviceDay(Date.UTC(2026, 6, 2, 8, 0)), '2026-07-02');
  // The night the clocks go back (1 November 2026, 02:00 EDT -> 01:00 EST):
  // 04:00 EST is 09:00 UTC; 03:30 EST still belongs to the 31st.
  assert.equal(serviceDay(Date.UTC(2026, 10, 1, 8, 30)), '2026-10-31');
  // The night they go forward (8 March 2026): 04:00 EDT is 08:00 UTC.
  assert.equal(serviceDay(Date.UTC(2026, 2, 8, 7, 59)), '2026-03-07');
  assert.equal(serviceDay(Date.UTC(2026, 2, 8, 8, 0)), '2026-03-08');
  // The first day of a month and of a year.
  assert.equal(serviceDay(Date.UTC(2027, 0, 1, 6)), '2026-12-31');
  assert.equal(serviceDay(Date.UTC(2026, 10, 1, 9, 0)), '2026-11-01');
  setTimetableEnd('2026-12-20');
  assert.equal(timetableOver(Date.UTC(2026, 11, 20, 12)), false);
  assert.equal(timetableOver(Date.UTC(2026, 11, 21, 12)), true);
  setTimetableEnd(null);
  assert.equal(timetableOver(Date.UTC(2030, 0, 1)), false, 'no known end: never over');
});

test('the shipped timetable end is read from gtfs/calendar.json, written by update-stops', () => {
  setTimetableEnd(undefined);
  assert.match(timetableEnd(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(
    lastServiceDay(
      [{ end_date: '20261220' }, { end_date: '20261105' }],
      [
        { date: '20261224', exception_type: '2' },
        { date: '20261222', exception_type: '1' },
      ],
    ),
    '2026-12-22',
  );
  assert.equal(lastServiceDay([], []), null);
  assert.equal(lastServiceDay([{ end_date: 'bad' }]), null);
});

// --- I2: a source that keeps failing -------------------------------------------

test('an outage takes three failures in a row, and three minutes since the first', () => {
  const failure = (key, now) => recordReadFailure(key, null, now);
  const no = { entered: false, inOutage: false, long: false };
  // Every 30 seconds: a hole of a minute and a half, or of three, is not one.
  for (let now = 0; now < 180_000; now += 30_000) assert.deepEqual(failure('a', now), no);
  assert.deepEqual(failure('a', 180_000), { entered: true, inOutage: true, long: false });
  const later = { entered: false, inOutage: true };
  assert.deepEqual(failure('a', LONG_FAILURE_MS - 1), { ...later, long: false });
  assert.deepEqual(failure('a', LONG_FAILURE_MS), { ...later, long: true });

  // Two failures are not one, however far apart: the third is.
  failure('b', 0);
  assert.deepEqual(failure('b', LONG_FAILURE_MS), no);
  assert.equal(failure('b', LONG_FAILURE_MS + 1).entered, true);

  // A tick may be a little early, and a good read starts the count again.
  for (const now of [0, 1]) failure('c', now);
  assert.equal(failure('c', OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(recordReadSuccess('c'), false);
  for (const now of [0, 1]) failure('c', OUTAGE_AFTER_MS + now);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS).entered, true);
  assert.equal(recordReadSuccess('c'), true);
});

test('Transitous 403 and alerts 500: 999, no route, "Horaire indisponible", status told', async () => {
  const gladys = createdGladys();
  let reports = 0;
  setOutageListener(() => {
    reports += 1;
  });
  const board = () => ({
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5 }]),
    [ALERTS_PATH]: alertsFeed(Date.now(), [{ stopId: '5100', routeId: '1' }]),
  });
  stubFetch(board());
  assert.equal(await poll(gladys), 'ok');
  assert.equal(lastState(gladys, 'departure_1'), 3);
  assert.equal(lastText(gladys, 'alert_status'), 'Perturbé');

  restoreFetch();
  stubFetch({
    '/v5/stoptimes': { status: 403, body: 'forbidden' },
    [ALERTS_PATH]: { status: 500, body: 'oops' },
  });
  // Two minutes: the last values stand (one timeout must not blank a board).
  advance(ALERTS_MIN_INTERVAL_MS);
  for (let i = 1; i < OUTAGE_POLLS; i += 1) {
    await poll(gladys);
    advance(MINUTE);
  }
  assert.equal(lastState(gladys, 'departure_1'), 3);
  assert.equal(reports, 0);
  // Three: unknown departures, and the status line told.
  const err = await poll(gladys);
  assert.ok(err instanceof TransitousError);
  assert.equal(lastState(gladys, 'departure_1'), NO_DEPARTURE_MINUTES);
  assert.equal(lastState(gladys, 'departure_2'), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, 'departure_1_route'), '');
  assert.equal(lastText(gladys, 'departures'), NO_DATA_SUMMARY.fr);
  assert.equal(reports, 1);
  const count = gladys.published.length;
  await poll(gladys);
  assert.equal(gladys.published.length, count, 'the unknown states are published once');
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, false, 'every created device is down');
  assert.match(status.message.fr, /Tous les appareils affichent « Inconnu » ou 999/);

  // The alerts, unknown for 15 minutes: "Inconnu", no message.
  assert.equal(lastText(gladys, 'alert_status'), 'Perturbé');
  advance(ALERTS_UNKNOWN_AFTER_MS);
  await poll(gladys);
  assert.equal(lastText(gladys, 'alert_status'), 'Inconnu');
  assert.equal(lastText(gladys, 'alert_message'), '');
  assert.match(describeStatus(gladys, config).message.fr, /Perturbations inconnues sur 1 arrêt/);

  // Back: real values again, and the status line told.
  restoreFetch();
  stubFetch(board());
  clearTransitousPauses();
  clearStopAlerts();
  assert.equal(await poll(gladys), 'ok');
  assert.equal(lastState(gladys, 'departure_1'), 3);
  assert.equal(lastText(gladys, 'alert_status'), 'Perturbé');
  const after = describeStatus(gladys, config);
  assert.equal(after.connected, true);
  assert.doesNotMatch(after.message.fr, /Inconnu|inconnues/);
});

test('a hole of 5 minutes loses no approach, a longer one announces none late', async () => {
  const start = Date.now();
  // The same passage of the timetable, 12.5 minutes away, then closer.
  const board = (minutes) => ({
    '/v5/stoptimes': stopTimesPayload(start, [{ minutes: 12.5, delayMinutes: minutes - 12.5 }]),
    [ALERTS_PATH]: alertsFeed(Date.now(), []),
  });
  // Seen in 12 minutes, then 4 after the hole: 10 and 5 are crossed in it.
  for (const [failures, expected] of [
    [3, ['5', '10', '3']],
    [5, ['5', '10', '3']],
    [6, ['3']],
  ]) {
    clearSceneMemory();
    clearOutages();
    const gladys = createdGladys();
    const read = (routes) => {
      clearTransitousPauses();
      clearTransitousCache();
      advance(MINUTE);
      stubFetch(routes);
      return poll(gladys);
    };
    assert.equal(await read(board(12.5)), 'ok');
    for (let i = 0; i < failures; i += 1) {
      await read({ '/v5/stoptimes': { status: 503, body: 'down' } });
    }
    assert.equal(await read(board(4.5)), 'ok');
    assert.equal(await read(board(3)), 'ok');
    assert.deepEqual(
      gladys.sceneEvents.map(({ data }) => data.threshold),
      expected,
    );
  }
});

test('Gladys refusing the states is no outage of Transitous', async () => {
  const gladys = createdGladys();
  const accept = gladys.publishStates;
  const refuse = async () => {
    throw new Error('Gladys is restarting');
  };
  const read = (stopTimesAnswer) => {
    clearTransitousPauses();
    clearStopAlerts();
    advance(MINUTE);
    stubFetch({ '/v5/stoptimes': stopTimesAnswer, [ALERTS_PATH]: alertsFeed(Date.now(), []) });
    return poll(gladys);
  };
  const bus = () => stopTimesPayload(Date.now(), [{ minutes: 9.5 }]);
  const down = { status: 503, body: 'down' };
  gladys.publishStates = refuse;
  for (let i = 0; i < 2 * OUTAGE_POLLS; i += 1) {
    const err = await read(bus());
    assert.ok(err instanceof PublishError);
    assert.equal(err.message, 'Gladys is restarting');
  }
  assert.deepEqual(outageOf([STOP_ID]).keys, []);
  // Refusing the alerts, or the unknown states, does not hide why the board failed.
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    assert.ok((await read(down)) instanceof TransitousError);
  }
  assert.deepEqual(outageOf([STOP_ID]).keys, [STOP_ID]);
  // Taking them again, it gets them at the next failed read.
  gladys.publishStates = accept;
  await read(down);
  assert.equal(lastText(gladys, 'departures'), NO_DATA_SUMMARY.fr);
  // Transitous answers again: its outage is over, whatever Gladys does.
  gladys.publishStates = refuse;
  assert.ok((await read(bus())) instanceof PublishError);
  assert.deepEqual(outageOf([STOP_ID]).keys, []);
});

test('alerts missed once leave the last status; a stale feed reads "Inconnu" at once', async () => {
  const gladys = createdGladys();
  let alerts = alertsFeed(Date.now(), []);
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5 }]),
    [ALERTS_PATH]: () => alerts,
  });
  await poll(gladys);
  assert.equal(lastText(gladys, 'alert_status'), 'Normal');

  alerts = { status: 503, body: 'down' };
  advance(ALERTS_MIN_INTERVAL_MS);
  await poll(gladys);
  advance(ALERTS_UNKNOWN_AFTER_MS - ALERTS_MIN_INTERVAL_MS - 1);
  await poll(gladys);
  assert.equal(lastText(gladys, 'alert_status'), 'Normal', 'not yet: read under 15 min ago');
  advance(1);
  await poll(gladys);
  assert.equal(lastText(gladys, 'alert_status'), 'Inconnu', 'no good read for 15 min');

  // Back to a good feed, then a stale one: "Inconnu" at once.
  clearStopAlerts();
  alerts = alertsFeed(Date.now(), []);
  await poll(gladys);
  assert.equal(lastText(gladys, 'alert_status'), 'Normal');
  clearStopAlerts();
  alerts = alertsFeed(Date.now(), [], { ageSeconds: 25 * 3600 });
  await poll(gladys);
  assert.equal(lastText(gladys, 'alert_status'), 'Inconnu');
  assert.equal(lastText(gladys, 'alert_message'), '');
  assert.equal(gladys.sceneEvents.length, 0);
});

test('a failed read is tried again after two minutes on the timetable, never 54 s', () => {
  const key = 'k';
  const interval = 120_000;
  readFailed(key, interval, 0, 120_000);
  assert.equal(dueForRead(key, interval, 119_999), false);
  assert.equal(dueForRead(key, interval, 120_000), true);
  // Without a floor: one minute, not 54 s.
  readFailed(key, 300_000, 0);
  assert.equal(dueForRead(key, 300_000, RETRY_AFTER_FAILURE_MS - 1), false);
  assert.equal(dueForRead(key, 300_000, RETRY_AFTER_FAILURE_MS), true);
});

test('a stop that failed is not read again under two minutes by the ticks', async () => {
  const gladys = createdGladys();
  const calls = stubFetch({
    '/v5/stoptimes': { status: 403, body: 'no' },
    [ALERTS_PATH]: alertsFeed(Date.now(), []),
  });
  await assert.rejects(pollDevice(gladys, { external_id: STOP_ID }, config));
  const asked = () => calls.filter((call) => call.url.includes('/v5/stoptimes')).length;
  assert.equal(asked(), 1);
  advance(60_000);
  await pollDevice(gladys, { external_id: STOP_ID }, config);
  assert.equal(asked(), 1, 'a minute later: not yet');
  advance(60_000);
  await assert.rejects(pollDevice(gladys, { external_id: STOP_ID }, config));
  assert.equal(asked(), 2);
});

// --- I5: the schedule reads the monotonic clock ---------------------------------

test('a wall clock set back two hours does not hold the reads', async () => {
  const realNow = Date.now;
  try {
    assert.equal(dueForRead('w', 120_000), true);
    Date.now = () => realNow() - 2 * 3600_000;
    advance(120_000);
    assert.equal(dueForRead('w', 120_000), true, 'due after the interval, whatever the wall clock');
    Date.now = () => realNow() + 3600_000;
    advance(1_000);
    assert.equal(dueForRead('w', 120_000), false, 'a clock set forward lets nothing through');
  } finally {
    Date.now = realNow;
  }
});

// --- M1: an alerts feed that cannot be dated -------------------------------------

test('an alerts feed without a header time, or dated in the future, is refused', async () => {
  const now = Date.now();
  const cases = [
    encodeFeed({}),
    encodeFeed({ timestamp: 0 }),
    alertsFeed(now, [], { ageSeconds: -(ALERTS_FUTURE_SECONDS + 60) }),
    alertsFeed(now, [], { ageSeconds: -10 * 365 * 86_400 }),
  ];
  for (const body of cases) {
    clearStopAlerts();
    stubFetch({ [ALERTS_PATH]: body });
    await assert.rejects(fetchStopAlerts(config, { id: '5100', routes: [] }, { now }), (err) => {
      assert.ok(err instanceof StopAlertsError);
      assert.equal(err.unusable, true);
      return true;
    });
    restoreFetch();
  }
  // An empty body is refused as such, before its missing header.
  clearStopAlerts();
  stubFetch({ [ALERTS_PATH]: new Uint8Array(0) });
  await assert.rejects(fetchStopAlerts(config, { id: '5100', routes: [] }, { now }), /empty feed/);
  restoreFetch();
  // A clock a few minutes behind the server is fine.
  clearStopAlerts();
  stubFetch({ [ALERTS_PATH]: alertsFeed(now, [], { ageSeconds: -120 }) });
  assert.equal(
    (await fetchStopAlerts(config, { id: '5100', routes: [] }, { now })).status,
    'normal',
  );
});

// --- M3: the alerts feed client ---------------------------------------------------

test('a 304 restarts the interval; a success after a 5xx lifts the pause', async () => {
  let answer = { status: 200, body: alertsFeed(Date.now(), []), headers: { etag: '"a"' } };
  const calls = stubFetch({ [ALERTS_PATH]: () => answer });
  const stop = { id: '5100', routes: [] };
  await fetchStopAlerts(config, stop);
  advance(ALERTS_MIN_INTERVAL_MS);
  answer = { status: 304 };
  await fetchStopAlerts(config, stop);
  assert.equal(calls.length, 2);
  advance(ALERTS_MIN_INTERVAL_MS - 1);
  await fetchStopAlerts(config, stop);
  assert.equal(calls.length, 2, 'the 304 counts as a read');

  advance(1);
  answer = { status: 503, body: 'down' };
  await assert.rejects(fetchStopAlerts(config, stop), StopAlertsError);
  advance(60_000);
  answer = { status: 200, body: alertsFeed(Date.now(), []) };
  await fetchStopAlerts(config, stop);
  assert.equal(calls.length, 4);
  // The pause is gone: a second 503 pauses a minute again, not two.
  advance(ALERTS_MIN_INTERVAL_MS);
  answer = { status: 503, body: 'down' };
  await assert.rejects(fetchStopAlerts(config, stop));
  advance(60_000);
  answer = { status: 200, body: alertsFeed(Date.now(), []) };
  await fetchStopAlerts(config, stop);
  assert.equal(calls.length, 6);
});

test('an unreachable alerts feed is a StopAlertsError, missed once', async () => {
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(
    fetchStopAlerts(config, { id: '5100', routes: [] }),
    (err) =>
      err instanceof StopAlertsError && /unreachable/.test(err.message) && err.unusable === false,
  );
});

test('every request carries the 10 s timeout', async () => {
  assert.equal(REQUEST_TIMEOUT_MS, 10_000);
  let seen;
  globalThis.fetch = async (url, options) => {
    seen = options.signal;
    return new Response('');
  };
  await request('https://example.invalid/');
  assert.ok(seen instanceof AbortSignal);
  assert.equal(seen.aborted, false);
});

// --- M5 and M6: Transitous ------------------------------------------------------

test('a stop with a route filter asks for more departures', async () => {
  const calls = stubFetch({ '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5 }]) });
  await scheduledDepartures({ id: '5100', routes: ['7'] });
  assert.match(calls[0].url, new RegExp(`&n=${FILTERED_COUNT}&`));
  await scheduledDepartures({ id: '5100', routes: [] });
  assert.match(calls[1].url, /&n=10&/);
});

test('a 5xx on the board pauses the description of the same stop, and back', async () => {
  let answer = { status: 502, body: 'bad gateway' };
  const calls = stubFetch({ '/v5/stoptimes': () => answer });
  await assert.rejects(scheduledDepartures({ id: '5100', routes: [] }), TransitousError);
  assert.equal(await describeStop('5100'), null);
  assert.equal(calls.length, 1, 'n=20 shares the pause of n=10');
  advance(60_000);
  answer = stopTimesPayload(Date.now(), [{ minutes: 3.5 }]);
  assert.ok(await describeStop('5100'));
  assert.equal(calls.length, 2);
});

test('a bus gone during a failure is not announced when Transitous is back', async () => {
  const start = Date.now();
  const board = (minutes) => stopTimesPayload(start, [{ minutes: 9, delayMinutes: minutes - 9 }]);
  const down = { status: 503, body: 'down' };
  for (const [answer, expected] of [
    [board(-0.2), []],
    // Not gone yet.
    [board(0.5), ['1', '2', '3']],
  ]) {
    for (const refused of [false, true]) {
      clearSceneMemory();
      clearOutages();
      const gladys = createdGladys();
      const accept = gladys.publishStates;
      const read = (stopTimesAnswer) => {
        clearTransitousPauses();
        clearTransitousCache();
        advance(MINUTE);
        stubFetch({ '/v5/stoptimes': stopTimesAnswer, [ALERTS_PATH]: alertsFeed(Date.now(), []) });
        return poll(gladys);
      };
      assert.equal(await read(board(4.5)), 'ok');
      // The timetable service down, or Gladys refusing the states.
      if (refused) {
        gladys.publishStates = async () => {
          throw new Error('Gladys is restarting');
        };
      }
      assert.ok((await read(refused ? board(2.5) : down)) instanceof Error);
      gladys.publishStates = accept;
      assert.equal(await read(answer), 'ok');
      assert.deepEqual(
        gladys.sceneEvents.map(({ data }) => data.threshold),
        expected,
      );
    }
  }
});
