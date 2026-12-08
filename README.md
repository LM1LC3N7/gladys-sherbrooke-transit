# Gladys Sherbrooke transit (STS)

External integration for [Gladys Assistant](https://gladysassistant.com) that
brings Sherbrooke public transit into your smart home:

- **next STS departures** for every bus stop, from the STS timetable;
- **disruptions at each stop**, live from the STS service alerts ("stop not
  served tonight", detours).

**Nothing to configure, no key, no account:** the integration reads the
location of the house from Gladys and offers the closest stops in the
Discover tab, named the way people know them ("STS – King / Wellington (14 →
Université de Sherbrooke, …)").

Unofficial integration, not affiliated with nor endorsed by the Société de
transport de Sherbrooke. "STS" and "Société de transport de Sherbrooke" are
trademarks of the Société de transport de Sherbrooke. Never tested in a real
Gladys: the tests run on fake servers and synthetic data.

User documentation: [français](docs/fr.md) · [English](docs/en.md).

## What you get in Gladys

| Kind                  | Content                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| Devices               | one per stop: minutes to wait, route, summary, alert status and message |
| Dashboard widgets     | departures board                                                        |
| Scene triggers        | departure approaching (1–15 min)                                        |
| Scene actions         | read the next departures of a stop                                      |
| Configuration buttons | find a stop by name                                                     |

Requires Gladys **5.3.0** or later.

## How it works

- **The stop table** (`gtfs/stops.json`, `gtfs/routes.json`) is generated from
  the STS static GTFS by `npm run update-stops` and ships with the image. It
  answers the stop search and the "near my home" suggestions without any
  request.
- **Departures**: [Transitous](https://transitous.org/sources/), the STS
  timetable, every 2 minutes at most per stop. The STS real-time TripUpdates
  are served but empty since 2025-12-08 (see `TODO.md`).
- **Disruptions**: the STS GTFS-Realtime service alerts
  (`gtfs.sts.qc.ca:8443/gtfsrt/Alerts.pb`), one request for every stop at most
  every 5 minutes, revalidated with ETag / Last-Modified. A failing (15 min) or
  stale feed shows the alerts as "Unknown". A timetable that keeps failing
  shows 999 and "Timetable unavailable" (outage, `src/devices/outage.js`).
- Every response is bounded in size and time; a 429 or a 5xx pauses the
  source for at least its `Retry-After` (1 minute doubling to 6 hours).

## Data and licences

Stop list and alerts: Société de transport de Sherbrooke, data set
[transport-sts](https://www.donneesquebec.ca/recherche/dataset/transport-sts)
on Données Québec, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Timetables: Transitous. Code: Apache-2.0. See `NOTICE` and
`THIRD_PARTY_NOTICES.md`. No STS logo is used (none published for
third-party use).

## Development

```bash
npm install
npm test               # node --test --test-timeout=60000, no network access
npm run lint           # ESLint
npm run format:check   # Prettier, as the CI runs it
npm run update-stops   # regenerate gtfs/ from the STS static GTFS (network)
node scripts/mutants.mjs   # mutation check of the guards (memcap, not in CI)
node scripts/cover.mjs cover.png
npx github:GladysAssistant/integration-store .   # store admission checks
```

The project follows the official
[integration template](https://github.com/GladysAssistant/integration-template-js):
Node 22+, ES modules, the Gladys SDK as the only runtime dependency, a Docker
image published to GHCR by the Release workflow. It shares its code with
[gladys-stm](https://github.com/LM1LC3N7/gladys-stm) and
[gladys-rtc-quebec](https://github.com/LM1LC3N7/gladys-rtc-quebec): the
network lives in `src/network.js`. See [CLAUDE.md](CLAUDE.md) for the
architecture and the conventions.

### Publishing a version

1. The repository starts at **0.1.0** (package.json, lock, manifest, image
   tag): the first release is that version. Afterwards: **Actions → Release →
   Run workflow**, patch / minor / major.
2. The first time only: make the GHCR package **public**
   (`github.com/LM1LC3N7/gladys-sherbrooke-transit/pkgs/container/gladys-sherbrooke-transit` →
   Package settings → Change visibility).
3. Add the topic `gladys-assistant-integration` to the repository: the store
   indexer picks the integration up within the hour.
