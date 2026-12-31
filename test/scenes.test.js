// -----------------------------------------------------------------------------
// Scene triggers (computed between two polls) and scene actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { stopTimesPayload } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearReadings } from '../src/devices/readings.js';
import {
  bikeStationEvents,
  clearSceneMemory,
  departureCrossings,
  lineEvents,
  SCENE_TRIGGERS,
} from '../src/scenes/triggers.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import {
  clearTransitousCache,
  clearTransitousPauses,
  scheduledDepartures,
} from '../src/api/transitous.js';
import { LINE_STATUS } from '../src/api/lines.js';
import { NETWORK } from '../src/network.js';

const config = normalizeConfig({ stops: '5100', language: 'fr' });

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearReadings();
  clearSceneMemory();
  clearTransitousCache();
  clearTransitousPauses();
});
afterEach(() => restoreFetch());

const NOW = Date.UTC(2027, 0, 5, 11) / 1000;
const bus = (run, minutes) => ({
  run,
  passage: run,
  route: 'R',
  minutes,
  time: NOW + minutes * 60,
});

/** The thresholds that fire, read after read. */
const crossed = (...boards) => {
  const passages = [];
  return boards.map((board) =>
    departureCrossings(passages, board, NOW).map(({ threshold }) => threshold),
  );
};

test('a bus is followed by its passage: every threshold it crosses fires once', () => {
  assert.deepEqual(crossed([bus('A', 11)], [bus('A', 4)]), [[], [5, 10]]);
  assert.deepEqual(crossed([bus('A', 6)], [bus('A', 5)]), [[], [5]]);
  // The next bus taking the place of the one that left is not a crossing.
  assert.deepEqual(crossed([bus('A', 1)], [bus('B', 9)]), [[], []]);
  // A bus appearing on the board did not approach; put off, then it does.
  assert.deepEqual(crossed([], [bus('A', 2)], [bus('A', 4)], [bus('A', 3)]), [[], [], [], [3]]);
  // Without a trip it cannot be followed.
  assert.deepEqual(crossed([bus(undefined, 11)], [bus(undefined, 4)]), [[], []]);
});

test('an estimate going back and forth, or missing once, is one bus', () => {
  assert.deepEqual(crossed([bus('A', 6)], [bus('A', 5)], [bus('A', 6)], [bus('A', 5)]), [
    [],
    [5],
    [],
    [],
  ]);
  assert.deepEqual(crossed([bus('A', 6)], [], [bus('A', 4)]), [[], [], [5]]);
});

test('the same trip on another day is another bus', () => {
  const at = (minutes, now) => ({ ...bus('A', minutes), time: now + minutes * 60 });
  const passages = [];
  const read = (now, ...minutes) =>
    departureCrossings(
      passages,
      minutes.map((wait) => at(wait, now)),
      now,
    ).map(({ threshold }) => threshold);
  // Today's and tomorrow's, listed together.
  assert.deepEqual(read(NOW, 6, 1446), []);
  assert.deepEqual(read(NOW + 60, 5, 1445), [5]);
  assert.deepEqual(read(NOW + 120, 4, 1444), []);
  assert.equal(passages.length, 2);
  // A day later, tomorrow's is the one that approached.
  assert.deepEqual(read(NOW + 86_400, 6), [10, 15]);
  assert.deepEqual(read(NOW + 86_460, 5), [5]);
  // The one of the day before is forgotten.
  assert.equal(passages.length, 1);
});

test('line events: one per line whose status changed, unknown is a hole', () => {
  const lines = (statuses) =>
    Object.entries(statuses).map(([id, status]) => ({
      id,
      status,
      message: '',
      name: { en: id, fr: id },
    }));
  const { NORMAL, DISRUPTED, NOTICE, UNKNOWN } = LINE_STATUS;
  assert.deepEqual(
    lineEvents(
      { lines: lines({ 1: NORMAL, 2: DISRUPTED, 4: NORMAL, 5: DISRUPTED }) },
      { lines: lines({ 1: DISRUPTED, 2: NORMAL, 4: NOTICE, 5: UNKNOWN }) },
    ).map(({ line, event }) => [line.id, event]),
    [
      ['1', 'disrupted'],
      ['2', 'restored'],
      ['4', 'notice'],
    ],
  );
});

test('a station leaving and coming back to the feed is one event each way', () => {
  const live = { bikes: 3, docks: 4, installed: true };
  const removed = { bikes: 0, docks: 0, installed: false, absent: true };
  assert.deepEqual(bikeStationEvents(live, removed), ['out_of_service']);
  assert.deepEqual(bikeStationEvents(removed, removed), []);
  assert.deepEqual(bikeStationEvents(removed, live), ['back_in_service']);
  // Already out of service before it was removed: nothing new to announce.
  assert.deepEqual(bikeStationEvents({ ...live, installed: false }, removed), []);
});

