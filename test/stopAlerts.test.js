// -----------------------------------------------------------------------------
// The STS service alerts on the stop devices (src/api/stopAlerts.js), and the
// pauses and bounds of every request (src/api/backoff.js, src/api/http.js).
// The monotonic clock is a counter the tests move: no real waiting.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { ALERTS_PATH, alertsFeed, stopTimesPayload } from './helpers/fixtures.js';
import { encodeFeed } from './helpers/gtfsRealtimeEncoder.js';
import { normalizeConfig } from '../src/config.js';
import {
  ALERTS_MAX_BYTES,
  ALERTS_MIN_INTERVAL_MS,
  alertsForStop,
  clearStopAlerts,
  fetchStopAlerts,
  MESSAGE_MAX_LENGTH,
  StopAlertsError,
} from '../src/api/stopAlerts.js';
import { MAX_PAUSE_MS, MIN_PAUSE_MS, setBackoffClock } from '../src/api/backoff.js';
import { readBounded, ResponseTooLargeError, retryAfterMs } from '../src/api/http.js';
import {
  clearTransitousCache,
  clearTransitousPauses,
  stopTimes,
  TransitousError,
} from '../src/api/transitous.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearPublishReports } from '../src/devices/publish.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { ALERT_EFFECT } from '../src/api/gtfsRealtime.js';

const NOW = Date.UTC(2026, 11, 8, 15, 0, 0);
const NOW_S = NOW / 1000;
const config = normalizeConfig({ stops: '5100, 552, 552@1', language: 'fr' });
const stop = (id, routes = []) => ({ id, routes });

let mono = 0;
const advance = (ms) => {
  mono += ms;
};

beforeEach(() => {
  mono = 1_000_000;
  setBackoffClock(() => mono);
  clearStopAlerts();
  clearTransitousCache();
  clearTransitousPauses();
  clearPollSchedule();
  clearStateCache();
  clearPublishReports();
  clearReadings();
  clearSceneMemory();
});
afterEach(() => {
  restoreFetch();
  setBackoffClock(null);
});

/** A decoded feed, as the decoder gives it, for the pure tests. */
function feed(alerts) {
  return {
    timestamp: NOW_S,
    alerts: alerts.map((alert) => ({
      activePeriods: [],
      effect: ALERT_EFFECT.NO_SERVICE,
      headerText: [{ language: 'fr', text: 'en-tête' }],
      descriptionText: [],
      ...alert,
    })),
  };
}

// --- Which alerts concern a stop -------------------------------------------------

test('an alert naming the stop and a route concerns the stop, filtered by its routes', () => {
  const alerts = feed([
    {
      informedEntities: [{ agencyId: 'STS', routeId: '7', stopId: '552' }],
      descriptionText: [
        { language: 'fr', text: 'Arrêt 552 non desservi.' },
        // The STS leaves the English text empty: the French one stands in.
        { language: 'en', text: '' },
      ],
    },
  ]);
  const options = { language: 'en', nowSeconds: NOW_S };
  assert.deepEqual(alertsForStop(alerts, stop('552'), options), {
    status: 'disrupted',
    count: 1,
    message: 'Arrêt 552 non desservi.',
  });
  // Watching route 1 only at that stop: the route 7 alert is not about it.
  assert.deepEqual(alertsForStop(alerts, stop('552', ['1']), options), {
    status: 'normal',
    count: 0,
    message: '',
  });
  assert.equal(alertsForStop(alerts, stop('5100'), options).count, 0);
});

test('a network-wide alert, a route alert, an inactive or a no-effect one', () => {
  const alerts = feed([
    { informedEntities: [{ agencyId: 'STS' }], effect: ALERT_EFFECT.OTHER_EFFECT },
    { informedEntities: [{ routeId: '7' }], descriptionText: [{ text: 'Détour 7' }] },
    {
      informedEntities: [{ stopId: '5100' }],
      activePeriods: [{ start: NOW_S + 60, end: NOW_S + 3600 }],
    },
    { informedEntities: [{ stopId: '5100' }], effect: ALERT_EFFECT.NO_EFFECT },
  ]);
  const options = { language: 'fr', nowSeconds: NOW_S };
  // The whole network: a notice everywhere.
  assert.deepEqual(alertsForStop(alerts, stop('5100'), options), {
    status: 'notice',
    count: 1,
    message: 'en-tête',
  });
  // A route alert reaches a stop watched on that route; the worst status wins.
  const onSeven = alertsForStop(alerts, stop('5100', ['7']), options);
  assert.equal(onSeven.status, 'disrupted');
  assert.equal(onSeven.message, 'en-tête | Détour 7');
});

