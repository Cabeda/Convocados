# 0056 — Season Rank is earned in the Season

**Status:** Accepted
**Date:** 2026-12-03
**Superseded in part by** [ADR 0058](./0058-season-rank-points-are-season-points.md): the payout clamp, the provisional fast K and the per-Season percentile Tier edges are replaced by 3/1/0 Rank Points and scaled Tier cut-offs. Starting every player at 0 stands.
**Supersedes:** the seeding, soft-reset, signed-hidden-Rank and frozen-tier-edge parts of
[ADR 0031](./0031-seasonal-rank-ladder.md). The ladder, the Rank Point unit, the payout
clamp and the provisional fast K are unchanged.

## Context

Players reported that some Ranks were too high and others too low. One player won and
still read 0. A replay of one production Event's Q4 2026 Season (11 games, 17 members)
against production data showed four causes. Players are anonymised below.

1. **Each player was priced on their own skill against the opponents' team average.**
   Teams are balanced, so a strong player on an even side was priced as a heavy favourite.
   A top-rated player went 5‑1‑3 and lost 376 RP. A low-rated player went 4‑1‑4 and gained
   398.
2. **The seed outweighed the Season.** Seeds were `(skill − anchor) × 10`, which ran from
   0 to 2,625 RP. One game moves about ±70 to 250 RP, so the order reproduced lifetime
   skill. The top seed was Master on a net of +40 RP, and a member who had played no game
   was Master too.
3. **The hidden Rank went negative and the display was clamped at 0.** A player seeded at 0
   (skill below the anchor) who then lost was in hidden debt, and later wins and draws
   showed as 0 → 0.
4. **Tier edges were frozen once from the seed spread.** 7 of 17 members were Master.

Also, the `20260918180000_rank_points_rescale` migration deleted every completion
snapshot. Q2 2026 had completed four days earlier, so it lost its frozen result for good.

## Decision

- **A game is priced team against team.** A player's expected score is
  `E(team average skill, opponents' average skill)`. Every member of a team gets the same
  payout, apart from the K factor, so a winning team always gains.
- **Every player starts a Season at 0.** Lifetime skill only prices each game. It never
  pre-loads the ladder, so there is no anchor and no soft reset.
- **The hidden Rank never goes below 0** (`applyGame` floors it). The per-game delta that
  is recorded is the change the ladder actually made, so `before + delta = after`. A
  player at 0 who loses gets no "Rank updated" push, because nothing moved.
- **Tier edges come from the Season itself.** They are equal-count percentiles of the
  established (≥ 3 games) displayed Ranks, worked out on every replay. Each edge sits at
  least one even-game win (160 RP) above the one before, so an early Season where
  everyone is near 0 is Bronze and not Master. A completion snapshot freezes its edges.
  `Event.rankAnchor` and `Event.rankTierEdges` are no longer written. They are still
  read as a fallback for snapshots frozen before this change.
- **A completed Season with no snapshot is frozen again the first time it is read.**
  This covers reading the Season directly and loading it as the prior Season for the
  next one.

## Consequences

- The ladder now ranks this Season's results. In the Q4 2026 replay the top three are
  a low-rated 3‑0‑1 player (402), the top seed (401) and the 5‑1‑3 player (385). Members
  who have not played sit at 0.
- Tiers are relative: a player's tier can drop while they sit out, if others climb past
  them. The completion snapshot freezes the final tiers.
- The floor makes the ladder slightly non-zero-sum, because a player at 0 cannot pay for
  the opponent's gain. This was accepted: every result that pays is visible.
- Snapshots frozen before this change keep the old formula's numbers. History is not
  rewritten.