test('bike station events', () => {
  assert.deepEqual(bikeStationEvents({ bikes: 2, docks: 0 }, { bikes: 0, docks: 2 }), [
    'no_bike',
    'docks_back',
  ]);
  assert.deepEqual(bikeStationEvents({ installed: true }, { installed: false }), [
    'out_of_service',
  ]);
  assert.deepEqual(bikeStationEvents({}, { bikes: 0 }), []);
});

test('the departure trigger follows the trips of the timetable', async () => {
  const gladys = createFakeGladys();
  const now = Date.now();
  // The same passage of the timetable, 7.5 then 4.5 minutes away.
  const at = (delayMinutes) => ({
    '/v5/stoptimes': stopTimesPayload(now, [{ minutes: 7.5, delayMinutes }]),
  });
  stubFetch(at(0));
  await pollDevice(gladys, { external_id: 'transit-stop:5100' }, config);
  restoreFetch();
  stubFetch(at(-3));
  clearPollSchedule();
  clearTransitousCache();
  clearTransitousPauses();
  await pollDevice(gladys, { external_id: 'transit-stop:5100' }, config);

  assert.deepEqual(gladys.sceneEvents, [
    {
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: {
        stop: 'transit-stop:5100',
        stop_name: 'STS – King / Wellington',
        route: '1',
        threshold: '5',
        minutes: 4,
      },
    },
  ]);
});

test('the timetable: the same trip on several days, or twice in one run', async () => {
  const start = NOW * 1000;
  const once = [15, 10, 5, 3, 2, 1];
  /** `late`: the seconds the bus loses a minute; `edit` changes an entry. */
  const thresholds = async (days, waits, minutes, { late = 0, edit = () => {} } = {}) => {
    const payload = stopTimesPayload(
      start,
      waits.map((wait) => ({ minutes: wait })),
    );
    // One trip_id, as Transitous writes it.
    payload.stopTimes.forEach((entry, index) => {
      entry.tripId = `${days[index]}_06:02_${NETWORK.transitousPrefix}13389030`;
      edit(entry);
    });
    const passages = [];
    const fired = [];
    for (let minute = 0; minute <= minutes; minute += 1) {
      const now = start + minute * 60_000;
      for (const [index, { place }] of payload.stopTimes.entries()) {
        const due = start + waits[index] * 60_000 + minute * late * 1000;
        place.departure = new Date(due).toISOString();
      }
      restoreFetch();
      // A stop known under several ids: the first one answers.
      let asked = 0;
      stubFetch({
        '/v5/stoptimes': () => ((asked += 1) === 1 ? payload : { stopTimes: [] }),
      });
      const { departures } = await scheduledDepartures({ id: '5100', routes: [] }, { now });
      fired.push(...departureCrossings(passages, departures, now / 1000));
    }
    restoreFetch();
    return fired.map(({ threshold }) => threshold);
  };
  assert.deepEqual(await thresholds(['20270105', '20270106'], [17.5, 1457.5], 20), once);
  assert.deepEqual(await thresholds(['20270105', '20270105'], [17.5, 47.5], 20), once);
  const loop = [['20270105', '20270105'], [17.5, 47.5], 50];
  assert.deepEqual(await thresholds(...loop), [...once, ...once]);
  // Without the scheduled time, the calls are told apart as well.
  const edit = ({ place }) => delete place.scheduledDeparture;
  assert.deepEqual(await thresholds(...loop, { edit }), [...once, ...once]);
  // A bus getting later and later keeps its passage.
  assert.deepEqual(await thresholds(['20270105'], [7.5], 12, { late: 20 }), [5, 3, 2, 1]);
  // Without a trip a bus cannot be followed.
  const noTrip = (entry) => delete entry.tripId;
  assert.deepEqual(await thresholds(...loop, { edit: noTrip }), []);
});

test('scene action get_next_departures reads now and filters by route', async () => {
  stubFetch({
    '/v5/stoptimes': stopTimesPayload(Date.now(), [
      { minutes: 1.5, routeId: '1-6', shortName: '6', headsign: "Terminus Place-D'Youville" },
      { minutes: 6.5 },
    ]),
  });
  const outputs = await SCENE_ACTIONS.get_next_departures(createFakeGladys(), {
    // "001" reads as the 1.
    fields: { stop: 'transit-stop:5100', route: '001' },
    config,
  });
  assert.deepEqual(outputs, {
    route: '1',
    minutes: 6,
    following_minutes: null,
    summary: '1 ~6 min',
    count: 1,
  });
});

test('no line status in Québec: the action is not registered', () => {
  assert.equal(SCENE_ACTIONS.get_line_status, undefined);
});
