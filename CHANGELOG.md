# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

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

[Unreleased]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-sherbrooke-transit/releases/tag/v0.1.1
