// -----------------------------------------------------------------------------
// The transit network this integration serves: Société de transport de
// Sherbrooke (STS).
//
// Everything that names the operator, its feeds or its lines lives here, so
// the rest of the code reads "the network", "the bike share", "the lines" —
// and the sister integrations (STM, TransLink, OC Transpo, RTC Québec, TTC,
// Calgary Transit, ETS) differ from this one by this file, their gtfs/ folder
// and their texts, not by their logic.
// -----------------------------------------------------------------------------

/** The STS open data server: static GTFS and GTFS-Realtime. */
const FEEDS = 'https://gtfs.sts.qc.ca:8443';

export const NETWORK = {
  /** The operator, as riders call it. */
  operator: 'STS',
  /** The device names start with it: "STS – King Ouest / Wellington Sud". */
  stopPrefix: 'STS – ',
  /** The language of the texts when the user did not choose one. */
  defaultLanguage: 'fr',

  /**
   * The static GTFS the stop table (gtfs/stops.json, gtfs/routes.json) is
   * generated from, by `npm run update-stops`. Données Québec, data set
   * `transport-sts`, CC BY 4.0.
   */
  gtfs: {
    url: `${FEEDS}/gtfs/client/GTFS_clients.zip`,
    // The quays of a station share its name: "Station du Cégep - Quai A".
    stopName: (row) =>
      row.platform_code ? `${row.stop_name} - Quai ${row.platform_code}` : row.stop_name,
  },

  /** Transitous ids are the GTFS ids behind this prefix: `ca-qc-STS-Sherbrooke_5100`. */
  transitousPrefix: 'ca-qc-STS-Sherbrooke_',

  /**
   * The STS TripUpdates (`/gtfsrt/tripUpdates.pb`) are served, but empty and
   * frozen since 2025-12-08 (checked 2026-12-08: 15 bytes, header of that
   * day, no entity). Reading them would only say "no departure" everywhere:
   * the departures come from Transitous, the timetable, without any key. If
   * the STS brings them back, this becomes the keyless realtime block of the
   * ETS integration (tripUpdatesUrl) — see TODO.md.
   */
  realtime: null,

  /**
   * The STS service alerts ARE live (`/gtfsrt/Alerts.pb`, rewritten every few
   * minutes): one alert per stop and route ("stop 552 not served on route 7"),
   * read by src/api/stopAlerts.js and shown on each stop device. The alerts
   * name no line of their own (no metro, no tram): there is no line status
   * device.
   */
  stopAlerts: {
    url: `${FEEDS}/gtfsrt/Alerts.pb`,
  },

  /** No line status device: see `stopAlerts`. */
  lines: [],
  linesName: { en: 'Lines', fr: 'Lignes' },

  /** Sherbrooke has no docked bike share with an open feed. */
  bike: null,

  /** The search example of the "Find a stop" answers: a network landmark. */
  examples: { search: 'Wellington' },
};
