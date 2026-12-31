// -----------------------------------------------------------------------------
// Transitous (https://transitous.org): the keyless half of the integration.
//
// Transitous is a free, community-run public transport routing service (MOTIS)
// that loads the operator's timetables — and, for some networks, its real-time
// feed — among a thousand other feeds. It needs no key, and it answers what
// the stop table (src/api/stops.js) cannot: which routes call at a stop, which
// way they go, and when the next ones leave.
//
// Its usage policy (https://transitous.org/api/) asks for a User-Agent naming
// the application and a contact (src/api/http.js sends it), for open-source,
// non-commercial use only, and to stay light: the stop descriptions are cached
// for a day, and the departures are only read when the user has no operator
// key (see src/devices/stop.js), never faster than every two minutes.
//
// Transitous ids are the GTFS ids prefixed with the feed (NETWORK.transitousPrefix).
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { discardBody, readBoundedJson, request, retryAfterMs } from './http.js';
import { readFileSync } from 'node:fs';
import { createBackoff, monotonicNow, PausedError } from './backoff.js';
import { NETWORK } from '../network.js';
import { normalizeRoute, routeLabel, stopByCode } from './stops.js';

const logger = createLogger({ name: 'transitous' });

export const TRANSITOUS_API_URL = 'https://api.transitous.org/api';

// What a stop is (the routes calling there) only changes with the operator's
// schedule, a few times a year: a day is plenty.
const DESCRIPTION_MAX_AGE_MS = 24 * 60 * 60_000;

/** Error of the Transitous API. */
export class TransitousError extends Error {
  /**
   * @param {string} message
   * @param {{ userMessage?: { en: string, fr: string }, status?: number }} [options]
   *   `userMessage`: what the status line tells the user; `status`: the HTTP status
   */
  constructor(message, { userMessage, status } = {}) {
    super(message);
    this.name = 'TransitousError';
    this.status = status;
    if (userMessage) this.userMessage = userMessage;
  }
}

// --- An empty board that is not the night -------------------------------------
//
// Transitous answers an empty list both at night and when it has lost the
// operator's timetable (a feed not renewed). An empty board is never believed
// on its own: a second request for the same stop at noon of the next service
// day (`time`, ISO 8601, of `/v5/stoptimes`: "Optional. Defaults to the
// current time", MOTIS openapi.yaml) tells them apart. With departures then,
// the empty board is the night (or the weekend of a weekday route) and reads
// "no departure"; empty too, Transitous has no timetable for the stop and the
// departures are unknown (a TransitousError, which becomes an outage).
// MOTIS walks the days forward to the end of its timetable for the `n`
// departures asked (src/endpoints/stop_times.cc, `static_ev_iterator`), so
// noon tomorrow also finds the Monday buses of a Friday night.
//
// No date written in the code decides it: gtfs/calendar.json (the last day of
// the STS calendar, written by `npm run update-stops`) is only a hint added
// to the message of an empty probe.
//
// The probe answer is believed for NIGHT_BELIEVED_MS at most (monotonic
// clock), so a stop read every two minutes all night costs one probe, not one
// per read; a departure on the board ends the belief.

/** The operator's time zone: its service days are local days. */
export const SERVICE_TIME_ZONE = 'America/Toronto';
/** A service day ends at 04:00 local (trips after midnight belong to it). */
const SERVICE_DAY_END_HOURS = 4;
/** The longest an empty board is believed after a probe with departures. */
export const NIGHT_BELIEVED_MS = 6 * 60 * 60_000;

/** @type {string | null | undefined} the last day of the shipped timetable */
let serviceEnd;

/** The last service day of the timetable shipped in gtfs/ (a hint), or null. */
export function timetableEnd() {
  if (serviceEnd === undefined) {
    try {
      const raw = JSON.parse(
        readFileSync(new URL('../../gtfs/calendar.json', import.meta.url), 'utf8'),
      );
      serviceEnd = /^\d{4}-\d{2}-\d{2}$/.test(raw?.serviceEnd) ? raw.serviceEnd : null;
    } catch {
      serviceEnd = null;
    }
  }
  return serviceEnd;
}

/** Replace the end of the timetable (tests; undefined reads the file again). */
export function setTimetableEnd(value) {
  serviceEnd = value;
}

/** The parts of a wall-clock time in the operator's time zone. */
function localParts(now) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: SERVICE_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(now))
      .map(({ type, value }) => [type, value]),
  );
}

/**
 * The service day of a wall-clock time, in the operator's time zone
 * ("2026-12-20"): until 04:00, still the day before.
 * @param {number} now ms
 */
