// -----------------------------------------------------------------------------
// A code covering several stop_ids: Transitous answers for the stops around, and
// may not know one of the ids any more (404, the GTFS numbered it anew).
// The table has no such code today: the tests give two ids to "Station du Cégep".
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { ALERTS_PATH, alertsFeed, stopTimesPayload } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import {
  clearTransitousCache,
  clearTransitousPauses,
  describeStop,
  PARTIAL_BOARD,
  scheduledDepartures,
  stopTimes,
  TransitousError,
} from '../src/api/transitous.js';
import { stopByCode } from '../src/api/stops.js';
import { clearStopAlerts } from '../src/api/stopAlerts.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearOutages } from '../src/devices/outage.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearPublishReports } from '../src/devices/publish.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { formatSummary } from '../src/devices/stop.js';
import { NETWORK } from '../src/network.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { WIDGETS } from '../src/widgets/index.js';

const NOW = Date.UTC(2027, 0, 5, 16);
const STATION = stopByCode('6000');
const QUERY = STATION.query;
const DEVICE = 'transit-stop:6000';
const GONE = { status: 404, body: '{"error":"stop_found=false"}' };
const config = normalizeConfig({ stops: '6000', language: 'fr', max_departures: 2 });

beforeEach(() => {
  STATION.query = ['6100', '6000'];
  clearTransitousCache();
  clearTransitousPauses();
  clearStopAlerts();
  clearPollSchedule();
  clearPublishReports();
  clearReadings();
  clearStateCache();
  clearOutages();
  clearSceneMemory();
});
afterEach(() => {
  STATION.query = QUERY;
  restoreFetch();
});

/** Answers per stop_id asked; the requests received. */
const answer = (byId) =>
  stubFetch({
    '/v5/stoptimes': (href) =>
      byId[new URL(href).searchParams.get('stopId').slice(NETWORK.transitousPrefix.length)],
    [ALERTS_PATH]: alertsFeed(Date.now(), []),
  });
const buses = (now) =>
  stopTimesPayload(now, [
    { minutes: 4.5, stopId: '6001' },
    { minutes: 9.5, stopId: '6012', routeId: '7', shortName: '7' },
  ]);

test('an id Transitous does not know does not hide the others: the list is incomplete', async () => {
  for (const byId of [
    { 6100: GONE, 6000: buses(NOW) },
    { 6100: buses(NOW), 6000: GONE },
  ]) {
    answer(byId);
    const board = await scheduledDepartures({ id: '6000', routes: [] }, { now: NOW });
    assert.deepEqual(
      board.departures.map(({ route, minutes }) => [route, minutes]),
      [
        ['1', 4],
        ['7', 9],
      ],
    );
    assert.equal(board.incomplete, PARTIAL_BOARD);
    assert.ok(await describeStop('6000', { now: NOW }));
    restoreFetch();
    clearTransitousCache();
  }
  answer({ 6100: buses(NOW), 6000: buses(NOW) });
  assert.equal((await stopTimes('6000', { now: NOW })).incomplete, null);
});

test('a code asked by each of its ids is no station: each one answers for itself', async () => {
  const exact = (calls) => calls.map(({ url }) => new URL(url).searchParams.get('exactRadius'));
  STATION.query = [...STATION.ids];
  const each = answer(Object.fromEntries(STATION.ids.map((id) => [id, buses(NOW)])));
  await stopTimes('6000', { now: NOW });
  assert.deepEqual(
    exact(each),
    STATION.ids.map(() => 'true'),
  );
  restoreFetch();
  STATION.query = QUERY;
  const station = answer({ 6000: buses(NOW) });
  await stopTimes('6000', { now: NOW });
  assert.deepEqual(exact(station), [null]);
});

test('no departure at the ids it knows: the next ones are unknown, not absent', async () => {
  const calls = answer({ 6100: GONE, 6000: { stopTimes: [] } });
  const unknown = (err) => {
    assert.ok(err instanceof TransitousError);
    assert.match(err.userMessage.fr, /les prochains sont inconnus/);
    return true;
  };
  await assert.rejects(stopTimes('6000', { now: NOW }), unknown);
  assert.equal(calls.length, 2, 'no second request at noon');
  restoreFetch();
  answer({ 6100: GONE, 6000: buses(NOW) });
  await assert.rejects(
    scheduledDepartures({ id: '6000', routes: ['X800'] }, { now: NOW }),
    unknown,
  );
});

