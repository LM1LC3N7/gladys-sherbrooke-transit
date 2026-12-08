// -----------------------------------------------------------------------------
// The operator's service alerts, read for the stops (NETWORK.stopAlerts).
//
// The STS writes one GTFS-Realtime alert per stop and route: "stop 552 is not
// served on route 7 tonight". Each stop device shows the alerts that name it
// (src/devices/stop.js). How the feed is read:
//
//   - one feed for the whole network, shared by every stop, read at most
//     every ALERTS_MIN_INTERVAL_MS (the STS rewrites it every few minutes),
//     with `If-None-Match` / `If-Modified-Since`: an unchanged feed costs a
//     304 and no body;
//   - the body is bounded (ALERTS_MAX_BYTES) and the request timed out
//     (src/api/http.js);
//   - a 429 or a 5xx pauses the reads (src/api/backoff.js), at least as long
//     as `Retry-After` asks; the last good feed stands in meanwhile, for
//     ALERTS_UNKNOWN_AFTER_MS after it was read at most;
//   - the feed is dated by its header: older than ALERTS_STALE_SECONDS, it is
//     no longer published (the STS TripUpdates froze once without warning,
//     still served with a year-old header). A feed without a header time,
//     or dated more than ALERTS_FUTURE_SECONDS ahead, cannot be dated: it is
//     refused too. A stale or unreadable feed makes the alerts UNKNOWN —
//     never "no disruption".
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { discardBody, readBounded, request, retryAfterMs } from './http.js';
import { createBackoff, monotonicNow, PausedError } from './backoff.js';
import { ALERT_EFFECT, decodeAlerts, GtfsRealtimeDecodeError } from './gtfsRealtime.js';
import { classifyAlert, isActive, LINE_STATUS, pickText } from './lines.js';
import { normalizeRoute, stopByCode } from './stops.js';
import { knownStop } from './transitous.js';
import { NETWORK } from '../network.js';

const logger = createLogger({ name: 'stop-alerts' });

/** Never read the feed more often than this, whatever the number of stops. */
export const ALERTS_MIN_INTERVAL_MS = 5 * 60_000;
/** An alerts feed is a few kilobytes (1.9 KB on 2026-12-08). */
export const ALERTS_MAX_BYTES = 1024 * 1024;
/**
 * A feed whose header is older than this is not published. The STS does not
 * rewrite the file on a fixed beat (unchanged from 07:10 to 07:50 UTC on
 * 2026-12-08, listing dated 02:10 local): a day tells a frozen generator (the
 * TripUpdates froze for a year) from a quiet one. The alerts carry their own
 * active periods, which still end on time inside that day.
 */
export const ALERTS_STALE_SECONDS = 24 * 60 * 60;
/**
 * How long the last good read stands for the alerts: during a pause of the
 * feed (up to six hours) it answers only this long, and a failed read after
 * that makes the alerts "Unknown" (src/devices/stop.js). Three reads.
 */
export const ALERTS_UNKNOWN_AFTER_MS = 15 * 60_000;
/** A header dated further ahead than this (clock skew aside) is refused. */
export const ALERTS_FUTURE_SECONDS = 10 * 60;
/** One stop's message, bounded: a text feature is not a page. */
export const MESSAGE_MAX_LENGTH = 400;

/** Error of the alerts feed: the alerts stay unknown. */
export class StopAlertsError extends Error {
  /**
   * @param {string} message
   * @param {{ unusable?: boolean }} [options] `unusable`: the feed was read
   *   and cannot be trusted (stale, undated), not merely missed once
   */
  constructor(message, { unusable = false } = {}) {
    super(message);
    this.name = 'StopAlertsError';
    this.unusable = unusable;
  }
}

const pauses = createBackoff();
const FEED_KEY = 'alerts';

/**
 * The last good feed: decoded alerts, its header time, the validators of the
 * response, and when (monotonic) it was read.
 * @type {{ at: number, timestamp: number | undefined, alerts: object[],
 *   etag: string | null, lastModified: string | null } | null}
 */