export function serviceDay(now) {
  const parts = localParts(now);
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  if (Number(parts.hour) >= SERVICE_DAY_END_HOURS) return day;
  // Before 04:00 local: the day before (computed on the date alone, so a
  // change of time that night does not move it).
  const previous = new Date(`${day}T12:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

/**
 * Noon (local) of the service day after the one of `now`, in ms: the instant
 * the probe of an empty board asks about. Noon never falls in a change of
 * time, so one correction of the UTC guess is exact.
 * @param {number} now ms
 */
export function nextServiceNoon(now) {
  const next = new Date(`${serviceDay(now)}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const guess = next.getTime();
  return guess + (12 - Number(localParts(guess).hour)) * 60 * 60_000;
}

/** Whether the shipped timetable has run out at `now` (wall clock, ms): a hint. */
export function timetableOver(now) {
  const end = timetableEnd();
  return Boolean(end) && serviceDay(now) > end;
}

/** @type {Map<string, number>} until when (monotonic) an empty board is the night */
const nightUntil = new Map();

/** The end of a board when Transitous does not know every stop_id of the code. */
export const PARTIAL_BOARD = {
  en: 'Incomplete list: Transitous does not know every platform.',
  fr: 'Liste incomplète : Transitous ne connaît pas tous les quais.',
};

/** A stop_id Transitous does not know: closed, or numbered anew since this release. */
const UNKNOWN_AT_TRANSITOUS = {
  en: 'Transitous does not know this stop: it is closed, or it has a new number that an update of the integration will bring.',
  fr: 'Transitous ne connaît pas cet arrêt : il est supprimé, ou il a un nouveau numéro qu’une mise à jour de l’intégration apportera.',
};

/** The other platforms have nothing: whether a bus comes is unknown. */
const NOTHING_KNOWN = {
  en: 'Transitous does not know every platform of this stop, and has no departure at the others: the next ones are unknown.',
  fr: 'Transitous ne connaît pas tous les quais de cet arrêt, et n’a aucun passage aux autres : les prochains sont inconnus.',
};

/**
 * Check an empty board by a second request at noon of the next service day:
 * departures then, it is the night; none, an error.
 * @param {{ code: string, ids: string[], query: string[] }} stop
 * @param {number} count
 * @param {number} now wall clock, ms
 */
async function checkEmptyBoard(stop, count, now) {
  const { code } = stop;
  if (monotonicNow() < (nightUntil.get(code) ?? -Infinity)) return;
  nightUntil.delete(code);
  const at = nextServiceNoon(now);
  const later = await Promise.all(stop.query.map((id) => stopTimesAt(id, count, stop, at)));
  if (later.some((departures) => departures.length > 0)) {
    nightUntil.set(code, monotonicNow() + NIGHT_BELIEVED_MS);
    return;
  }
  const day = serviceDay(at);
  const end = timetableOver(at) ? timetableEnd() : null;
  throw new TransitousError(
    `No departure at stop ${code}, now nor at noon on ${day}` +
      (end ? ` (the shipped STS calendar ended on ${end})` : ''),
    {
      userMessage: {
        en:
          `Transitous has no ${NETWORK.operator} departure at this stop, now nor tomorrow noon: its timetable is missing.` +
          (end ? ` The STS calendar known to the integration ended on ${end}.` : ''),
        fr:
          `Transitous n’a aucun passage ${NETWORK.operator} à cet arrêt, ni maintenant ni demain midi : son horaire manque.` +
          (end ? ` L’horaire STS connu de l’intégration finissait le ${end}.` : ''),
      },
    },
  );
}

// A departures board is a few kilobytes; a megabyte is something else.
export const TRANSITOUS_MAX_BYTES = 1024 * 1024;

// The pauses after a refusal (src/api/backoff.js): a 429 pauses every
// Transitous request, a 5xx only the request it answered (one stop).
const pauses = createBackoff();
const RATE_LIMIT_KEY = '*';

/**
 * @param {string} path
 * @param {string} [pauseKey] what a 5xx pauses: one stop, whatever the number
 *   of departures asked (the board and the description share it)
 */
async function getJson(path, pauseKey = path) {
  const what = `Transitous ${path.split('?')[0]}`;
  const left = Math.max(pauses.remaining(RATE_LIMIT_KEY), pauses.remaining(pauseKey));
  if (left > 0) {
    throw new TransitousError(new PausedError(what, left).message);
  }
  const response = await request(`${TRANSITOUS_API_URL}${path}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    await discardBody(response);
    if (response.status === 429) {
      pauses.fail(RATE_LIMIT_KEY, retryAfterMs(response));
    } else if (response.status >= 500) {
      pauses.fail(pauseKey, retryAfterMs(response));
    }
    throw new TransitousError(`${what} answered HTTP ${response.status}`, {
      status: response.status,
      ...(response.status === 404 ? { userMessage: UNKNOWN_AT_TRANSITOUS } : {}),
    });
  }
  try {
    const payload = await readBoundedJson(response, TRANSITOUS_MAX_BYTES);
    pauses.succeed(pauseKey);
    pauses.succeed(RATE_LIMIT_KEY);
    return payload;
  } catch (err) {
    throw new TransitousError(`${what}: ${err.message}`);
  }
}

/**
 * The GTFS id behind a Transitous id: `ca-bc-TransLink_6637` → `6637`. Trip
 * ids carry a date before the prefix (`20261011_04:31_ca-bc-TransLink_1551`).
 * @param {unknown} transitousId
 */
export function gtfsId(transitousId) {
  const value = String(transitousId ?? '');
  const at = value.lastIndexOf(NETWORK.transitousPrefix);
  return at === -1 ? value : value.slice(at + NETWORK.transitousPrefix.length);
}

/**
 * The label of the route of a Transitous stop time: the one of the stop table
 * for its route_id, else the names Transitous gives.
 * @param {object} entry
 * @returns {string}
 */
function entryRoute(entry) {
  return String(
    routeLabel(gtfsId(entry?.routeId)) ||
      String(entry?.routeShortName ?? '').replace(/^0+(?=.)/, '') ||
      entry?.routeLongName ||
      entry?.displayName ||
      '',
  );
}

/**
 * A headsign without the route it repeats: TransLink writes "3 Main/To Marine
 * Dr Station" and "Canada Line To YVR-Airport", which a board already showing
 * the route reads as "Main/To Marine Dr Station" and "YVR-Airport"; the TTC
 * "Line 1 (Yonge-University) towards Finch Station", read as "Finch Station".
 * @param {string} headsign
 * @param {string} route
 */
export function tidyHeadsign(headsign, route) {
  let value = String(headsign ?? '').trim();
  const prefix = `${route} `;
  if (route && value.toLowerCase().startsWith(prefix.toLowerCase())) {
    value = value.slice(prefix.length);
  }
  // OC Transpo writes both languages, "Hospital ~ Hôpital": the "~" would
  // read as the scheduled-time mark of the boards.
  value = value.replace(/\s+~\s+/g, ' / ');
  // The TTC writes the direction, the route and its name before the
  // destination: "East - 114 Queens Quay East towards Carlaw".
  const towards = /\btowards\s+(.+)$/i.exec(value);
  if (towards) value = towards[1];
  // Calgary Transit writes its headsigns in capitals, "RICHMOND RD SW": they
  // read better as "Richmond Rd SW" (the city quadrants stay in capitals).
  // Opt-in: elsewhere a headsign in capitals is an acronym, "UBC".
  if (NETWORK.titleCaseHeadsigns && !/[a-z]/.test(value)) {
    value = value
      .toLowerCase()
      .replace(/(^|[\s/(-])\p{L}/gu, (letter) => letter.toUpperCase())
      .replace(/\b(Nw|Ne|Sw|Se)\b/g, (quadrant) => quadrant.toUpperCase());
  }
  return value.replace(/^to\s+/i, '').trim() || String(headsign ?? '').trim();
}

// Only the stop itself: by default Transitous answers for the stops around it
// too (the other quays, the next crossing), and a busy one fills the answer: the
// quiet stop next to it would read as empty.
const THIS_STOP_ONLY = '&radius=5&exactRadius=true';

/**
 * Whether a code stands for a whole station: asked by one id, its buses leave
 * from others. Asked alone, that id has no departure of its own.
 * @param {{ ids: string[], query: string[] }} stop
 */
const isStation = (stop) => stop.ids.length > stop.query.length;

/**
 * The next departures at one Transitous stop id, restricted to the GTFS stops
 * of the code: a station is asked with the stops around it, and some of them
 * are not its quays.
 * @param {string} id GTFS stop_id (a station answers for its platforms)
 * @param {number} count
 * @param {{ ids: string[], query: string[] }} stop the code: the GTFS stop_ids the
 *   departures may leave from, and the ones asked
 * @param {number} [at] wall clock, ms: the departures from then (default: now)
 */
async function stopTimesAt(id, count, stop, at) {
  const ids = new Set(stop.ids);
  // `time`: RFC 3339 date-time, whole seconds.
  const time =
    at === undefined ? '' : `&time=${new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z')}`;
  const payload = await getJson(
    `/v5/stoptimes?stopId=${encodeURIComponent(NETWORK.transitousPrefix + id)}&n=${count}${time}` +
      (isStation(stop) ? '' : THIS_STOP_ONLY),
    `stoptimes:${id}`,
  );
  // `{}`, or an error object answered with a 200: not an empty board.
  if (!Array.isArray(payload?.stopTimes)) {
    throw new TransitousError(`Transitous /v5/stoptimes answered without a stopTimes list`);
  }
  const departures = [];
  for (const entry of payload.stopTimes) {
    if (entry?.cancelled || entry?.tripCancelled) continue;
    const place = entry?.place ?? {};
    if (place.stopId && !ids.has(gtfsId(place.stopId))) continue;
    // A terminus: the trip ends here, nobody boards it.
    if (place.pickupType === 'NOT_ALLOWED') continue;
    const at = Date.parse(place.departure ?? place.arrival);
    const scheduled = Date.parse(place.scheduledDeparture ?? place.scheduledArrival);
    if (!Number.isFinite(at)) continue;
    const route = entryRoute(entry);
    departures.push({
      route,
      headsign: tidyHeadsign(entry.headsign, route),
      tripId: gtfsId(entry.tripId),
      run: entry.tripId,
      // What the scenes follow. The trip alone is not enough: a quiet stop lists
      // the same one several days ahead, and a loop calls twice in one run.
      passage:
        entry.tripId && `${gtfsId(entry.tripId)}|${Number.isFinite(scheduled) ? scheduled : at}`,
      // The quays of a station share its code: a run may call at several.
      severalStops: ids.size > 1,
      time: Math.floor(at / 1000),
      realtime: entry.realTime === true,
      delaySeconds: Number.isFinite(scheduled) ? Math.round((at - scheduled) / 1000) : 0,
    });
  }
  return departures;
}

/**
 * Each departure once: two ids of a code drawn at the same place list the same
 * departures. One run at one scheduled time is one departure; two buses are two runs.
 * @template {{ run?: string, passage?: string }} T
 * @param {T[]} departures
 * @returns {T[]}
 */
function eachOnce(departures) {
  const seen = new Set();
  return departures.filter(({ run, passage }) => {
    const key = `${run}|${passage}`;
    if (run && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The board of a code covering several stop_ids. One that Transitous does not know
 * (404: the GTFS numbered it anew) does not hide the others: the board says it is
 * incomplete. Any other failure is one of the whole stop, read again soon.
 * @param {{ ids: string[], query: string[] }} stop
 * @param {number} count
 * @returns {Promise<{ departures: object[], incomplete: { en: string, fr: string } | null }>}
 */
async function readPlatforms(stop, count) {
  const answers = await Promise.allSettled(stop.query.map((id) => stopTimesAt(id, count, stop)));
  const failures = answers
    .filter(({ status }) => status === 'rejected')
    .map(({ reason }) => reason);
  const failed = failures.find((reason) => reason.status !== 404);
  if (failed) throw failed;
  if (failures.length === answers.length) throw failures[0];
  const departures = eachOnce(answers.flatMap(({ value }) => value ?? []));
  if (failures.length === 0) return { departures, incomplete: null };
  if (departures.length === 0) {
    throw new TransitousError('No departure at the platforms Transitous knows', {
      userMessage: NOTHING_KNOWN,
    });
  }
  return { departures, incomplete: PARTIAL_BOARD };
}

/**
 * The next departures of a stop code, from Transitous: the timetable, and the
 * operator's real time where Transitous has it (`realtime: true`).
 *
 * An empty answer is checked (`checkEmptyBoard`, one more request at noon of
 * the next service day): the night, or an error.
 *
 * @param {string} code the stop code of the sign
 * @param {{ count?: number, now?: number }} [options] `now`: wall clock, ms
 * @returns {Promise<{ departures: { route: string, headsign: string, tripId: string,
 *   time: number, realtime: boolean, delaySeconds: number }[],
 *   incomplete: { en: string, fr: string } | null }>} `incomplete`: why the list
 *   may miss departures
 */
export async function stopTimes(code, { count = 10, now = Date.now() } = {}) {
  const stop = stopByCode(code);
  if (!stop) {
    throw new TransitousError(`Stop ${code} is not in the stop table`);
  }
  const { departures, incomplete } = await readPlatforms(stop, count);
  departures.sort((a, b) => a.time - b.time);
  if (departures.length === 0) await checkEmptyBoard(stop, count, now);
  else nightUntil.delete(stop.code);
  return { departures, incomplete };
}

/** @type {Map<string, { at: number, value: object }>} */
const descriptions = new Map();

/** Forget every stop description (tests). */
export function clearTransitousCache() {
  descriptions.clear();
  nightUntil.clear();
}

/** Forget the pauses after a refusal (tests only: a configuration change must
 * not lift a pause the server asked for). */
export function clearTransitousPauses() {
  pauses.clear();
}

/**
 * The routes calling at a stop, each with its direction — what tells
 * "Davie St @ Bidwell St (6 → Downtown)" from the stop across the street —
 * and the trips seen there, which name the route and the direction of a
 * real-time prediction whose feed only carries the trip. Cached for a day;
 * `null` when Transitous cannot answer (the caller falls back on the stop
 * name).
 *
 * @param {string} code
 * @param {{ now?: number }} [options]
 * @returns {Promise<{ code: string, name: string,
 *   routes: { route: string, headsigns: string[] }[],
 *   trips: Map<string, { route: string, headsign: string }> } | null>}
 */
export async function describeStop(code, { now = Date.now() } = {}) {
  const cached = descriptions.get(code);
  if (cached && now - cached.at < DESCRIPTION_MAX_AGE_MS) {
    return cached.value;
  }
  const stop = stopByCode(code);
  if (!stop) return null;
  try {
    // Twenty departures cover every route of all but the busiest stops.
    const { departures } = await stopTimes(code, { count: 20, now });
    // A route may call in both directions at a terminus or on a loop: keep
    // every direction, in order of appearance.
    const byRoute = new Map();
    const trips = new Map();
    for (const departure of departures) {
      const headsigns = byRoute.get(departure.route) ?? [];
      if (departure.headsign && !headsigns.includes(departure.headsign)) {
        headsigns.push(departure.headsign);
      }
      byRoute.set(departure.route, headsigns);
      trips.set(departure.tripId, { route: departure.route, headsign: departure.headsign });
    }
    const routes = [...byRoute]
      .map(([route, headsigns]) => ({ route, headsigns }))
      .sort((a, b) => a.route.localeCompare(b.route, 'en', { numeric: true }));
    const value = { code, name: stop.name, routes, trips };
    descriptions.set(code, { at: now, value });
    return value;
  } catch (err) {
    logger.debug(`Stop ${code} could not be described: ${err.message}`);
    return cached?.value ?? null;
  }
}

/** The description already known for a stop, without any request. */
export function knownStop(code) {
  return descriptions.get(code)?.value ?? null;
}

/**
 * "6 → Downtown, 50 → Waterfront": the routes of a stop with their directions.
 * @param {{ routes: { route: string, headsigns: string[] }[] } | null} description
 */
export function formatRoutes(description) {
  return (description?.routes ?? [])
    .map(({ route, headsigns }) =>
      headsigns?.length ? `${route} → ${headsigns.join('/')}` : route,
    )
    .join(', ');
}

/** Departures asked for a stop with a route filter. */
export const FILTERED_COUNT = 40;

/**
 * The upcoming departures of a watched stop from Transitous, in the shape the
 * operator's real-time path produces (src/api/realtime.js `departuresFromFeed`),
 * so the devices, widgets and scenes do not care where the board came from.
 *
 * @param {{ id: string, routes: string[] }} stop
 * @param {{ now?: number }} [options]
 * @returns {Promise<{ departures: object[], incomplete: { en: string, fr: string } | null }>}
 */
export async function scheduledDepartures(stop, { now = Date.now() } = {}) {
  const nowSeconds = Math.floor(now / 1000);
  // The route filter is applied here, after the answer: a filtered stop asks
  // for more departures, or a route passing every half hour at a busy stop
  // would never make the first ten.
  const count = stop.routes.length > 0 ? FILTERED_COUNT : 10;
  const board = await stopTimes(stop.id, { count, now });
  const departures = board.departures
    .filter((departure) => departure.time >= nowSeconds - 30)
    .filter(
      (departure) =>
        stop.routes.length === 0 || stop.routes.includes(normalizeRoute(departure.route)),
    )
    .map((departure) => ({
      route: departure.route,
      headsign: departure.headsign,
      tripId: departure.tripId,
      run: departure.run,
      passage: departure.passage,
      severalStops: departure.severalStops,
      time: departure.time,
      minutes: Math.max(0, Math.floor((departure.time - nowSeconds) / 60)),
      delaySeconds: departure.delaySeconds,
      realtime: departure.realtime,
    }));
  // Nothing left of an incomplete list: "no departure" is not known.
  if (departures.length === 0 && board.incomplete) {
    throw new TransitousError('No departure at the platforms Transitous knows', {
      userMessage: NOTHING_KNOWN,
    });
  }
  return { departures, incomplete: board.incomplete };
}
