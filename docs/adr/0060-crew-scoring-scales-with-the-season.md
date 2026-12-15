# 0060 — Crew scoring scales with the Season

**Status:** Accepted (owner decision, grilling session 2026-12-14, #2227)
**Date:** 2026-12-15

## Context

The Crew league counted a fixed window for every Season: the pilot's best six
per-Game scores at full weight, plus (from `season-v2`, #2238) the next two at
half weight. That is the best six of roughly 52 Games on a year-long weekly
Season, and more Games than a one-month Season ever plays. ADR 0058 already
scales the player Tiers to the Season by the expected-games count stored on
the Season (`expectedGames`: the Event's recurrence rule over the Season
window, floored at 4, 8 without a recurrence, fixed when the Season
activates). The Crew rule needed the same treatment, with no round count for
the organizer to pick.

## Decision

- **New Seasons are created with `season-v3`.** `CURRENT_RULE_VERSION` is
  stamped on every Season created by hand or by the cadence sweep, exactly as
  `season-v2` was. The rule version never changes on a stored Season, so
  Seasons already created — started, in review, or completed — keep
  `season-v1`/`season-v2` and their standings. Completed Seasons' frozen
  snapshots are untouched.
- **The six-plus-two split scales to `expectedGames`.** Three quarters of the
  expected Games count at full weight and the remainder at half, rounded to
  the nearest Game and always totalling the expected count: 4 expected Games
  → 3 full + 1 half, 8 → 6 + 2 (the pilot shape, unchanged), 52 → 39 + 13.
  Games beyond the credited window earn a Crew nothing. Because the split
  reads the same stored `expectedGames` as the Tier cut-offs, it is fixed when
  the Season activates and follows a window edit of a live Season the same
  way the Tiers do; a missing or invalid count falls back to the pilot's
  eight Games (6 + 2).
- **The tie-break is unchanged.** Crews level on the Season total are still
  separated by their total across all represented Games, then by name.
- **One answer, every surface.** `crewScoringWindow` in `src/lib/leaderboard.ts`
  is the single place the window is computed; the standings, the Stakes
  Preview projection, the viewer Crew delta, and the web table's labels all
  read it. The Stakes Preview's availability gate runs to the credited window
  for `season-v3` Seasons (their expected games) and keeps the pilot's eight
  rounds for older rules.
- **The glossary fixed.** `CONTEXT.md`'s Season Round no longer claims a
  fixed eight: a round is any eligible Game in the Season window, and the
  Crew Round Score entry carries the three rules above.

## Consequences

- A year-long Season's Crew race is decided over 39 full-weight Games, not
  the best six of 52; a four-Game Season no longer pretends to have six.
- Playing more Games together still can never lower a Crew's total, and
  missing Games protects at most the half-weight tail of the window.
- The organizer picks nothing: Season length comes from the window they
  already set and the Event's recurrence, the same inputs the Tiers read.