let cache = null;
/** @type {Promise<object> | null} */
let inFlight = null;
let staleReported = false;

/** Forget the feed and the pauses (tests). */
export function clearStopAlerts() {
  cache = null;
  inFlight = null;
  staleReported = false;
  pauses.clear();
}

/** Whether this network has a stop alerts feed. */
export function hasStopAlerts() {
  return Boolean(NETWORK.stopAlerts?.url);
}

async function readFeed() {
  const headers = {
    Accept: 'application/x-protobuf, application/octet-stream;q=0.9, */*;q=0.8',
  };
  if (cache?.etag) headers['If-None-Match'] = cache.etag;
  if (cache?.lastModified) headers['If-Modified-Since'] = cache.lastModified;
  let response;
  try {
    response = await request(NETWORK.stopAlerts.url, { headers });
  } catch (err) {
    throw new StopAlertsError(`${NETWORK.operator} alerts feed unreachable: ${err.message}`);
  }
  const at = monotonicNow();
  if (response.status === 304 && cache) {
    await discardBody(response);
    pauses.succeed(FEED_KEY);
    cache = { ...cache, at };
    return cache;
  }
  if (!response.ok) {
    await discardBody(response);
    if (response.status === 429 || response.status >= 500) {
      const wait = pauses.fail(FEED_KEY, retryAfterMs(response));
      logger.warn(
        `${NETWORK.operator} alerts feed answered HTTP ${response.status}: ` +
          `next read in ${Math.round(wait / 1000)} s`,
      );
    }
    throw new StopAlertsError(`${NETWORK.operator} alerts feed answered HTTP ${response.status}`);
  }
  let decoded;
  try {
    const body = await readBounded(response, ALERTS_MAX_BYTES);
    // An empty body decodes as a feed without any alert: "no disruption
    // anywhere", which nobody said.
    if (body.length === 0) throw new GtfsRealtimeDecodeError('empty feed');
    decoded = decodeAlerts(body);
    // Without a header time, the feed cannot be told fresh from frozen.
    if (!Number.isInteger(decoded.timestamp) || decoded.timestamp <= 0) {
      throw new GtfsRealtimeDecodeError('no header timestamp');
    }
  } catch (err) {
    throw new StopAlertsError(`${NETWORK.operator} alerts feed unreadable: ${err.message}`, {
      unusable: true,
    });
  }
  pauses.succeed(FEED_KEY);
  cache = {
    at,
    timestamp: decoded.timestamp,
    alerts: decoded.alerts,
    etag: response.headers.get('etag'),
    lastModified: response.headers.get('last-modified'),
  };
  logger.debug(`Alerts: ${decoded.alerts.length} alert(s)`);
  return cache;
}

/**
 * The alerts feed, read at most once per ALERTS_MIN_INTERVAL_MS and once for
 * concurrent askers. During a pause, the last good feed stands in.
 * @returns {Promise<{ timestamp: number | undefined, alerts: object[] }>}
 */
export async function getAlertsFeed() {
  const now = monotonicNow();
  if (cache && now - cache.at < ALERTS_MIN_INTERVAL_MS) return cache;
  if (inFlight) return inFlight;
  const left = pauses.remaining(FEED_KEY);
  if (left > 0) {
    if (cache && now - cache.at < ALERTS_UNKNOWN_AFTER_MS) return cache;
    throw new StopAlertsError(new PausedError(`${NETWORK.operator} alerts feed`, left).message);
  }
  const promise = readFeed().finally(() => {
    if (inFlight === promise) inFlight = null;
  });
  inFlight = promise;
  return promise;
}

/**
 * Milliseconds since the last good read of the feed (a 200 or a 304), on
 * the monotonic clock; Infinity before the first.
 */
export function alertsFeedAge() {
  return cache ? monotonicNow() - cache.at : Infinity;
}

/**
 * The routes a stop is known to serve: the user's route filter, else the
 * routes Transitous listed for it (an alert naming a route alone concerns
 * every stop of the route).
 * @param {{ id: string, routes: string[] }} stop
 */
