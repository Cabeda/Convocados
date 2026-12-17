# 0060 — The Crew scoring window scales with the Season

**Status:** Accepted
**Date:** 2026-12-14 (owner decision); implemented 2026-12-17
**Relates to:** ADR 0058 (Tiers already scale with the Season), the friendly-competition pilot (#2238).
**Supersedes:** the fixed `CREW_BEST_OF = 6` / `CREW_HALF_ROUNDS = 2` window for Seasons created from now on.

## Context

The pilot Season had eight Rounds: a Crew's total counted its best six at full weight and, under `season-v2`, the next two at half. ADR 0058 scales Tier cut-offs to a Season's expected Games, but the Crew rule did not: a year-long weekly Season still counted six of about 52, while a one-month Season often had fewer than six Rounds. The organizer should not have to pick a round count.

## Decision

- New Seasons are stamped `season-v3` at creation (manual and cadence). Their Crew window scales the pilot's 6-full + 2-half split to the Season's frozen `expectedGames`: three quarters full, the rest at half — 4 → 3+1, 8 → 6+2, 52 → 39+13. Odd counts round the full part to the nearest game; full + half always equals expected Games.
- The rule is one pure function, `crewScoringWindow()` in `src/lib/leaderboard.ts`, shared by the standings total, the per-round credits, the Stakes Preview projection and the Stakes Preview availability gate. The all-games total still breaks ties.
- Started and completed Seasons keep their stamped `season-v1`/`season-v2` rule and frozen standings. A missing or invalid expected count falls back to the pilot 6+2, so an old or partially populated Season cannot silently change its scoring.
- `expectedGames` is already frozen on the Season when it activates (ADR 0058) and recomputed when an active Season's window changes, so the window cannot move mid-Season.

## Consequences

- A short Season no longer demands six games before a Crew's best results count, and a long Season rewards consistency across the whole calendar instead of capping at eight.
- The Stakes Preview stays exact: its projection and its "all rounds played" gate use the same scaled window that scores the standings.
- The web table labels full, half and dropped rounds for v3 in all six locales; Android renders server-computed points and needs no change.
- `CONTEXT.md` now describes a Season Round as an eligible Game in the Season window rather than "the first eight".
