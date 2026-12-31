# TODO

## Decisions

- **Stop table (2026-12-31)**: GTFS of 2026-12-21 to 2027-03-28. `update-stops` keeps every key of the
  table in place (`keepKeys`: same stop_id, then name and position); 10 stops gone from the GTFS keep
  their old entry and answer 404 at Transitous. The stations are asked by the stop_id equal to their code
  (6000, 7000, 8000), the only one that did not change; Transitous answers for all the quays.
  Checked: the 1,458 other ids are all in Transitous's stop map of that day.
- **A code of several stop_ids**: one unknown at Transitous (404) leaves an incomplete list, said so
  (as gladys-hamilton-transit); nothing at the others is an error, not "no departure". No code of the
  table is asked by several ids today.
- **Only the stop itself (2026-12-31)**: `radius=5&exactRadius=true`, as gladys-hamilton-transit. Without it
  Transitous answers for the stops around too, within the `n` departures asked. The three stations
  (6000, 7000, 8000) have no departure of their own and are still asked with the stops around.
- **"Departure approaching" (2026-12-31)**: `src/scenes/triggers.js` follows a
  passage: one run, its calls less than 10 minutes apart when the code covers
  several stops. The memory is lost at a restart. An event Gladys refuses is not
  sent again. Timetable only today.
- **Version 0.1.0** set by hand (package.json, lock, manifest, `docker_image`);
  the Release workflow bumps from there.
- **No real time for the departures.** The STS TripUpdates and
  VehiclePositions (`/gtfsrt/tripUpdates.pb`, `vehiclePositions.pb`) answer
  200 but are 15-byte feeds without any entity, frozen since 2025-12-08
  (header timestamp 1765199692, `Last-Modified` of that day; checked
  2026-12-08). `NETWORK.realtime` is `null`: every stop reads the Transitous
  timetable (as gladys-rtc-quebec). If the STS revives them, switch to the
  keyless realtime block of gladys-edmonton-transit (`tripUpdatesUrl`), whose
  shared code already handles it, and keep a staleness guard.
- **Disruptions per stop, not per line.** The STS alerts are written one per
  stop and route (header "552 | Belvédère Sud", effect NO_SERVICE); there is
  no metro or tram: no line status device (`NETWORK.lines = []`). The stop
  device gets two text features, `alert_status` and `alert_message`
  (feature keys are forever). New code: `src/api/stopAlerts.js`; the rest of
  the shared code is the gladys-rtc-quebec one (only `src/network.js`
  differs), plus `src/api/backoff.js`, the bounded reads of `src/api/http.js`
  and the Transitous pauses.
- **Unknown stays unknown (review r1, I2, M1).** An empty, oversized,
  unreadable, undated, dated more than 10 min ahead, or stale (header older
  than 24 h: the STS rewrites the file irregularly, unchanged for 40 min at
  least on 2026-12-08) alerts feed publishes "Inconnu" with no message at
  once; a feed missed once leaves the last status until 15 min after the last
  good read (200 or 304), then "Inconnu". During a pause the last good feed
  stands in for those 15 min only. "Normal" is only published from a fresh
  feed read whole. The status line counts the stops with unknown alerts.
- **Outage (review r1, I2).** 3 failed reads in a row (or 5 min) of a stop
  publish 999, no route and "Horaire indisponible" once
  (`src/devices/outage.js`, same as gladys-york-region-transit), drop the
  scene memory of the device and say it in the status line ("connected" only
  while another created device still reads).
- **Wiring (review r1, I3).** `src/app.js` (`createApp`), tested on a fake
  Gladys in `test/app.test.js`; `index.js` only builds the SDK object. No read
  before the configuration; a configuration saved again unchanged and a
  device renamed read nothing out of their interval.
- **Clock (review r1, I5).** The poll schedule and the outages read the
  monotonic clock of `src/api/backoff.js`; a failed read is retried after
  1 min, never under the 2 min floor of Transitous (M2).
