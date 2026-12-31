// -----------------------------------------------------------------------------
// Regenerate gtfs/stops.json, gtfs/routes.json and gtfs/calendar.json (the
// last service day of the timetable: a hint in a message of
// src/api/transitous.js, never a verdict) from the
// operator's static GTFS (`npm run update-stops`).
//
// Why a table shipped with the image rather than a lookup at run time: the
// number riders know is the stop CODE written on the sign ("Stop #50040"),
// while every feed — the real-time one, Transitous — speaks GTFS stop_id, an
// internal number. Nothing keyless answers "which stop_id is code 50040", and
// the static GTFS is a 16 to 70 MB archive: too much to download in a 256 MB
// container to read a 2 MB file out of it. The table also makes the stop
// search and the "near my home" suggestions instant and free of any request.
//
// Stop ids and codes are stable across the operator's schedule changes; run
// this script before a release when the operator adds stops (a code missing
// from the table is reported to the user as unknown). The keys of the table in
// place are kept (`keepKeys`). `npm run update-stops -- <file.zip>` reads an
// archive already downloaded.
//
// No dependency: the archive is read with a minimal ZIP reader (central
// directory + raw inflate, both in node:zlib's reach) and a CSV parser that
// handles the quoted fields of GTFS.
// -----------------------------------------------------------------------------

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { NETWORK } from '../src/network.js';
import { USER_AGENT } from '../src/api/http.js';
import { distanceMeters, fold } from '../src/api/stops.js';

/**
 * The files of a ZIP archive, by name, read on demand.
 * @param {Buffer} zip
 * @returns {Map<string, () => Buffer>}
 */
export function zipEntries(zip) {
  // The End Of Central Directory record closes the archive; a comment (up to
  // 64 KB) may follow it, hence the backward scan.
  let eocd = -1;
  for (let pos = zip.length - 22; pos >= Math.max(0, zip.length - 22 - 65_535); pos -= 1) {
    if (zip.readUInt32LE(pos) === 0x06054b50) {
      eocd = pos;
      break;
    }
  }
  if (eocd === -1) throw new Error('Not a ZIP archive (no end of central directory)');
  const count = zip.readUInt16LE(eocd + 10);
  let pos = zip.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let index = 0; index < count; index += 1) {
    if (zip.readUInt32LE(pos) !== 0x02014b50) throw new Error('Corrupt central directory');
    const method = zip.readUInt16LE(pos + 10);
    const compressedSize = zip.readUInt32LE(pos + 20);
    const nameLength = zip.readUInt16LE(pos + 28);
    const extraLength = zip.readUInt16LE(pos + 30);
    const commentLength = zip.readUInt16LE(pos + 32);
    const localOffset = zip.readUInt32LE(pos + 42);
    const name = zip.toString('utf8', pos + 46, pos + 46 + nameLength);
    entries.set(name, () => {
      const dataStart =
        localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
      const data = zip.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      throw new Error(`${name}: unsupported ZIP compression method ${method}`);
    });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * Rows of a CSV file as objects keyed by the header. Handles quoted fields,
 * doubled quotes and a UTF-8 byte order mark.
 * @param {string} text
 * @returns {Record<string, string>[]}
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((value) => value !== '')) rows.push(row);
  const [header = [], ...data] = rows;
  const keys = header.map((key) => key.trim());
  return data.map((values) =>
    Object.fromEntries(keys.map((key, index) => [key, (values[index] ?? '').trim()])),
  );
}

/**
 * The route label riders use: the short name without its leading zeros
 * (TransLink publishes "099" for the 99), else the long name ("Canada Line").
 * @param {Record<string, string>} route
 */
export function routeLabel(route) {
  const short = (route.route_short_name ?? '').replace(/^0+(?=.)/, '');
  return short || route.route_long_name || route.route_id;
}

