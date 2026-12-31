// -----------------------------------------------------------------------------
// The stop table (gtfs/) and the script that generates it.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import {
  fold,
  normalizeRoute,
  routeLabel,
  searchStops,
  stopByCode,
  stopsNear,
} from '../src/api/stops.js';
import { NETWORK } from '../src/network.js';
import {
  buildStops,
  keepKeys,
  retiredKeys,
  parseCsv,
  routeLabel as gtfsRouteLabel,
  zipEntries,
} from '../scripts/update-stops.mjs';

test('a stop code gives its name, its position and its GTFS stop_ids', () => {
  const stop = stopByCode('5100');
  assert.equal(stop.name, 'King / Wellington');
  assert.deepEqual(stop.ids, ['5100']);
  assert.deepEqual(stop.query, ['5100']);
  assert.equal(stopByCode('00000'), null);
});

test('route ids become the labels riders use', () => {
  assert.equal(routeLabel('1'), '1');
  assert.equal(routeLabel('X800'), 'X800');
  assert.equal(routeLabel('nope'), null);
  assert.equal(normalizeRoute(' 099 '), '99');
  assert.equal(normalizeRoute('0'), '0');
  assert.equal(normalizeRoute('r4'), 'R4');
});

test('the stops near a point come closest first, within the radius', () => {
  const near = stopsNear({ lat: 45.4017, lon: -71.8892 }, 150);
  assert.ok(near.length > 0);
  assert.ok(near.every((stop) => stop.distance <= 150));
  assert.deepEqual(
    near.map((stop) => stop.distance),
    [...near.map((stop) => stop.distance)].sort((a, b) => a - b),
  );
  assert.ok(near.some((stop) => stop.code === '5100'));
});

test('the search matches every word of the query, or the code itself', () => {
  assert.deepEqual(
    // "Belvédère" and "belvedere" read the same.
    searchStops('belvedere sud centre sherbrooke').map((stop) => stop.code),
    ['518', '552'],
  );
  assert.equal(searchStops('5100')[0].code, '5100');
  assert.deepEqual(searchStops('   '), []);
  // The names that start with the query come first.
  assert.match(searchStops('king')[0].name, /^King/);
  assert.equal(fold('Côte-des-Neiges'), 'cote des neiges');
});

test('the CSV parser handles quotes, commas in fields and a byte order mark', () => {
  const rows = parseCsv('﻿stop_id,stop_name\r\n1,"Main St, ""North"""\n2,Plain\n');
  assert.deepEqual(rows, [
    { stop_id: '1', stop_name: 'Main St, "North"' },
    { stop_id: '2', stop_name: 'Plain' },
  ]);
});

test('the stop table groups the platforms of a station under its code', () => {
  const rows = parseCsv(
    [
      'stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station',
      'S,3009,RIDEAU,45.4262,-75.6917,1,',
      'A,3009,RIDEAU A,45.4261,-75.6916,0,S',
      'B,3009,RIDEAU B,45.4263,-75.6918,0,S',
      'E,,RIDEAU ENTRANCE,45.4263,-75.6918,2,S',
      'X,0513,WOODROFFE / STRANDHERD,45.27,-75.75,0,',
      'Y,0513,STRANDHERD / WOODROFFE,45.27,-75.75,0,',
      'Z,,NO CODE,45,-75,0,',
    ].join('\n'),
  );
  const stops = buildStops(rows, (row) => row.stop_name);
  assert.deepEqual(stops, [
    ['0513', 'WOODROFFE / STRANDHERD', 45.27, -75.75, ['X', 'Y'], ['X', 'Y']],
    ['3009', 'RIDEAU', 45.4262, -75.6917, ['S', 'A', 'B'], ['S']],
  ]);
  assert.equal(gtfsRouteLabel({ route_id: '1', route_short_name: '099' }), '99');
  assert.equal(
    gtfsRouteLabel({ route_id: '2', route_short_name: '', route_long_name: 'Expo Line' }),
    'Expo Line',
  );
});

test('the stations and the renumbered stops are asked by an id Transitous knows', () => {
  const table = JSON.parse(readFileSync(new URL('../gtfs/stops.json', import.meta.url), 'utf8'));
  // The table of 2026-12-08 asked for 6100, 7100, 8100 and `_merged_` ids: all gone.
  for (const code of ['1315', '1336', '6000', '7000', '8000']) {
    assert.deepEqual(stopByCode(code).query, [code]);
  }
  assert.ok(table.stops.every(([, , , , ids]) => ids.every((id) => !/_merged_/.test(id))));
  // The code of a station stands for all its quays, each quay has its own.
  const quays = Array.from({ length: 12 }, (_, index) => String(6001 + index));
  assert.deepEqual(stopByCode('6000').ids, ['6000', 'place_Cegep', ...quays]);
  assert.equal(stopByCode('6000').name, 'Station du Cégep');
  assert.deepEqual(stopByCode('6012').ids, ['6012']);
  assert.equal(stopByCode('6012').name, 'Station du Cégep - Quai L');
  assert.equal(stopByCode('8003').name, "Carrefour de l'Estrie - Quai C");
  // The GTFS gives the letter in its own column: the next table keeps these names.
  const quay = { stop_name: "Carrefour de l'Estrie", platform_code: 'C' };
  assert.equal(NETWORK.gtfs.stopName(quay), "Carrefour de l'Estrie - Quai C");
  assert.equal(NETWORK.gtfs.stopName({ ...quay, platform_code: '' }), "Carrefour de l'Estrie");
  // The stops the GTFS dropped keep their key: a device may watch them.
  const gone = ['203', '204', '2132', '2313', '2314', '2315', '2399', '2457', '3006', '3014'];
  assert.deepEqual(table.retired, gone);
  for (const code of gone) {
    const stop = stopByCode(code);
    assert.equal(stop.retired, true, code);
    // Known, never proposed.
    const proposed = [
      ...searchStops(code, { limit: 99 }),
      ...searchStops(stop.name, { limit: 99 }),
      ...stopsNear(stop, 300),
    ];
    assert.ok(!proposed.some((other) => other.code === code), code);
  }
  assert.equal(stopByCode('6000').retired, false);
  assert.equal(searchStops('6000')[0].code, '6000');
  assert.equal(stopsNear(stopByCode('6012'), 5)[0].distance, 0);
});

