# 0059 — The Season calendar is a cadence, not a form

**Status:** Accepted
**Date:** 2026-12-08

## Context

An organizer had to create each Season by hand: a name and two dates, every time, with the
rule that no two windows overlap. Forgetting meant a gap with no Season, and the dates were
the kind of administration the app exists to remove.

## Decision

An Event may pick a **cadence**: `quarterly`, `yearly` or `portuguese-league` (August to
May). `null` keeps the manual form.

- Periods are calendar-anchored UTC days and disjoint by construction, so there is no gap
  and no overlap. The league leaves June and July as an off-season.
- Picking a cadence creates the current and the next Season at once
  (`PUT /api/events/{id}/season-cadence`). An hourly sweep (`/api/cron/season-cadence`)
  keeps the next one coming. A page read never creates anything.
- The cadence fills gaps and never rewrites history: a window that overlaps a live Season
  (manual or earlier) is skipped, and a period whose Season was cancelled stays skipped (the
  organizer's decision is not revisited; they can still create that window by hand).
- A Season still starts by hand. Setting up its crews is a decision, so the owner and admins
  get one `season_prep` notification seven days before a Season opens, with a link to it.
  `Season.prepNotifiedAt` latches it to one per Season.
- Seasons need Elo and balanced teams, as before: without them the cadence is refused and
  the sweep creates nothing.

## Consequences

- Turning the cadence off keeps every Season already made.
- The notification reaches Android through the existing event-updates channel. The Android
  Seasons screen shows the same four choices as web ([#2249](https://github.com/Cabeda/Convocados/issues/2249)),
  writing `null` for Manual so turning the cadence off leaves existing Seasons untouched.