/**
 * The stop table: one entry per stop code.
 *
 * A code may cover several GTFS stops: the platforms of a station share the
 * station's code at OC Transpo, and a station row (location_type 1) stands
 * for its platforms. `ids` lists every stop_id the real-time feed may use for
 * the code; `query` the ids to ask Transitous (the station when there is
 * one: Transitous answers for a station with the departures of its platforms).
 *
 * A 7th element, 1, marks a code whose every stop_id is in `scheduleOnly`:
 * the real-time feed leaves it out, its departures are the timetable.
 *
 * @param {Record<string, string>[]} rows of stops.txt
 * @param {(row: Record<string, string>) => string} stopName
 * @param {Set<string>} [scheduleOnly] stop_ids the real-time feed leaves out
 * @returns {([string, string, number, number, string[], string[]] |
 *   [string, string, number, number, string[], string[], 1])[]}
 *   [code, name, lat, lon, ids, query, scheduleOnly?]
 */
export function buildStops(rows, stopName, scheduleOnly = new Set()) {
  const byCode = new Map();
  const children = new Map();
  for (const row of rows) {
    // A station stands for its platforms (location_type 0), not for its
    // entrances (2): only a platform has departures.
    if (row.parent_station && ['', '0'].includes(row.location_type ?? '')) {
      const list = children.get(row.parent_station) ?? [];
      list.push(row.stop_id);
      children.set(row.parent_station, list);
    }
    // Entrances, generic nodes and boarding areas have no departures.
    if (!row.stop_code || !['', '0', '1'].includes(row.location_type ?? '')) continue;
    const list = byCode.get(row.stop_code) ?? [];
    list.push(row);
    byCode.set(row.stop_code, list);
  }
  const stops = [];
  for (const [code, group] of byCode) {
    const station = group.find((row) => row.location_type === '1');
    const main = station ?? group[0];
    const ids = new Set(group.map((row) => row.stop_id));
    if (station) {
      for (const child of children.get(station.stop_id) ?? []) ids.add(child);
    }
    const parents = new Set(group.map((row) => row.parent_station || row.stop_id));
    const query = station
      ? [station.stop_id]
      : parents.size === 1 && group.length > 1
        ? [...parents]
        : group.map((row) => row.stop_id);
    const entry = [
      code,
      stopName(main),
      Number(Number(main.stop_lat).toFixed(6)),
      Number(Number(main.stop_lon).toFixed(6)),
      [...ids],
      query,
    ];
    if ([...ids].every((id) => scheduleOnly.has(id))) entry.push(1);
    stops.push(entry);
  }
  return stops.sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }));
}

/**
 * The stop_id without the suffix some GTFS exports add when a stop differs from
 * one timetable period to the next: "1591_merged_94440" → "1591". The number
 * changes with every export, the rest does not.
 * @param {string} id
 */
const bareId = (id) => String(id).replace(/_merged_\d+$/, '');

/** A stop moved by less than this, with the same stop_id, is the same stop. */
const SAME_PLACE_METERS = 100;
/** With the same name too, it may have crossed a junction. */
const SAME_NAME_METERS = 500;

/** Whether two entries of the table are the same stop: stop_id, then name and position. */
function sameStop(old, stop) {
  const ids = new Set(old[4].map(bareId));
  if (!stop[4].some((id) => ids.has(bareId(id)))) return false;
  const [from, to] = [old, stop].map(([, , lat, lon]) => ({ lat, lon }));
  const limit = fold(old[1]) === fold(stop[1]) ? SAME_NAME_METERS : SAME_PLACE_METERS;
  return distanceMeters(from, to) <= limit;
}

/**
 * The new table with every key of the one in place: the key is in the external_id of
 * the devices, a key that changes or goes away is a device lost. A stop is
 * recognized by its stop_id, its name and its position; one that is not keeps its
 * old entry, and is listed for a human to look at.
 *
 * @template {[string, string, number, number, string[], string[], 1?]} Stop
 * @param {Stop[]} stops what `buildStops` made of the new GTFS
 * @param {Record<string, string>[]} rows of stops.txt
 * @param {Stop[]} known the table in place
 * @returns {{ stops: Stop[], unmatched: string[] }}
 */
