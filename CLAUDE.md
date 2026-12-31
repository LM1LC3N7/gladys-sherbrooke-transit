# CLAUDE.md

Guidance for Claude Code (and any other contributor) working in this repository.

## What this project is

An **external Gladys Assistant integration** for Sherbrooke public transit
(STS, Société de transport de Sherbrooke). It runs as a Docker container next
to a Gladys instance, talks to Gladys through the official SDK
(`@gladysassistant/integration-sdk`, v0.16), and publishes **read-only**
devices: one per watched stop, with its departures and its service alerts.

Not affiliated with the STS. Data: the STS static GTFS (shipped as a stop
table in `gtfs/`, CC BY 4.0), Transitous (keyless: departures and stop
descriptions) and the open STS GTFS-Realtime service alerts. No key anywhere.

**Inactive shared modules.** The STS TripUpdates are empty and frozen since
2025-12-08: `NETWORK.realtime` is null and `NETWORK.lines` empty (no metro or
tram, the alerts name stops). `src/api/realtime.js`, `src/api/lines.js`
(except its alert helpers, used by `src/api/stopAlerts.js`),
`src/api/bikes.js` and `src/devices/{lineStatus,bikeStation}.js` stay, unused
or partly used, to keep the code identical to the sister repositories.

**Own code** (not in the sisters): `src/api/stopAlerts.js` (the stop alerts),
`src/api/backoff.js` (pauses after a 429 / 5xx, monotonic clock), the bounded
reads of `src/api/http.js` and the Transitous pauses in
`src/api/transitous.js`; `scripts/mutants.mjs` + `scripts/mutants.json`
(mutation check of those guards); `scripts/cover.mjs`.

**Design goal: usable by somebody who is not technical.** Nothing to type to
start: the house location (`location: true`) gives the suggested stops and
stations, there is no key, and the connection status line
(`src/status.js`) always says what to do next. Keep it that way: every new
setting needs a default that works, and every failure a message that says what
to do.

**Sister integrations.** `gladys-translink` (Vancouver), `gladys-octranspo`
(Ottawa), `gladys-rtc-quebec` (Québec), `gladys-ttc` (Toronto),
`gladys-calgary-transit` (Calgary) and `gladys-edmonton-transit` (Edmonton)
share this code base, derived from `gladys-stm` (Montréal); this repository
is gladys-rtc-quebec's code plus the own code listed above. Everything that
names the network lives in `src/network.js`, its data in `gtfs/`, its texts
in the manifest and the docs. A fix to the shared code belongs in the sisters
too; the own code (bounded reads, pauses) is worth porting to them.

## Commands

```bash
npm ci
npm test               # node --test --test-timeout=60000, no network access
npm run lint           # eslint
npm run format         # prettier --write .
npm run format:check   # what CI checks
npm run update-stops   # regenerate gtfs/ from the STS static GTFS (network)
node scripts/mutants.mjs   # mutation check of the guards (run under memcap)
npx github:GladysAssistant/integration-store .   # store admission checks
```

Run `npm test`, `npm run lint` and `npm run format:check` before every commit:
CI (`.github/workflows/ci.yml`) runs the three. The CI minutes are counted:
batch the pushes (one push a day at most, unless asked otherwise).

## Layout

```
index.js                      builds the SDK object and starts src/app.js
src/app.js                    SDK wiring only: handlers, connect, status (tested in test/app.test.js)
src/network.js                the network: operator, feeds, key, lines, bike share
src/config.js                 defaults, type coercion, watch-list mini-syntax, request estimate
src/api/http.js               fetch with timeout and User-Agent, bounded bodies, Retry-After
src/api/backoff.js            pauses after a 429 / 5xx (Retry-After, doubling, monotonic)
src/api/stopAlerts.js         the STS alerts per stop: one shared feed, 304, staleness
src/api/stops.js              the stop table (gtfs/): code → stop_ids, search, nearby, route labels
src/api/gtfsRealtime.js       minimal GTFS-Realtime decoder (watched stops only; alerts)
src/api/realtime.js           operator feeds with the key: departures, shared feed cache, errors
src/api/lines.js              line status from the service alerts
src/api/bikes.js              bike share GBFS client, per-cycle cache, station search
src/api/transitous.js         Transitous: departures of a stop code, descriptions
src/status.js                 the connection status line: what the user must do next
src/devices/index.js          device registry (typed + suggested + created) + manifest actions
src/devices/suggestions.js    the stops and bike stations closest to the house
src/devices/stop.js           one device per watched stop
src/devices/lineStatus.js     the line status device
src/devices/bikeStation.js    one device per watched bike station
src/devices/pollSchedule.js   drops the poll ticks inside the configured interval (monotonic clock)
src/devices/outage.js         reads failing 3 times, for 3 min: unknown states, status line
src/devices/stateCache.js     drops the states that did not move since the last read
src/devices/publish.js        publishes only to the features the created device has
src/devices/readings.js       last reading per device, shared with the widgets
src/devices/refreshLoop.js    the container's own ticker over the created devices
src/scenes/triggers.js        scene events, computed between two polls of a device
src/scenes/actions.js         scene actions: a fresh read handed to the scene
src/widgets/index.js          dashboard widgets
scripts/update-stops.mjs      generates gtfs/ from the static GTFS (ZIP + CSV, no dependency)
gtfs/                         the stop table and the timetable end (calendar.json, a hint only), shipped with the image
test/                         node:test suites; helpers: fake SDK, fetch stub, GTFS-RT encoder, fixtures
docs/en.md, docs/fr.md        user documentation (re-hosted by Gladys)
gladys-assistant-integration.json   the store manifest
```

