// -----------------------------------------------------------------------------
// Devices: discovery payloads, polling, publication, manifest actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { ALERTS_PATH, alertsFeed, stopTimesPayload } from './helpers/fixtures.js';
import { GLADYS_POLL_FREQUENCIES_MS, normalizeConfig } from '../src/config.js';
import {
  ACTIONS,
  buildBlueprints,
  buildDiscoveredDevices,
  pollDevice,
  refreshDeviceNow,
} from '../src/devices/index.js';
import { NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { assertCoreDevice } from './helpers/coreFeature.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { clearStateCache } from '../src/devices/stateCache.js';
import { clearPublishReports } from '../src/devices/publish.js';
import { clearReadings } from '../src/devices/readings.js';
import { clearSceneMemory } from '../src/scenes/triggers.js';
import { clearStopAlerts } from '../src/api/stopAlerts.js';
import { clearTransitousCache, clearTransitousPauses } from '../src/api/transitous.js';
import { clearSuggestions } from '../src/devices/suggestions.js';

const config = normalizeConfig({
  stops: '5100, 552@7:Bus du travail',
  max_departures: 2,
});

function routes(extra = {}) {
  return {
    '/v5/stoptimes': stopTimesPayload(Date.now(), [{ minutes: 3.5 }]),
    [ALERTS_PATH]: alertsFeed(Date.now(), [{ stopId: '552', routeId: '7' }]),
    ...extra,
  };
}

beforeEach(() => {
  clearPollSchedule();
  clearStateCache();
  clearPublishReports();
  clearReadings();
  clearSceneMemory();
  clearStopAlerts();
  clearTransitousCache();
  clearTransitousPauses();
  clearSuggestions();
});
afterEach(() => restoreFetch());

test('one device per watched stop, and no line device in Sherbrooke', () => {
  const gladys = createFakeGladys();
  const devices = buildDiscoveredDevices(
    gladys,
    normalizeConfig({ ...config, api_key: 'k', watch_lines: true }),
  );
  assert.deepEqual(
    devices.map((device) => device.name),
    ['STS – King / Wellington', 'Bus du travail'],
  );
  assert.deepEqual(
    devices.map((device) => device.external_id),
    ['transit-stop:5100', 'transit-stop:552@7'],
  );
});

test('every discovery payload is one the core accepts', () => {
  const gladys = createFakeGladys();
  for (const device of buildDiscoveredDevices(gladys, config)) {
    assert.ok(GLADYS_POLL_FREQUENCIES_MS.includes(device.poll_frequency), device.name);
    assert.equal(device.should_poll, true, `${device.name} must be scheduled by the core`);
    const ids = new Set();
    for (const feature of device.features) {
      // t_device_feature.min / max are NOT NULL in the core.
      assert.equal(typeof feature.min, 'number', `${feature.name} needs a min`);
      assert.equal(typeof feature.max, 'number', `${feature.name} needs a max`);
      assert.equal(feature.read_only, true);
      assert.ok(!ids.has(feature.external_id), `duplicate feature ${feature.external_id}`);
      ids.add(feature.external_id);
    }
  }
  // 2 departures x (minutes + route) + summary + alerts status and message.
  assert.equal(buildDiscoveredDevices(gladys, config)[0].features.length, 7);
});

test('every feature of every device kind has a numeric min and max and the other core fields', () => {
  const gladys = createFakeGladys();
  let features = 0;
  for (const language of ['en', 'fr']) {
    for (let max = 1; max <= 5; max += 1) {
      const cfg = normalizeConfig({ ...config, max_departures: max, language });
      for (const device of buildDiscoveredDevices(gladys, cfg)) {
        features += assertCoreDevice(device, `${device.name} ${max} ${language}`);
      }
    }
  }
  // Per language (no lines device, no bike share in Sherbrooke): two stops of
  // 2 x max + 1 + 2 alert features for max = 1..5. Written out, not computed
  // from the code under test.
  assert.equal(features, 2 * 2 * (5 + 7 + 9 + 11 + 13));
});

test('feature names follow the configured language, French by default', () => {
  const gladys = createFakeGladys();
  const [arret] = buildDiscoveredDevices(gladys, config);
  assert.equal(arret.features[0].name, 'Prochain passage');
  const [stop] = buildDiscoveredDevices(gladys, normalizeConfig({ ...config, language: 'en' }));
  assert.equal(stop.features[0].name, 'Next departure');
});

test('polling a stop publishes the timetable, every 2 minutes at most', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  const [stop] = buildDiscoveredDevices(gladys, config);
  assert.equal(stop.poll_frequency, 60_000);
  assert.equal(buildBlueprints(gladys, config)[0].pollIntervalMs(config), 120_000);

  await pollDevice(gladys, { external_id: 'transit-stop:5100' }, config);
  const byFeature = Object.fromEntries(
    gladys.published.map((state) => [state.featureExternalId, state.state ?? state.text]),
  );
  assert.ok([2, 3].includes(byFeature['transit-stop:5100:departure_1']));
  assert.equal(byFeature['transit-stop:5100:departure_1_route'], '1');
  assert.equal(byFeature['transit-stop:5100:departure_2'], NO_DEPARTURE_MINUTES);
  assert.match(byFeature['transit-stop:5100:departures'], /^1 ~[23] min$/);
  // The alerts feed names stop 552 only: 5100 runs normally.
  assert.equal(byFeature['transit-stop:5100:alert_status'], 'Normal');
  assert.equal(byFeature['transit-stop:5100:alert_message'], '');
  assert.deepEqual(calls.map((call) => new URL(call.url).host).sort(), [
    'api.transitous.org',
    'gtfs.sts.qc.ca:8443',
  ]);
});

