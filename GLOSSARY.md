# Convocados

Football game coordination: recurring games, rosters, RSVPs, payments, rankings.

## Language

### Core

**Event**:
The recurring game series — one row that occurrences advance through in place.
_Avoid_: Game (for the series), fixture, tournament

**Game**:
A single occurrence of an Event (`currentGameId` while live; history keeps past ones).
_Avoid_: Occurrence, match (match = one played Game's scoreline), session

**Roster**:
The ordered list of players on an Event's current Game — active spots first, bench past `maxPlayers`.
_Avoid_: List, squad, players table

**Position**:
GK/DEF/MID/FWD on a roster row — a player's own preference, optional, and the input the rotation suggestion reads.
_Avoid_: Role, slot, place, formation

### Season

**Crew**:
A persistent, Event-scoped team identity — the group that plays together across seasons. Entering a Season is a **Season Entry**, not the Crew itself.
_Avoid_: Team, squad, group, roster (the roster is the Event's)

**Captain**:
The one person responsible for a Crew: they propose its player changes and run its operations — and only their own.
_Avoid_: Role, admin, president, coach, organizer (the organizer is the Event's owner)

**Place**:
A row's numbered spot in a Season table. Rows level on every ranking criterion share one Place.
_Avoid_: Position (a pitch role — see Roster), rank (that is Season Rank)

**Rank Points (RP)**:
A player's score in one Season: 3 for each win, 1 for each draw, 0 for each loss, counted from zero at the start of every Season.
_Avoid_: Points (that is the Crew league's score), Elo, rating (that is Skill Rating, which never feeds RP)

**Tier**:
A named band of RP (Bronze to Master). Its cut-offs are fixed shares of the most RP a Season can award, so the Season's length and the Event's recurrence set them.
_Avoid_: Division, league, level

### Notifications

**Reminder Timings**:
The organizer's per-event selection of which pre-game reminders exist (`24h`/`2h`/`1h`). Gates every channel at emission.
_Avoid_: Reminder preferences (that's the user-level `NotificationPreferences`), muteReminders (retired)

**Webhook Event**:
An immutable domain fact delivered to a subscription as lean parameters — no rendered copy, no pacing hints. Clients render.
_Avoid_: Message, notification payload (those imply copy), alert

**Importance dial**:
The `events` list on a Webhook Subscription — the owner's declaration of which facts that subscription hears. Empty = all.
_Avoid_: Filter (this is a selection of interest, not a suppression of noise)

**Nudge Escalation**:
The payment chase lifecycle: three debtor nudges of increasing social pressure, then an organizer alert.
_Avoid_: Payment reminders (too vague — also the user-pref channel flags), dunning
