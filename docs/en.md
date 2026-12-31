# Sherbrooke transit (STS)

The **next departures** of the Société de transport de Sherbrooke (STS) buses
and the **disruptions** announced at your stops, in Gladys.

Unofficial integration: not affiliated with, nor endorsed by, the STS. "STS"
and "Société de transport de Sherbrooke" are trademarks of the Société de
transport de Sherbrooke. The integration has never been tested in a real
Gladys: its tests run against fake servers built from the GTFS-Realtime
documentation and the shape of the public STS feed (synthetic data).

## Get started in 3 steps

No technical knowledge needed, and no account: there is **nothing to create,
no key**.

1. **Check your house address in Gladys**: _Settings → Houses_. The house must
   have a position on the map. The integration uses it to find the stops near
   your home. The position stays in your Gladys.
2. **Install the integration** from the integration catalog, and accept the
   access to the house position. Open its configuration page and click
   **Save**, without filling anything.
3. Open the **Discover** tab of the integration. The 3 stops closest to your
   home are offered there, with their name and the direction of their routes,
   e.g. "STS – King / Wellington (14 → Université de Sherbrooke, 3 → Carrefour
   de l'Estrie, …)". Click **Add** on each one you want.

That's it. Each stop now gives its **next departures** and the
**disruptions** the STS announces there.

The message at the top of the configuration page tells what to do next, e.g.
"Ready: 3 stops to add. Open the Discover tab…".

Device names start with **STS –**. You can rename them freely in Gladys.

### Show the departures on the dashboard

1. Open the dashboard and click **Edit**.
2. Add a widget and pick **STS departures**.
3. Choose the stop, then save.

The departures are **scheduled times**, marked with a **~**: "~12 min" means
"scheduled in 12 minutes".

## What about real time?

The STS publishes a real-time departures feed, but it has been **empty and
frozen since December 8, 2025** (checked December 8, 2026). The departures
therefore come from the STS **timetable**, through Transitous, a free
community service, read every 2 minutes at most.

The **disruptions** are live: the STS publishes its notices ("stop 552 will
not be served tonight") in an open feed, read every 5 minutes at most for all
your stops at once.

## Watch other stops (work, school…)

For a stop far from home:

1. At the bottom of the configuration page, click **Find a stop**. Type a
   street name or the stop number, e.g. "Wellington" or "Belvédère".
2. The answer lists the stops with their number and the direction of their
   routes, e.g. `5100 — King / Wellington (14 → Université de Sherbrooke, …)`.
3. Copy the number (`5100`) into **Stops**, save, then add the stop in the
   **Discover** tab.

The number is the one written on every STS stop sign.

### Going further

The **Stops** field takes several numbers separated by commas, a route filter
after `@` and a name after `:`.

| Entry               | Meaning                                     |
| ------------------- | ------------------------------------------- |
| `5100`              | every route calling at stop 5100            |
| `552@7`             | route 7 only                                |
| `5100@1\|7`         | routes 1 and 7                              |
| `552@7:Bus to work` | route 7, shown under the name "Bus to work" |

With a route filter, the device only shows the disruptions of those routes at
that stop.

## What each device holds

- **Next departure**, **Departure 2**…: minutes to wait. 999 means no
  departure is scheduled in the timetable read.
- **Next departure route**…: the route number ("7", "X800").
- **Next departures**: a summary, e.g. `1 ~3 min · 7 ~11 min`.
  A wait of more than 2 hours reads in hours ("~7 h"), from 48 hours in days
  ("~3 d").
- **Alerts**: "Normal", "Disrupted" (stop not served, reduced service,
  significant delays) or "Notice" (detour, stop moved, other notice).
- **Alert message**: the STS text (often in French only), empty when all is
  normal.

When the disruptions feed cannot be read for 15 minutes, or is unreadable,
undated or has not moved for more than 24 hours, **Alerts** reads "Unknown"
and the message is emptied, rather than show "Normal" without knowing; the
configuration page says so too. A feed missed once leaves the last value for
those 15 minutes. The departures keep being read.

When the timetable cannot be read three times in a row (4 to 6 minutes), the
stop shows 999, no route and "Timetable unavailable", and the configuration
page says why, until the next good read. Beyond 5 minutes, "Departure
approaching" does not announce late the thresholds crossed meanwhile. An empty
board is checked by asking Transitous again for noon of the next service day:
with departures then, it is the night (or the weekend of a weekday route) and
the stop reads "no departure"; empty too, the departures are unknown, not "no
departure".

When Transitous does not know one of the platforms of the stop, the summary ends
with "(incomplete list)": the departures of the other platforms are right, some
may be missing.

## Scenes

**Trigger:** **Departure approaching**: a departure is less than 1, 2, 3, 5,
10 or 15 minutes away. Example: "when the 7 is 5 minutes away, turn on the
entrance light".

**Action:** **Read the next departures**: e.g. a message every morning "Your 7
leaves in {{minutes}} minutes". `count` is 0 only when no departure is coming.
When the departures are unknown (stop removed, timetable unavailable), the
action fails and gives no value: `count` is **empty**, and the condition
"`count` = 0" is false.

To react to a disruption, use a condition on the device's **Alerts** value.

## Troubleshooting

| Message or symptom                           | What to do                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| "set the address of your house"              | _Settings → Houses_: place the house on the map, then save the integration configuration again.                                                     |
| "Gladys did not share your house's position" | Reinstall the integration and accept the access to the position, or type stop numbers.                                                              |
| Nothing in the Discover tab                  | Read the message of the configuration page: it says what is missing.                                                                                |
| "Stop … is not in the stop list"             | Check the number on the sign. A brand-new stop comes with the next version of the integration.                                                      |
| A stop stays at 999                          | No departure scheduled (at night), a route filter matching none of the routes of the stop, or "Timetable unavailable": read the configuration page. |
| Alerts reads "Unknown"                       | The STS feed does not answer or is frozen: the configuration page and the logs say so. Departures stay up to date.                                  |

## Rate and limits

- Timetable (Transitous): one request per stop and refresh interval, every 2
  minutes at most per stop (a "Read the next departures" scene action also
  reads when it runs).
- Disruptions (STS): one request for every stop, every 5 minutes at most, and
  an "unchanged" answer downloads nothing again.
- When a server refuses (too many requests, outage), the integration waits
  before asking again: at least what the server asks, first 1 minute, then
  twice as long after each refusal, 6 hours at most. One stop failing at
  Transitous does not pause the others.

## Privacy, data and licences

- The house position is only used to look for the nearby stops, in the stop
  list shipped with the integration: it is sent nowhere.
- Stop list and disruption notices: open data of the Société de transport de
  Sherbrooke, data set "Transport en commun" on
  [Données Québec](https://www.donneesquebec.ca/recherche/dataset/transport-sts),
  licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The stop
  list is derived from the GTFS (only the number, name and position of the
  stops are kept).
- Departures: [Transitous](https://transitous.org/sources/), a free community
  service, from the STS timetables.
- No STS logo: the STS publishes no logo for third-party use (see `TODO.md`).
- Integration code: Apache 2.0 licence.