- **Rates.** Alerts: one request for every stop, at most every 5 minutes,
  with `If-None-Match` / `If-Modified-Since` (the STS answers with ETag and
  Last-Modified; observed rewrite: a few minutes to tens of minutes).
  Transitous: unchanged (120 s floor per stop).
- **Category** `transport` (store validator `src/constants.js`, review r1 I4).
- **Pauses in memory only.** 429 / 5xx pause the source (Retry-After at
  least, 60 s doubling to 6 h, monotonic clock). The integration keeps
  nothing in /data (like its sister repositories): a restart costs at most
  one request per source before the server says again how long to wait. A
  429 from Transitous pauses every Transitous request; a 5xx only the stop it
  answered.
- **"999" / "Aucun passage à venir" only while it can be the night (review
  r1, I1).** A Transitous body without a `stopTimes` list (`{}`, an error
  object) is an error. An empty list is checked by Transitous itself (review
  r2, I6, M8): one more `/v5/stoptimes` request for the stop with
  `time` = noon (America/Toronto) of the next service day (04:00 boundary).
  Departures then: the night or a weekend, "Aucun passage", believed 6 h at
  most (monotonic) or until a departure shows, so one probe per night, not
  one per read; the 2-min floor per stop is unchanged. Empty too: a
  `TransitousError`, which becomes an outage. `time` checked in the MOTIS
  openapi.yaml (date-time, "Defaults to the current time"); MOTIS walks the
  days to the end of its timetable for the `n` asked
  (src/endpoints/stop_times.cc), so a weekday stop probed Saturday noon gets
  Monday's buses (tested Friday 18:00 to Monday 08:00 with a fake limited to
  48 h). No date written in the code decides: `gtfs/calendar.json`
  (`npm run update-stops`) is only a hint appended to the message of an empty
  probe; the 36 h rule is gone.
- **Route filter (M5).** A filtered stop asks Transitous for 40 departures
  (10 without a filter). A 5xx pauses the stop (`stoptimes:<id>`), whatever
  the number asked (M6).
- **No logo.** No STS press page or brand kit for third parties was found;
  the STS graphic standards guide (2021, now offline) governs the use of its
  logo and name, and Données Québec's CC BY 4.0 covers the data, not the
  logo. Cover without logo; trademark notice in README, docs and
  THIRD_PARTY_NOTICES.
- **Name** "Sherbrooke transit (STS)" (24 characters): descriptive, the
  operator's acronym as riders say it.
- **`getConfig()` retried** at connection (`src/configLoader.js`, 10 s
  doubling to 5 min, cancelled by a disconnection); the sisters only report
  the failure.
- **No `keywords`** in the manifest (store rule).
- **Licence check**: no reference code ported; the data is CC BY 4.0
  (attribution in NOTICE, THIRD_PARTY_NOTICES, docs). Terms re-read
  2026-12-08: open data set, no key, no registration, so a new client needs
  nothing.

## Not verified

- Never run against a real Gladys with real users; the alerts parser was
  checked against the live feed's JSON twin (`Alerts.txt`) on 2026-12-08
  only.
- The alerts' rewrite cadence (24 h staleness bound) was observed on one
  morning only.

## Next

- Quays with their own code (6001 to 6012, 7001 to 7006, 8001 to 8003): Transitous answers the next 10
  departures of the whole station, so a quiet quay may show none of its own. Ask with
  `radius` and `exactRadius` (as gladys-hamilton-transit).
- Run `npm run update-stops` at each STS timetable: a stop_id that changes is an error until then.
- Watch the STS TripUpdates; switch to real time when they move again.
- A scene trigger "stop disrupted / back to normal" on `alert_status`.

## Next patch

Review r3 minors: test the 6 h belief bound, test later.some for multi-platform stops, during a lost timetable a failed read costs 2 requests (about 1/min per stop).

Next patch: Transitous also answers for the neighbouring stops and only 10 departures are asked (src/api/transitous.js, stopTimesAt), so a stop can read empty wrongly (2273, 8003): ask with radius=5&exactRadius=true as gladys-hamilton-transit, except the stations 6000, 7000 and 8000; the 10 stops removed by the STS are still offered by the search