export function keepKeys(stops, rows, known) {
  const table = new Map(stops.map((stop) => [stop[0], stop]));
  const keys = new Set(known.map(([key]) => key));
  const rowOf = new Map(rows.map((row) => [row.stop_id, row]));
  const unmatched = [];
  for (const old of known) {
    const [key, , , , oldIds] = old;
    let stop = table.get(key);
    if (!stop) {
      // The same stop behind another code: the key in place wins.
      const renamed = stops.filter((other) => !keys.has(other[0]) && sameStop(old, other));
      if (renamed.length === 1) {
        stop = [key, ...renamed[0].slice(1)];
        table.delete(renamed[0][0]);
      }
    }
    if (!stop || !sameStop(old, stop)) {
      table.set(key, old);
      unmatched.push(key);
      continue;
    }
    // A code that stood for a whole station still does, when the new GTFS gives
    // each quay a code of its own.
    const parent = rowOf.get(stop[4][0])?.parent_station;
    if (parent) {
      const quays = rows.filter(
        (row) => row.parent_station === parent && ['', '0'].includes(row.location_type ?? ''),
      );
      const others = quays.map((row) => row.stop_id).filter((id) => !stop[4].includes(id));
      if (others.some((id) => oldIds.includes(id))) {
        stop = stop.with(4, [...stop[4], parent, ...others]);
      }
    }
    table.set(key, stop);
  }
  return {
    stops: [...table.values()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })),
    unmatched,
  };
}

/**
 * The keys of the stops the GTFS has no more, none of their stop_ids being in it: known
 * for the devices of the users, never proposed.
 * @param {(string | number | string[])[][]} stops the table
 * @param {Record<string, string>[]} rows of stops.txt
 * @returns {string[]}
 */
export function retiredKeys(stops, rows) {
  const inGtfs = new Set(rows.map((row) => bareId(row.stop_id)));
  return stops
    .filter(([, , , , ids]) => !ids.some((id) => inGtfs.has(bareId(id))))
    .map(([key]) => key);
}

/**
 * The route table: route_id → label, plus the short name → label when no
 * route_id takes it. Calgary Transit versions its route_ids ("201-20786",
 * "201-20801" are the Red Line of two service periods) while its real-time
 * feeds name the route by its short name ("201").
 * @param {Record<string, string>[]} rows routes.txt
 * @returns {Record<string, string>}
 */
export function buildRoutes(rows) {
  const routes = new Map(rows.map((route) => [route.route_id, routeLabel(route)]));
  for (const route of rows) {
    const short = route.route_short_name ?? '';
    if (short && !routes.has(short)) routes.set(short, routeLabel(route));
  }
  return Object.fromEntries(
    [...routes].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })),
  );
}

/**
 * The stop_ids served by the trips of some routes. stop_times.txt is the big
 * file of a GTFS (200 MB at the TTC): it is scanned line by line rather than
 * parsed into objects, which would take gigabytes. Its fields are never
 * quoted in practice; a quoted line would only be missed, not misread.
 *
 * @param {string} trips the text of trips.txt
 * @param {string} stopTimes the text of stop_times.txt
 * @param {string[]} routeIds
 * @returns {Set<string>}
 */
export function stopsServedOnlyBy(trips, stopTimes, routeIds) {
  const routes = new Set(routeIds);
  const tripRoute = new Map(parseCsv(trips).map((trip) => [trip.trip_id, trip.route_id]));
  const lines = stopTimes.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = lines[0].split(',').map((key) => key.trim());
  const tripColumn = header.indexOf('trip_id');
  const stopColumn = header.indexOf('stop_id');
  const inside = new Set();
  const outside = new Set();
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i]) continue;
    const fields = lines[i].split(',');
    const stop = fields[stopColumn];
    (routes.has(tripRoute.get(fields[tripColumn])) ? inside : outside).add(stop);
  }
  return new Set([...inside].filter((stop) => !outside.has(stop)));
}