function servedRoutes(stop) {
  if (stop.routes.length > 0) return new Set(stop.routes);
  return new Set((knownStop(stop.id)?.routes ?? []).map((entry) => normalizeRoute(entry.route)));
}

/** Whether one informed entity of an alert concerns the stop. */
function concerns(entity, stopIds, routes, filtered) {
  if (entity.agencyId && !entity.routeId && !entity.stopId && entity.routeType === undefined) {
    // The whole network.
    return true;
  }
  const route = entity.routeId ? normalizeRoute(entity.routeId) : null;
  if (entity.stopId) {
    if (!stopIds.has(entity.stopId)) return false;
    // A stop and a route: the route must be one the device watches when the
    // user filtered the routes.
    return !route || !filtered || routes.has(route);
  }
  return Boolean(route) && routes.has(route);
}

/**
 * The alerts of one stop out of a decoded feed: status (worst first) and the
 * messages, in the configured language when the operator wrote it.
 *
 * @param {{ timestamp?: number, alerts: object[] }} feed
 * @param {{ id: string, routes: string[] }} stop
 * @param {{ language: string, nowSeconds: number }} options
 * @returns {{ status: string, count: number, message: string }}
 */
export function alertsForStop(feed, stop, { language, nowSeconds }) {
  const stopIds = new Set(stopByCode(stop.id)?.ids ?? [stop.id]);
  const routes = servedRoutes(stop);
  const filtered = stop.routes.length > 0;
  let status = LINE_STATUS.NORMAL;
  const messages = [];
  let count = 0;
  for (const alert of feed?.alerts ?? []) {
    if (alert.effect === ALERT_EFFECT.NO_EFFECT) continue;
    if (!isActive(alert, nowSeconds)) continue;
    if (!(alert.informedEntities ?? []).some((e) => concerns(e, stopIds, routes, filtered))) {
      continue;
    }
    count += 1;
    const kind = classifyAlert(alert);
    if (kind === LINE_STATUS.DISRUPTED || status === LINE_STATUS.NORMAL) status = kind;
    // The STS header only repeats the stop ("552 | Belvédère Sud"): the
    // description says what happens.
    const text = pickText(alert.descriptionText, language) || pickText(alert.headerText, language);
    if (text && !messages.includes(text)) messages.push(text);
  }
  let message = messages.join(' | ');
  if (message.length > MESSAGE_MAX_LENGTH) {
    message = `${message.slice(0, MESSAGE_MAX_LENGTH - 1).trimEnd()}…`;
  }
  return { status, count, message };
}

/**
 * The alerts of one stop, or a StopAlertsError when they are unknown (feed
 * unreachable, unreadable, paused without a good read, or stale).
 *
 * @param {{ language: string }} config
 * @param {{ id: string, routes: string[] }} stop
 * @param {{ now?: number }} [options] wall clock, to compare with the feed's
 *   own times (its header and the alerts' active periods)
 */
export async function fetchStopAlerts(config, stop, { now = Date.now() } = {}) {
  const feed = await getAlertsFeed();
  const nowSeconds = Math.floor(now / 1000);
  if (feed.timestamp > nowSeconds + ALERTS_FUTURE_SECONDS) {
    throw new StopAlertsError(`${NETWORK.operator} alerts feed is dated in the future`, {
      unusable: true,
    });
  }
  if (nowSeconds - feed.timestamp > ALERTS_STALE_SECONDS) {
    if (!staleReported) {
      staleReported = true;
      logger.warn(
        `The ${NETWORK.operator} alerts feed is ${Math.round((nowSeconds - feed.timestamp) / 60)} ` +
          'minutes old: the stop alerts stay unknown until it moves again.',
      );
    }
    throw new StopAlertsError(`${NETWORK.operator} alerts feed is stale`, { unusable: true });
  }
  staleReported = false;
  return alertsForStop(feed, stop, { language: config.language, nowSeconds });
}