test('the message is bounded, and the same text is said once', () => {
  const long = 'x'.repeat(MESSAGE_MAX_LENGTH * 2);
  const alerts = feed([
    { informedEntities: [{ stopId: '552' }], descriptionText: [{ text: long }] },
    { informedEntities: [{ stopId: '552' }], descriptionText: [{ text: long }] },
  ]);
  const result = alertsForStop(alerts, stop('552'), { language: 'fr', nowSeconds: NOW_S });
  assert.equal(result.count, 2);
  assert.equal(result.message.length, MESSAGE_MAX_LENGTH);
  assert.ok(result.message.endsWith('…'));
});

// --- Reading the feed -----------------------------------------------------------

test('the feed is read once per interval for every stop, then revalidated', async () => {
  let served = 0;
  const calls = stubFetch({
    [ALERTS_PATH]: () => {
      served += 1;
      return served === 1
        ? {
            status: 200,
            body: alertsFeed(NOW, [{ stopId: '552', routeId: '7' }]),
            headers: { etag: '"v1"', 'last-modified': 'Tue, 08 Dec 2026 14:50:00 GMT' },
          }
        : { status: 304 };
    },
  });
  const first = await Promise.all([
    fetchStopAlerts(config, stop('552'), { now: NOW }),
    fetchStopAlerts(config, stop('5100'), { now: NOW }),
  ]);
  assert.equal(calls.length, 1, 'concurrent askers share one request');
  assert.equal(first[0].status, 'disrupted');
  assert.equal(first[1].status, 'normal');

  advance(ALERTS_MIN_INTERVAL_MS - 1);
  await fetchStopAlerts(config, stop('552'), { now: NOW });
  assert.equal(calls.length, 1, 'never faster than the interval');

  advance(1);
  const again = await fetchStopAlerts(config, stop('552'), { now: NOW });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers['If-None-Match'], '"v1"');
  assert.equal(calls[1].headers['If-Modified-Since'], 'Tue, 08 Dec 2026 14:50:00 GMT');
  // A 304 keeps the alerts it confirmed.
  assert.equal(again.status, 'disrupted');
  assert.match(calls[0].headers['User-Agent'], /^gladys-sherbrooke-transit\/\S+ \(\+https:/);
});

test('a stale, empty, oversized or unreadable feed leaves the alerts unknown', async () => {
  const cases = [
    alertsFeed(NOW, [], { ageSeconds: 25 * 3600 }),
    new Uint8Array(0),
    new Uint8Array(ALERTS_MAX_BYTES + 1),
    Uint8Array.from([0x0a, 0xff, 0xff]),
  ];
  for (const body of cases) {
    clearStopAlerts();
    stubFetch({ [ALERTS_PATH]: body });
    await assert.rejects(fetchStopAlerts(config, stop('552'), { now: NOW }), StopAlertsError);
  }
});

test('a declared length over the bound is refused before reading', async () => {
  const response = new Response('abc', { headers: { 'content-length': '999999999' } });
  await assert.rejects(readBounded(response, 10), ResponseTooLargeError);
  // Without a declared length, the stream is cut at the bound.
  let pulled = 0;
  const endless = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(4));
    },
  });
  await assert.rejects(readBounded(new Response(endless), 10), ResponseTooLargeError);
  assert.ok(pulled <= 5, 'reading stopped at the bound');
  const fine = await readBounded(new Response('abc'), 10);
  assert.equal(new TextDecoder().decode(fine), 'abc');
});

test('a 429 pauses the feed for its Retry-After; the last good read stands in', async () => {
  let status = 200;
  const calls = stubFetch({
    [ALERTS_PATH]: () =>
      status === 200
        ? alertsFeed(NOW, [{ stopId: '552' }])
        : { status, body: '<html>Too many</html>', headers: { 'retry-after': '600' } },
  });
  await fetchStopAlerts(config, stop('552'), { now: NOW });
  advance(ALERTS_MIN_INTERVAL_MS);
  status = 429;
  await assert.rejects(fetchStopAlerts(config, stop('552'), { now: NOW }), StopAlertsError);
  assert.equal(calls.length, 2);

  // Paused 600 s: the cache answers, nothing is asked.
  advance(599_000);
  status = 200;
  const during = await fetchStopAlerts(config, stop('552'), { now: NOW });
  assert.equal(during.status, 'disrupted');
  assert.equal(calls.length, 2);

  advance(1_000);
  await fetchStopAlerts(config, stop('552'), { now: NOW });
  assert.equal(calls.length, 3);
});