Keep the separation: `src/app.js` holds no transit logic, `src/api/` only reads
the sources, `src/devices/` only turns a reading into features, `src/scenes/`
and `src/widgets/` only turn a blueprint's `read` into events, outputs and
cards.

## Data sources: what is known and how

- **Stop codes**: the number on the STS sign equals the GTFS `stop_id`
  (checked on the static GTFS of 2026-12-08: 1,464 codes; the stations,
  "Station du Cégep" 6000, "Université de Sherbrooke" 7000, "Carrefour de
  l'Estrie" 8000, group their bays). The other ids of a station and the
  `_merged_` ones change from one GTFS to the next: ask by the code, and update
  the table with each GTFS (`update-stops` keeps the keys in place).
- **Routes**: `route_id` equals the short name (`7`, `X800`).
- **Real time**: `gtfs.sts.qc.ca:8443/gtfsrt/tripUpdates.pb` and
  `vehiclePositions.pb` answer 15-byte feeds (header only, timestamp of
  2025-12-08). Not read. If they move again, fill `NETWORK.realtime` as in
  gladys-edmonton-transit (keyless block).
- **Alerts**: `gtfs.sts.qc.ca:8443/gtfsrt/Alerts.pb` (and its JSON twin
  `Alerts.txt`), live. One alert per stop AND route, informed entity
  `{ agency_id: STS, route_id, stop_id }`, header "552 | Belvédère Sud",
  description in French, empty English translation, effect NO_SERVICE (1),
  repeated active periods. ETag and Last-Modified are served (Cloudflare in
  front, IIS behind).
- **Licence**: Données Québec, data set `transport-sts`, CC BY 4.0: the
  attribution is in NOTICE, THIRD_PARTY_NOTICES.md and the docs. No STS logo
  (see TODO.md).
- **Transitous**: ids are `ca-qc-STS-Sherbrooke_<stop_id>`. No real time for
  the STS (`realTime: false`). `/v5/stoptimes` answers for a group of stops:
  the departures are filtered on the code's own stop_ids. Usage policy:
  open-source non-commercial, User-Agent with a contact, stay light — keep the
  caches and the 120 s floor (`MIN_SCHEDULE_POLL_FREQUENCY`).

## Conventions

- ES modules, Node >= 22, no runtime dependency besides the SDK. Do not add
  one without a strong reason (the 256 MB sandbox is why the GTFS-RT decoder is
  hand-written).
- Prettier decides formatting; ESLint decides the rest.
- Comments explain **why**, in full sentences, in English.
- Every user-visible string in the manifest, actions and widgets is bilingual
  (`{ en, fr }`); text features follow the `language` setting.
- **External ids, feature keys, manifest keys are forever**: Gladys keys the
  devices, their history, the scenes and the dashboards on them.
- **Features follow the core model.** Every feature has a numeric `min` and
  `max` (0/0 for text, `src/devices/featureRange.js`), `read_only` and
  `has_feedback`: Gladys answers HTTP 422 otherwise
  (`test/helpers/coreFeature.js` checks every device kind). Every device
  carries `poll_frequency` and `should_poll: true`: Gladys 5.3 polls them,
  and `src/devices/refreshLoop.js` covers the devices created before.
- **Created devices** are rebuilt from their params (`stop_code`, `routes`,
  `station_id`): never rename those params.
- **Versions belong to the Release workflow**: never edit `version` in
  `package.json` / the manifest, nor the `docker_image` tag, by hand.
- **Changelog**: every user-visible change adds a line under
  `## [Unreleased]` in `CHANGELOG.md`.
- **Never commit a personal stop**: use network landmarks in examples and
  tests (King / Wellington, downtown: stops 5100 and 5200; Belvédère Sud
  stop 552; that corner as the house). Fixtures are synthetic: never commit
  a captured STS or Transitous answer.
- Tests never touch the network: `test/helpers/stubFetch.js` routes `fetch`.
  They do read the real `gtfs/` table: a regeneration that drops a landmark
  shows there.

## Roadmap ideas

- Real time, when the STS TripUpdates move again.
- A scene trigger on the stop alerts (disrupted / back to normal).
- Ask the Transitous team for an explicit OK before the integration gets many
  users (their policy asks to be contacted for heavy use).
