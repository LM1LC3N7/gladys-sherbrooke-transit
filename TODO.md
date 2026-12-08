# TODO

## Decisions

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
- **Unknown stays unknown.** A failing, empty, oversized, unreadable or stale
  (header older than 24 h: the STS rewrites the file irregularly, unchanged
  for 40 min at least on 2026-12-08) alerts feed publishes nothing; "Normal" is only
  published from a fresh feed read whole.
- **Rates.** Alerts: one request for every stop, at most every 5 minutes,
  with `If-None-Match` / `If-Modified-Since` (the STS answers with ETag and
  Last-Modified; observed rewrite: a few minutes to tens of minutes).
  Transitous: unchanged (120 s floor per stop).
- **Pauses in memory only.** 429 / 5xx pause the source (Retry-After at
  least, 60 s doubling to 6 h, monotonic clock). The integration keeps
  nothing in /data (like its sister repositories): a restart costs at most
  one request per source before the server says again how long to wait. A
  429 from Transitous pauses every Transitous request; a 5xx only the stop it
  answered.
- **"999" / "Aucun passage à venir"** on a successful timetable read without
  departure (shared behaviour of the sister integrations): an empty board
  read whole from Transitous is the night, not an unknown. A failed read
  publishes nothing. Risk noted: if Transitous loses the STS feed (the
  published GTFS calendar ends 2026-12-20), boards would read empty rather
  than fail; worth a guard on Transitous' feed validity in a later version.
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

- Watch the STS TripUpdates; switch to real time when they move again.
- A scene trigger "stop disrupted / back to normal" on `alert_status`.