test('no id known, or another failure: the whole stop is in error', async () => {
  answer({ 6100: GONE, 6000: GONE });
  await assert.rejects(stopTimes('6000', { now: NOW }), (err) => {
    assert.equal(err.status, 404);
    assert.match(err.userMessage.fr, /ne connaît pas cet arrêt/);
    assert.match(err.userMessage.en, /does not know this stop/);
    return true;
  });
  restoreFetch();
  // An outage of the service is no missing platform, whichever id it hits.
  for (const byId of [
    { 6100: GONE, 6000: { status: 503, body: '' } },
    { 6100: { status: 503, body: '' }, 6000: buses(NOW) },
  ]) {
    clearTransitousPauses();
    answer(byId);
    await assert.rejects(stopTimes('6000', { now: NOW }), (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.userMessage, undefined);
      return true;
    });
    restoreFetch();
  }
});

test('a departure listed by two ids is one departure, two buses are two', async () => {
  const run = (day, trip) => `${day}_04:31_${NETWORK.transitousPrefix}${trip}`;
  const list = (later) => {
    const payload = stopTimesPayload(NOW, [
      { minutes: 3, stopId: '6001', delayMinutes: later },
      // Another bus of the same route at the same minute, then one minute later.
      { minutes: 3, stopId: '6001' },
      { minutes: 4, stopId: '6001' },
      // The first one again: a loop, then the same trip the next day.
      { minutes: 23, stopId: '6001' },
      { minutes: 1443, stopId: '6001' },
      // Without a trip, nothing tells two departures are one.
      { minutes: 30, stopId: '6001' },
    ]);
    const runs = [
      run('20270105', 'T1'),
      run('20270105', 'T2'),
      run('20270105', 'T3'),
      run('20270105', 'T1'),
      run('20270106', 'T1'),
      undefined,
    ];
    payload.stopTimes.forEach((entry, index) => (entry.tripId = runs[index]));
    return payload;
  };
  // The estimate moved between the two requests.
  answer({ 6100: list(0), 6000: list(1) });
  const { departures } = await stopTimes('6000', { now: NOW });
  assert.deepEqual(
    departures.map(({ tripId, time }) => [tripId, Math.round((time - NOW / 1000) / 60)]),
    [
      ['T1', 3],
      ['T2', 3],
      ['T3', 4],
      ['T1', 23],
      ['', 30],
      ['', 30],
      ['T1', 1443],
    ],
  );
});

test('the device, the card and the scene action say the list is incomplete', async () => {
  answer({ 6100: GONE, 6000: buses(Date.now()) });
  const gladys = createFakeGladys();
  gladys.devices = [
    {
      external_id: DEVICE,
      name: 'Cégep',
      params: [
        { name: 'stop_code', value: '6000' },
        { name: 'routes', value: '' },
      ],
    },
  ];
  await pollDevice(gladys, { external_id: DEVICE }, config);
  const summary = gladys.published.find(
    ({ featureExternalId }) => featureExternalId === `${DEVICE}:departures`,
  );
  assert.equal(summary.text, '1 ~4 min · 7 ~9 min (liste incomplète)');

  const card = await WIDGETS.departures(gladys, { settings: { stop: DEVICE }, config });
  assert.deepEqual(validateWidgetContent(card), []);
  assert.deepEqual(card.components.at(-1).text, PARTIAL_BOARD);

  const fields = { stop: DEVICE, route: '7' };
  const outputs = await SCENE_ACTIONS.get_next_departures(gladys, { fields, config });
  assert.equal(outputs.summary, '7 ~9 min (liste incomplète)');
  // A route it does not list may well call at the platform not known.
  fields.route = 'X800';
  await assert.rejects(
    SCENE_ACTIONS.get_next_departures(gladys, { fields, config }),
    /Incomplete list/,
  );
  assert.equal(
    formatSummary([{ route: '1', minutes: 2 }], 'en', true),
    '1 2 min (incomplete list)',
  );
  assert.equal(formatSummary([{ route: '1', minutes: 2 }], 'en'), '1 2 min');
});