test('a new GTFS never changes nor drops a key of the table', () => {
  const row = (stop_id, stop_code, stop_name, lat, more = {}) => ({
    stop_id,
    stop_code,
    stop_name,
    stop_lat: String(lat),
    stop_lon: '-71.9',
    location_type: '0',
    parent_station: '',
    ...more,
  });
  const entry = (key, name, lat, ids, query = ids) => [key, name, lat, -71.9, ids, query];
  /** The table after the `rows` of a new GTFS. */
  const update = (rows, known) =>
    keepKeys(
      buildStops(rows, (r) => r.stop_name),
      rows,
      known,
    );

  // Merged ids become one, or change their number: the same stop.
  const merged = entry('1315', 'Galt', 45.4, ['1315_merged_1', '1315_merged_2']);
  assert.deepEqual(update([row('1315', '1315', 'Galt', 45.4004)], [merged]), {
    stops: [entry('1315', 'Galt', 45.4004, ['1315'])],
    unmatched: [],
  });

  // Gone from the GTFS: the entry stays, and is listed. A new stop is added.
  const gone = entry('204', 'Élisabeth', 45.41, ['204']);
  assert.deepEqual(update([row('99', '99', 'New', 45.42)], [gone]), {
    stops: [entry('99', 'New', 45.42, ['99']), gone],
    unmatched: ['204'],
  });

  // Never proposed any more, unless its stop_id is still there, whatever its suffix.
  assert.deepEqual(retiredKeys([gone, merged], [row('1315', '9', 'Galt', 45.4)]), ['204']);
  assert.deepEqual(retiredKeys([merged], [row('1315_merged_7', '9', 'Galt', 45.4)]), []);

  // One stop_id for another place: 0.002° is 222 m, 0.01° 1.1 km.
  const old = entry('7', 'King / Wellington', 45.4, ['7']);
  const moved = (name, lat, id = '7') => update([row(id, '7', name, lat)], [old]).unmatched;
  assert.deepEqual(moved('KING - Wellington', 45.402), []);
  assert.deepEqual(moved('Other', 45.4005), []);
  assert.deepEqual(moved('Other', 45.402), ['7']);
  assert.deepEqual(moved('King / Wellington', 45.41), ['7']);
  assert.deepEqual(moved('King / Wellington', 45.4, '8'), ['7']);
  assert.deepEqual(update([row('7', '7', 'Other', 45.402)], [old]).stops, [old]);

  // A stop whose code changed keeps the key in place, once.
  assert.deepEqual(update([row('7', '70', 'King / Wellington', 45.4)], [old]).stops, [old]);
  // Unless another stop of the table has that code already.
  const seventy = entry('70', 'King / Wellington', 45.4, ['7']);
  assert.deepEqual(update([row('7', '70', 'King / Wellington', 45.4)], [old, seventy]), {
    stops: [old, seventy],
    unmatched: ['7'],
  });

  // A code that stood for a station still does once each quay has its own code.
  const parent = { parent_station: 'P' };
  const rows = [
    row('6000', '6000', 'Cégep', 45.4, parent),
    row('6001', '6001', 'Cégep A', 45.4, parent),
    row('6002', '6002', 'Cégep B', 45.4, parent),
    row('door', '', 'Entrance', 45.4, { ...parent, location_type: '2' }),
    row('P', '', 'Cégep', 45.4, { location_type: '1' }),
  ];
  const station = [
    entry('6000', 'Cégep', 45.4, ['6100', '6000', '6001'], ['6100']),
    entry('6001', 'Cégep A', 45.4, ['6001']),
  ];
  const { stops, unmatched } = update(rows, station);
  assert.deepEqual(stops, [
    entry('6000', 'Cégep', 45.4, ['6000', 'P', '6001', '6002'], ['6000']),
    entry('6001', 'Cégep A', 45.4, ['6001']),
    entry('6002', 'Cégep B', 45.4, ['6002']),
  ]);
  assert.deepEqual(unmatched, []);
  // The same archive again changes nothing.
  assert.deepEqual(update(rows, stops).stops, stops);
});

test('the ZIP reader finds a deflated file in an archive', () => {
  const name = Buffer.from('stops.txt');
  const content = Buffer.from('stop_id\n1\n');
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const centralOffset = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(centralOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, end]);
  const entries = zipEntries(zip);
  assert.equal(entries.get('stops.txt')().toString(), 'stop_id\n1\n');
  assert.throws(() => zipEntries(Buffer.alloc(40)), /Not a ZIP/);
});
