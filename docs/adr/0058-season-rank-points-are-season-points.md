# 0058 — Rank Points are the Season's points

**Status:** Accepted
**Date:** 2026-12-07
**Supersedes:** the Elo-style pricing, the K factor, the provisional state and the
equal-count Tier edges of [ADR 0031](./0031-seasonal-rank-ladder.md) and
[ADR 0056](./0056-season-rank-is-earned-in-the-season.md). The Season Rank ladder, the six
Tier names and the Season Crew league are unchanged.

## Context

After ADR 0056 a Season still started everyone at 0, but a game still paid a different
number of Rank Points (RP) depending on lifetime Skill Rating, the K factor and the
clamp. Players kept asking why someone with more games, or more losses, sat above them:
the number could not be re-derived by looking at the table. The ladder also showed a
different "Pts" column next to RP, ordered by the first, so the columns on screen did
not explain the order.

## Decision

- **RP are the Season's points.** From zero at the start of every Season, a win is 3, a
  draw is 1 and a loss is 0, counted over the Season's qualifying games. This is the
  scoring the Crew league already uses for each member, so there is one rule. Skill
  Rating no longer feeds Season Rank at all; it still drives team balancing.
- **One column, one order.** The player table's single "RP" column replaces the old
  "Pts". The order is RP, then fewer games played, then goal difference, goals for and
  wins. Rows level on all of those share one **Place**; the name only orders the
  display. Every criterion is a visible column, so a reader can say why a row is where it is.
- **Tiers scale with the Season.** Tier cut-offs are fixed shares of the maximum RP the
  Season can award (3 × expected games): 0, 10 %, 20 %, 32 %, 45 % and 60 %. The expected
  games count is the Event's recurrence rule applied over the Season window, floored at 4
  and falling back to 8 when the Event does not recur. It is worked out when the Season
  activates (or lazily for a Season that was already running) and stored on the Season
  (`expectedGames`), so the cut-offs do not move mid-Season. Editing the window of an active
  Season recomputes it. A one-month weekly Season and a one-year weekly Season therefore
  ask for the same share of the available points.
- **No provisional state.** RP is exact from the first game. Every member has a Place and
  a Tier from game one; members with no games share the last Place.
- **Completed Seasons are re-frozen lazily.** A completion snapshot written under the old
  rule has no `ruleVersion`; the first read of such a Season derives RP and Tiers again from
  game history and writes a new snapshot. The old snapshot's Crew standings and winner are
  copied across untouched, so the result of the Season does not change.
- **Reading goals is season-scoped.** The player table adds goals, assists and MVP awards,
  replayed from Match Events and MVP votes inside the Season window. They are optional,
  entered after the game, and never decide a Place.

## Considered options

- **Keep Elo-priced RP and only explain it.** Rejected: the explanation was a per-game
  payout that depended on hidden Skill Rating, which is exactly what players could not
  check. Showing it would also have meant exposing Skill Rating through the payouts.
- **Rank by points per game.** Rejected: it stops a player leading through volume, but it
  rewards sitting out the games you might lose. A Season is meant to reward showing up;
  the fewer-games tie-break and the visible W-D-L cover the fairness concern.
- **Percentile Tiers of the live table.** Rejected: that is Place under another name, and
  with ten players it leaves one or two in each Tier.

## Consequences

- Per-game RP movement is a fixed +3, +1 or +0, so showing every player's per-game results
  discloses nothing about Skill Rating. The Stakes Preview becomes exact: the scenarios are
  the three results and the Place and Tier each would give.
- A Tier is a pure function of RP, so more RP never gives a lower Tier and the Tier never
  contradicts the Place.
- `Event.rankAnchor` and `Event.rankTierEdges` are no longer read for anything but old
  snapshots. They are left in the schema and can be dropped in a follow-up.
- Seasons re-frozen under the new rule show different player numbers than before. The
  Crew winner of every completed Season is unchanged.