test('5xx in a row: the pause doubles from a minute, bounded to six hours', async () => {
  const calls = stubFetch({ [ALERTS_PATH]: { status: 503, body: 'down' } });
  const waits = [];
  await assert.rejects(fetchStopAlerts(config, stop('552'), { now: NOW }));
  assert.equal(calls.length, 1);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    // Without a good read, the pause refuses without asking; the first ask
    // after it reaches the server, and fails again.
    let waited = 0;
    for (;;) {
      advance(MIN_PAUSE_MS / 2);
      waited += MIN_PAUSE_MS / 2;
      const count = calls.length;
      await assert.rejects(fetchStopAlerts(config, stop('552'), { now: NOW }), StopAlertsError);
      if (calls.length > count) break;
      assert.ok(waited <= MAX_PAUSE_MS, 'the pause never exceeds six hours');
    }
    waits.push(waited);
  }
  assert.deepEqual(waits.slice(0, 4), [60_000, 120_000, 240_000, 480_000]);
  assert.equal(waits.at(-1), MAX_PAUSE_MS);
});

test('Retry-After: seconds, or a date read against the server Date', () => {
  const at = (headers) => retryAfterMs(new Response('', { headers }));
  assert.equal(at({ 'retry-after': '120' }), 120_000);
  assert.equal(
    at({
      'retry-after': 'Tue, 08 Dec 2026 15:10:00 GMT',
      date: 'Tue, 08 Dec 2026 15:00:00 GMT',
    }),
    600_000,
  );
  assert.equal(at({ 'retry-after': 'Tue, 08 Dec 2026 15:10:00 GMT' }), undefined);
  assert.equal(at({ 'retry-after': 'soon' }), undefined);
  assert.equal(at({}), undefined);
});

// --- Transitous pauses ------------------------------------------------------------

test('Transitous: a 429 pauses every request, a 5xx only the stop it answered', async () => {
  let answer = { status: 429, body: '<html/>', headers: { 'retry-after': '300' } };
  const calls = stubFetch({
    '/v5/stoptimes': (url) =>
      url.includes('_552&') ? answer : stopTimesPayload(NOW, [{ minutes: 3 }]),
  });
  await assert.rejects(stopTimes('552'), TransitousError);
  await assert.rejects(stopTimes('5100'), /paused/);
  assert.equal(calls.length, 1);
  advance(300_000);
  answer = { status: 502, body: 'bad gateway' };
  await assert.rejects(stopTimes('552'), TransitousError);
  // 552 is paused, 5100 is not.
  await assert.rejects(stopTimes('552'), /paused/);
  assert.equal((await stopTimes('5100')).departures.length, 1);
  assert.equal(calls.length, 3);
});

// --- On the stop device -----------------------------------------------------------

const published = (gladys, key) =>
  gladys.published.filter((state) => state.featureExternalId.endsWith(`:${key}`));

test('a poll publishes the alerts of the stop next to its departures', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5, stopId: '552' }]),
    [ALERTS_PATH]: alertsFeed(Date.now(), [
      { stopId: '552', routeId: '7', text: 'Arrêt fermé ce soir.' },
    ]),
  });
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:552' }, config);
  assert.equal(published(gladys, 'alert_status')[0].text, 'Perturbé');
  assert.equal(published(gladys, 'alert_message')[0].text, 'Arrêt fermé ce soir.');
  assert.equal(published(gladys, 'departure_1_route')[0].text, '1');
});

test('alerts that fail before any good read are "Inconnu", and never stop the departures', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5, stopId: '552' }]),
    [ALERTS_PATH]: { status: 500, body: 'oops' },
  });
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:552' }, config);
  // A value left from before a restart must not stand: never a "Normal".
  assert.deepEqual(
    published(gladys, 'alert_status').map((state) => state.text),
    ['Inconnu'],
  );
  assert.equal(published(gladys, 'alert_message')[0].text, '');
  assert.equal(published(gladys, 'departure_1_route')[0].text, '1');
});

test('departures that fail still let the alerts through', async () => {
  stubFetch({
    '/v5/stoptimes': { status: 503, body: '' },
    [ALERTS_PATH]: alertsFeed(Date.now(), [{ stopId: '552' }]),
  });
  const gladys = createFakeGladys();
  await assert.rejects(
    pollDevice(gladys, { external_id: 'transit-stop:552' }, config),
    TransitousError,
  );
  assert.equal(published(gladys, 'alert_status')[0].text, 'Perturbé');
  assert.equal(published(gladys, 'departure_1').length, 0);
});

test('an empty alerts feed, fresh, says the stop runs normally', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5 }]),
    [ALERTS_PATH]: encodeFeed({ timestamp: Math.floor(Date.now() / 1000) }),
  });
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-stop:5100' }, config);
  assert.equal(published(gladys, 'alert_status')[0].text, 'Normal');
});
