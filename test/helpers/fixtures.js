// -----------------------------------------------------------------------------
// Payloads shared by the suites, synthetic: the alerts follow the shape of
// the live STS feed, the Transitous ones api.transitous.org (trimmed to the
// fields the integration reads).
//
// Stops are network landmarks of the stop table (gtfs/stops.json):
//   5100  King / Wellington, downtown                     (stop_id 5100)
//   5200  King / Wellington, the other side of the street (stop_id 5200)
//   552   Belvédère Sud (le Centre Sherbrooke)            (stop_id 552)
// Routes: route_id = short name (1, 7, X800).
// -----------------------------------------------------------------------------

import { NETWORK } from '../../src/network.js';
import { encodeFeed } from './gtfsRealtimeEncoder.js';

// --- STS service alerts -------------------------------------------------------

/** What the stub routes the alerts feed on. */
export const ALERTS_PATH = '/gtfsrt/Alerts.pb';

/**
 * A synthetic STS alerts feed, shaped like the live one (2026-12): one alert
 * per stop and route, the stop repeated in the header, the text in French
 * with an empty English translation, effect NO_SERVICE.
 *
 * @param {number} now ms
 * @param {{ stopId?: string, routeId?: string, text?: string, alert?: object }[]} alerts
 * @param {{ ageSeconds?: number }} [options] how old the header is
 */
export function alertsFeed(now, alerts = [], { ageSeconds = 60 } = {}) {
  const t = Math.floor(now / 1000);
  return encodeFeed({
    timestamp: t - ageSeconds,
    entities: alerts.map(
      ({ stopId, routeId, text = 'Arrêt non desservi.', alert = {} }, index) => ({
        id: `A${index}`,
        alert: {
          activePeriods: [{ start: t - 3600, end: t + 3600 }],
          informedEntities: [{ agencyId: 'STS', routeId, stopId }],
          cause: 2,
          effect: 1,
          headerText: [{ text: `${stopId} | arrêt`, language: 'fr' }],
          descriptionText: [
            { text, language: 'fr' },
            { text: '', language: 'en' },
          ],
          ...alert,
        },
      }),
    ),
  });
}

// --- Transitous ---------------------------------------------------------------

/**
 * /v5/stoptimes for one stop: departures `minutes` from `now` (ms). The
 * default route is the 1, leaving from King / Wellington (stop_id 5100).
 */
export function stopTimesPayload(now, entries) {
  const iso = (ms) => new Date(ms).toISOString();
  const prefix = NETWORK.transitousPrefix;
  return {
    stopTimes: entries.map(
      (
        {
          minutes,
          routeId = '1',
          shortName = '1',
          headsign = 'Carrefour Estrie',
          stopId = '5100',
          delayMinutes = 0,
          cancelled = false,
          realTime = false,
          pickupType = 'NORMAL',
        },
        index,
      ) => ({
        place: {
          name: 'King / Wellington',
          stopId: `${prefix}${stopId}`,
          departure: iso(now + (minutes + delayMinutes) * 60_000),
          scheduledDeparture: iso(now + minutes * 60_000),
          pickupType,
        },
        realTime,
        headsign,
        tripId: `20261011_06:12_${prefix}T${index}`,
        routeId: `${prefix}${routeId}`,
        routeShortName: shortName,
        cancelled,
        tripCancelled: false,
      }),
    ),
  };
}
