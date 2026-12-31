// -----------------------------------------------------------------------------
// Transitous client: departures of a stop code, route labels, descriptions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearTransitousCache,
  clearTransitousPauses,
  describeStop,
  formatRoutes,
  gtfsId,
  knownStop,
  scheduledDepartures,
  stopTimes,
  tidyHeadsign,
  TransitousError,
} from '../src/api/transitous.js';
import { distanceMeters } from '../src/api/stops.js';
import { stopTimesPayload } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

const HOME = { lat: 45.4017, lon: -71.8892 };
const NOW = Date.UTC(2026, 9, 11, 16, 0, 0);

beforeEach(() => {
  clearTransitousCache();
  clearTransitousPauses();
});
afterEach(() => restoreFetch());

test('Transitous ids give back the GTFS ids', () => {
  assert.equal(gtfsId('ca-qc-STS-Sherbrooke_5100'), '5100');
  assert.equal(gtfsId('20261011_06:12_ca-qc-STS-Sherbrooke_1-123456'), '1-123456');
  assert.equal(gtfsId(undefined), '');
});

test('a stop code is asked by its GTFS id, with a User-Agent', async () => {
  const calls = stubFetch({ '/v5/stoptimes': stopTimesPayload(NOW, [{ minutes: 3 }]) });
  await stopTimes('5100');
  assert.match(calls[0].url, /stopId=ca-qc-STS-Sherbrooke_5100&n=10/);
  assert.match(calls[0].headers['User-Agent'], /^gladys-sherbrooke-transit\/.*github\.com/);
  await assert.rejects(stopTimes('00000'), TransitousError);
});

test('the departures: route labels from the table, other bays and termini dropped', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: 3 },
      {
        minutes: 7,
        routeId: '7',
        shortName: '7',
        headsign: 'Université de Sherbrooke',
        delayMinutes: 2,
      },
      // Transitous answers for a group of stops: the other side of the
      // street is another sign.
      { minutes: 8, stopId: '5200' },
      { minutes: 9, cancelled: true },
      { minutes: 10, pickupType: 'NOT_ALLOWED' },
      // A route the table does not know: the short name, without its zeros.
      { minutes: 11, routeId: 'new', shortName: '0R5', headsign: 'Hastings', realTime: true },
    ]),
  });
  const { departures } = await stopTimes('5100');
  assert.deepEqual(
    departures.map(({ route, headsign, delaySeconds, realtime }) => [
      route,
      headsign,
      delaySeconds,
      realtime,
    ]),
    [
      ['1', 'Carrefour Estrie', 0, false],
      ['7', 'Université de Sherbrooke', 120, false],
      ['R5', 'Hastings', 0, true],
    ],
  );
});

/**
 * Transitous at a crossing: it answers for the stops around too, soonest first and
 * `n` at most, unless asked for this stop only (as measured on 2026-12-31).
 */
const crossing = (own, around) => (href) => {
  const query = new URL(href).searchParams;
  const alone = query.get('radius') === '5' && query.get('exactRadius') === 'true';
  const listed = [...own, ...(alone ? [] : around)].sort((a, b) => a.minutes - b.minutes);
  return stopTimesPayload(NOW, listed.slice(0, Number(query.get('n'))));
};
const every3Minutes = (stopId) =>
  Array.from({ length: 30 }, (_, i) => ({ minutes: 1 + 3 * i, stopId }));

test('a quiet stop next to a busy one shows its own departures, in one request', async () => {
  const quiet = [{ minutes: 125, stopId: '2273' }];
  const calls = stubFetch({ '/v5/stoptimes': crossing(quiet, every3Minutes('242')) });
  const { departures } = await scheduledDepartures({ id: '2273', routes: [] }, { now: NOW });
  assert.deepEqual(
    departures.map(({ minutes }) => minutes),
    [125],
  );
  assert.equal(calls.length, 1);
  assert.equal(formatRoutes(await describeStop('2273', { now: NOW })), '1 → Carrefour Estrie');
});

test('a station has no departure of its own: it is asked with its quays', async () => {
  for (const [code, quay] of [
    ['6000', '6004'],
    ['7000', '7002'],
    ['8000', '8003'],
  ]) {
    const calls = stubFetch({ '/v5/stoptimes': crossing([], [{ minutes: 6, stopId: quay }]) });
    assert.equal((await stopTimes(code, { now: NOW })).departures.length, 1);
    assert.equal(calls.length, 1);
    restoreFetch();
  }
});

test('headsigns lose the route they repeat', () => {
  assert.equal(tidyHeadsign('3 Main/To Marine Dr Station', '3'), 'Main/To Marine Dr Station');
  assert.equal(tidyHeadsign('Canada Line To YVR-Airport', 'Canada Line'), 'YVR-Airport');
  assert.equal(tidyHeadsign('UBC', '99'), 'UBC');
  assert.equal(tidyHeadsign('99', '99'), '99');
  assert.equal(tidyHeadsign('Hospital ~ Hôpital', '45'), 'Hospital / Hôpital');
});

test('scheduled departures have the shape of the real-time board', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: -5 },
      { minutes: 4, routeId: '7', shortName: '7', headsign: 'Université de Sherbrooke' },
      { minutes: 2 },
    ]),
  });
  const { departures: board } = await scheduledDepartures({ id: '5100', routes: [] }, { now: NOW });
  assert.deepEqual(
    board.map(({ route, minutes, realtime, headsign }) => [route, minutes, realtime, headsign]),
    [
      ['1', 2, false, 'Carrefour Estrie'],
      ['7', 4, false, 'Université de Sherbrooke'],
    ],
  );
  const { departures: filtered } = await scheduledDepartures(
    { id: '5100', routes: ['7'] },
    { now: NOW },
  );
  assert.deepEqual(
    filtered.map((departure) => departure.route),
    ['7'],
  );
});

test('a stop description is cached for a day, and survives a failed refresh', async () => {
  const calls = stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: 1, routeId: '7', shortName: '7', headsign: 'Université de Sherbrooke' },
      { minutes: 2 },
      { minutes: 3 },
    ]),
  });
  const description = await describeStop('5100', { now: NOW });
  assert.equal(formatRoutes(description), '1 → Carrefour Estrie, 7 → Université de Sherbrooke');
  assert.equal(description.name, 'King / Wellington');
  assert.deepEqual(description.trips.get('T0'), {
    route: '7',
    headsign: 'Université de Sherbrooke',
  });
  await describeStop('5100', { now: NOW + 3_600_000 });
  assert.equal(calls.length, 1);
  assert.equal(knownStop('5100'), description);

  restoreFetch();
  stubFetch({ '/v5/stoptimes': { status: 503, body: 'down' } });
  const stale = await describeStop('5100', { now: NOW + 2 * 86_400_000 });
  assert.equal(stale, description);
  assert.equal(await describeStop('00000', { now: NOW }), null);
});

test('a route serving both directions lists both', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(NOW, [
      { minutes: 1, headsign: 'West' },
      { minutes: 2, headsign: 'East' },
      { minutes: 3, headsign: 'West' },
    ]),
  });
  assert.equal(formatRoutes(await describeStop('5100', { now: NOW })), '1 → West/East');
});

test('distances', () => {
  assert.equal(distanceMeters(HOME, HOME), 0);
  const oneKmNorth = { lat: HOME.lat + 1 / 111.2, lon: HOME.lon };
  assert.ok(Math.abs(distanceMeters(HOME, oneKmNorth) - 1000) < 5);
});
