# 0060 — Crew scoring scales with the Season

**Status:** Accepted
**Date:** 2026-12-14 (owner decision; implemented 2026-12-17)
**Relates to:** [ADR 0058](./0058-season-rank-points-are-season-points.md) (Tiers already scale
with expected Games), [ADR 0059](./0059-season-calendar-is-a-cadence.md) (Seasons can span a
month or a year). The Crew's mean-of-members round score and the all-games tie-break are unchanged.

## Context

The pilot Season had eight rounds and the Crew league counted the best six of them; ADR 0058
added half credit for the next two. Both numbers were constants. A year-long weekly Season
therefore still picked six wins out of roughly 52, while a one-month Season could have fewer
than six Games to pick from — the organizer had no say, and the rule did not fit the window.
ADR 0058 already stores the Season's expected Games (`expectedGames`) when it activates; the
Crew rule needs the same treatment so every Season asks for the same share of its Games.

## Decision

- **One shared window.** `crewScoringWindow(ruleVersion, expectedGames)` in
  `src/lib/leaderboard.ts` is the only answer to how many of a Crew's best Games count at full
  weight and how many at half. `crewPoints`, the Crew standings, the Stakes Preview projection,
  its round-availability gate and the web tooltips all read that one function.
- **New Seasons scale.** The current rule becomes `season-v3`, stamped when a Season is created
  (manual or cadence). Its window is three quarters of the Season's expected Games at full
  weight and the rest at half, rounded so the two parts always sum to the whole: 4 → 3+1,
  8 → 6+2, 52 → 39+13. The all-games total still breaks ties.
- **Existing Seasons keep their rule.** `season-v1` (best six) and `season-v2` (six plus two at
  half) keep their exact semantics and their stamps; started and completed Seasons do not
  change. A `season-v3` Season whose expected count is missing or invalid falls back to the
  pilot's 6+2.
- **No new organizer choice.** The expected Games already come from the Event's recurrence over
  the Season window, so nobody has to pick a round count.

## Consequences

- A short Season asks for three full wins and one half win instead of six full wins; a long one
  asks for 39 full and 13 half instead of six. Playing another Game never lowers a Crew's total.
- `expectedGames` is frozen at activation and the rule is stamped at creation, so neither moves
  mid-Season; editing a window or the roster still replays standings under the frozen values.
- Old snapshots and old clients are untouched: they carry their own rule version (or none), and
  the Crew standings stored in a snapshot are the ones computed under that rule.
