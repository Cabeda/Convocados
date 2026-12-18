# Match Events attach to GameHistory; team score is derived from goals

## Status

accepted

## Context

We want per-player goals and assists, but Convocados has no
live match capture, and the canonical score already lives in the immutable `GameHistory`
snapshot — the live `Game` does not persist team assignments or scores.

## Decision

Introduce a **Match Event** — a single recorded occurrence in a settled Game's timeline,
keyed on **`GameHistory`** (the same home as `MvpVote` and the score):

- v1 types are **Goal** and **Assist**; the model is general (`goal | assist | sub | note`)
  so substitutions and cards can be added later without a migration.
- Each Goal carries an optional assister, optional minute, a team side, and `ownGoal` /
  `penalty` flags. Attribution is to the persistent **EventPlayer** (`scorerEventPlayerId`),
  with a free-text name fallback for unlinked guests.
- A Goal may record **several goals at once** via `count` (default 1). "Player X scored 3"
  is a single row with `count: 3` rather than three rows, so a high-scoring game does not
  need one entry per goal. Bulk entries leave `minute` null; a Goal's `count` contributes
  that many to the derived team score and to per-player totals.
- Match Events are recorded **after** the Game ends — there is no live capture.
- For goal-scoring sports, a team's score is **derived** by counting its Goals once at least
  one Match Event exists; if none exist, the manually entered score stands. Own goals credit
  the opposing side. Set-based sports (tennis, padel) are unaffected and keep their set score.
- A new per-Event **Statistician** role (`EventAdmin.role`, default `admin`) may log Match
  Events without any other admin power.

## Amendment (live Wear capture)

The Wear OS live-score screen records goals live as Match Events on the game's
`GameHistory`: tapping a team then a scorer (or "No scorer") posts a Goal with the
team side and the game-clock minute. A Goal may therefore be **unattributed** —
`scorerName` is nullable when nobody is credited; it still counts in the derived
team score, renders as "Goal (no scorer)", and is excluded from per-player stats.
Set-based sports keep their set scoring. A real-time feed/read model remains out of
scope.

## Consequences

- Goals and assists may be captured live from Wear or added post-game from phone/web;
  a real-time feed is still deferred.
- Per-player goals/assists and the top-scorer view are computed by **replaying** Match Events,
  not by denormalized counters on `EventPlayer`.
- v1 ships the API plus the Android app; web and iOS follow as parity debt.