test('the ticks inside the refresh interval do not read again', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  const transitous = () => calls.filter((call) => call.url.includes('transitous')).length;
  const alerts = () => calls.filter((call) => call.url.includes(ALERTS_PATH)).length;
  await pollDevice(gladys, { external_id: 'transit-stop:5100' }, config);
  await pollDevice(gladys, { external_id: 'transit-stop:5100' }, config);
  assert.equal(transitous(), 1);
  assert.equal(alerts(), 1);

  // A device just created is read right away, whole; the alerts feed, read
  // a moment ago, is not read again.
  const before = gladys.published.length;
  await refreshDeviceNow(gladys, { external_id: 'transit-stop:5100' }, config);
  assert.equal(transitous(), 2);
  assert.equal(alerts(), 1);
  assert.equal(gladys.published.length - before, 7);
});

test('a device removed from the configuration is ignored', async () => {
  const calls = stubFetch({});
  await pollDevice(createFakeGladys(), { external_id: 'transit-stop:00000' }, config);
  assert.equal(calls.length, 0);
});

test('a stop code missing from the stop table says so', async () => {
  const unknown = normalizeConfig({ stops: '99999' });
  const [blueprint] = buildBlueprints(createFakeGladys(), unknown);
  await assert.rejects(blueprint.read(unknown), (err) =>
    /n’est pas dans la liste des arrêts STS/.test(err.userMessage.fr),
  );
});

test('no key test without a real-time feed; the searches are there', () => {
  assert.deepEqual(Object.keys(ACTIONS), ['search_stops']);
});

test('search_stops lists the codes with the directions of their routes', async () => {
  stubFetch(routes());
  const message = await ACTIONS.search_stops(createFakeGladys(), {
    fields: { query: '5100' },
    config,
  });
  assert.match(message.fr, /^Collez un code dans « Arrêts »/);
  assert.match(message.fr, /5100 — King \/ Wellington \(1 → Carrefour Estrie\)/);
});

test('a created device keeps refreshing once it is neither typed nor suggested', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const empty = normalizeConfig({});
  gladys.devices = [
    {
      external_id: 'transit-stop:5100@1',
      name: 'Mon bus',
      params: [
        { name: 'stop_code', value: '5100' },
        { name: 'routes', value: '1' },
      ],
    },
  ];
  assert.deepEqual(
    buildDiscoveredDevices(gladys, empty).map((device) => device.external_id),
    ['transit-stop:5100@1'],
  );
  await pollDevice(gladys, { external_id: 'transit-stop:5100@1' }, empty);
  assert.ok(gladys.published.some((state) => state.featureExternalId.endsWith(':departure_1')));
});