/** The archive: a file already downloaded (first argument), else the operator's. */
async function readArchive(url) {
  const file = process.argv[2];
  if (file) return readFileSync(file);
  console.log(`Downloading ${url}…`);
  // The operator's logs should name who downloads its archive.
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  const { url, stopName } = NETWORK.gtfs;
  const entries = zipEntries(await readArchive(url));
  const read = (name) => {
    const entry = entries.get(name);
    if (!entry) throw new Error(`${name} missing from the archive`);
    return parseCsv(entry().toString('utf8'));
  };

  const generated = new Date().toISOString().slice(0, 10);
  const scheduleOnly = NETWORK.gtfs.scheduleOnlyRoutes
    ? stopsServedOnlyBy(
        entries.get('trips.txt')().toString('utf8'),
        entries.get('stop_times.txt')().toString('utf8'),
        NETWORK.gtfs.scheduleOnlyRoutes,
      )
    : new Set();
  // A regional feed (ETS) also lists the stops of its neighbours: only the
  // operator's own are kept.
  const keepStop = NETWORK.gtfs.keepStop ?? (() => true);
  const rows = read('stops.txt').filter(keepStop);
  const known = existsSync('gtfs/stops.json')
    ? JSON.parse(readFileSync('gtfs/stops.json', 'utf8')).stops
    : [];
  const { stops, unmatched } = keepKeys(buildStops(rows, stopName, scheduleOnly), rows, known);
  const retired = retiredKeys(stops, rows);
  const routes = buildRoutes(read('routes.txt'));

  mkdirSync('gtfs', { recursive: true });
  // One stop per line: the diff of a regeneration then reads stop by stop.
  writeFileSync(
    'gtfs/stops.json',
    `{"generated":"${generated}","source":${JSON.stringify(url)},"stops":[\n` +
      stops.map((stop) => JSON.stringify(stop)).join(',\n') +
      `\n],"retired":${JSON.stringify(retired)}}\n`,
  );
  writeFileSync(
    'gtfs/routes.json',
    `${JSON.stringify({ generated, source: url, routes }, null, 1)}\n`,
  );
  const optional = (name) => (entries.has(name) ? read(name) : []);
  const serviceEnd = lastServiceDay(optional('calendar.txt'), optional('calendar_dates.txt'));
  writeFileSync(
    'gtfs/calendar.json',
    `${JSON.stringify({ generated, source: url, serviceEnd }, null, 1)}\n`,
  );
  console.log(
    `${stops.length} stop codes (${stops.filter((stop) => stop[6]).length} timetable only), ` +
      `${Object.keys(routes).length} routes written to gtfs/`,
  );
  if (unmatched.length > 0) {
    console.log(`Kept as they were, not in this GTFS: ${unmatched.join(', ')}`);
  }
  console.log(`Never proposed, their stop_id gone: ${retired.join(', ') || 'none'}`);
}

/**
 * The last service day of a GTFS timetable ("2026-12-20"): the latest
 * `end_date` of calendar.txt or added date of calendar_dates.txt, or null.
 * @param {Record<string, string>[]} calendar rows of calendar.txt
 * @param {Record<string, string>[]} calendarDates rows of calendar_dates.txt
 */
export function lastServiceDay(calendar = [], calendarDates = []) {
  const days = [
    ...calendar.map((row) => row.end_date),
    ...calendarDates.filter((row) => String(row.exception_type) === '1').map((row) => row.date),
  ].filter((day) => /^\d{8}$/.test(String(day ?? '')));
  if (days.length === 0) return null;
  const last = days.sort().at(-1);
  return `${last.slice(0, 4)}-${last.slice(4, 6)}-${last.slice(6, 8)}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
