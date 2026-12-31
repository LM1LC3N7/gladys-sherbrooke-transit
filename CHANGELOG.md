# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.6] - 2026-12-31

### Fixed

- A bus several hours or days away read in minutes ("~5200 min"). In the summary, on the dashboard card
  and in the text of the scene action, a wait of more than 120 minutes now reads in hours ("~7 h"), and
  from 48 hours in days ("~3 d", « ~3 j » in French). The minutes of the devices and of the scenes stay
  in minutes.
- The 10 stops the STS has removed (203, 204, 2132, 2313, 2314, 2315, 2399, 2457, 3006 and 3014) are no
  longer proposed by the stop search. A device that watches one stays.
- Gladys refusing the values for a moment (a restart) is no longer said to be a failure of Transitous.
- A vehicle that left while Transitous was not answering is no longer announced when it answers again.

## [0.1.5] - 2026-12-31

### Fixed

- A quiet stop next to a busy one, or a quay of a station, was said to have no timetable ("Transitous has
  no STS departure at this stop") or missed departures: Transitous also answered for the stops around it,
  whose buses filled the list. Only the stop itself is asked now, for instance 2273 (13e av. Nord / du
  24-Juin), 8003 (Carrefour de l'Estrie, Quai C) and 6004 (Station du Cégep, Quai D). The routes shown with a
  suggested stop no longer miss some for the same reason. The number of requests does not change.

## [0.1.4] - 2026-12-31

### Fixed

- Station du Cégep (6000), Université de Sherbrooke (7000), Carrefour de l'Estrie (8000) and the stops
  1315 and 1336 (boul. de l'Université / Galt Ouest) were always in error: the STS renumbered them in its
  timetable. The stop list is up to date (STS timetable until 2027-03-28), with 4 more stops (129, 1840,
  1841, 1842). Every stop keeps its number: your devices stay as they are.
- When Transitous does not know one of the platforms of a stop, the departures of the others are
  shown and the list is said to be incomplete, instead of an error for the whole stop.
- A stop that Transitous does not know says so in the configuration page. The 10 stops the STS has
  removed (203, 204, 2132, 2313, 2314, 2315, 2399, 2457, 3006 and 3014) are in that case.
- "Departure approaching" trigger: it fires once per departure and threshold. It could start a scene
  several times for one bus at a quiet stop, when the timetable also lists the same trip of the next
  days. An outage or a changed configuration does not announce the same bus again.
- The same trigger: a bus missing from one refresh, just when it crosses the threshold, now fires at
  the next one.
- The same trigger: a bus calling at two quays of a station that share one stop code, less than 10
  minutes apart, is announced once. A loop back at the stop later is announced again.
- The same trigger: a bus missing from the board, then back on it just after its departure, is not
  announced any more.

### Security

- `ws` 8.23.4 in the lock (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr,
  GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525; dependency of the integration SDK);
  the development tools updated there too (`npm audit`: 0).

## [0.1.3] - 2026-12-10

### Fixed

- Line status widget: the title showed "[object Object]".

## [0.1.2] - 2026-12-09

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded pong replies; dependency of the integration SDK).

## [0.1.1] - 2026-12-08

### Added

- One device per STS bus stop: the next departures from the STS timetable
  (Transitous), the route of each, and a one-line summary.
- The STS service alerts on each stop device: a status (Normal, Disrupted,
  Notice) and the STS message, read live from the open STS alerts feed, at
  most every 5 minutes for every stop at once. A failing (15 minutes),
  unreadable, undated or stale feed shows "Unknown", never "Normal".
- A timetable that keeps failing shows 999 and "Timetable unavailable" and
  says why in the configuration page; an empty board is checked by a second
  Transitous request at noon of the next service day: empty too, the
  departures are unknown, not "no departure".
- The stops near the house in the Discover tab, a stop search button, the
  departures widget, the "Departure approaching" trigger and the "Read the
  next departures" scene action.
- Every request is bounded in size and time; a 429 or a 5xx pauses the source
  for at least its `Retry-After`, from one minute doubling to six hours.
- A configuration that Gladys fails to hand over at connection is asked again,
  10 s doubling to 5 minutes, with a status line that says so.

[Unreleased]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.6...HEAD
[0.1.6]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/releases/tag/v0.1.1
