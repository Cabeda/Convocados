# Convocados — Domain Glossary

## Post-game wrap-up
The settlement checklist presented after a **Game** ends: score entry, payment confirmation, MVP voting. Rendered as a banner on the event page. Visible **only** to people involved in settling that specific Game:
- **Owner** and **Admin** — always, regardless of whether they played.
- **Participants** — anyone on the settled Game's teams or payment roll.
- **Debtors** — anyone with an unpaid entry on the settled Game's payment roll.

Hidden from everyone else (spectators, followers who didn't play); they read results on the history page. The banner disappears once the wrap-up is complete (score + payments + MVP).
_Avoid_: post-game banner (UI name only), wrap-up card

## Participant (of a Game)
A person present on a specific Game's teams or payment roll, as captured for that Game (a `GameHistory` snapshot's `teamsSnapshot`/`paymentsSnapshot`, or the played **Game**'s participants when no snapshot exists yet). The gating condition for the Post-game wrap-up and MVP voting.

Distinct from **Player** (the current/live game list): a Player of next week's Game is *not* a Participant of last week's settled Game. "Participated in the game" always means the settled Game, never the live list.
_Avoid_: attended, was on the list

## Event
A recurring series or one-off template. Holds configuration (title, location, sport, maxPlayers, recurrence rule, payment settings, priority settings). The container for one or more Games. URL: `/events/:id`.
_Avoid_: game (when referring to the series)

## Discoverable Event
An Event with `isPublic = true`. Discoverable Events appear in the public listing (`/public`), `/api/events/public`, the sitemap, and the `/llms.txt` agent index. Discoverability is about *finding* an Event, never about being allowed to read it.
_Avoid_: public (as a synonym for readable), listed

## Unlisted Event
An Event with `isPublic = false`. Absent from every listing and index, but still anonymously readable by anyone holding its link — unless password-locked. Link-sharing is the product's core distribution mechanism, so unlisted is not the same as unreadable.
_Avoid_: private (implies inaccessible), hidden

## Accessible Event
An Event a caller is permitted to read, by id. Every Event is accessible by link; only password-locked Events (`accessPassword` set) deny anonymous reads, answering `{ "locked": true }` and requiring a session, invite, or password. See ADR 0034.
_Avoid_: visible, readable (ambiguous — see Discoverable Event)

## Game
A single occurrence of an Event — one date, one player list, one score. The unit of participation: Players join a Game, RSVPs answer a Game, payments settle a Game. A non-recurring Event has exactly one Game. A recurring Event spawns a new Game on each recurrence cycle.

A Game has a lifecycle: `upcoming → in_progress → played | cancelled`. Transitions are lazy (triggered on first GET after the time condition is met).
_Avoid_: event (when referring to a single occurrence), instance, occurrence (code uses `Game` exclusively)

## Friendly Game
A Game marked with `isFriendly: true` by the Owner/Admin. Friendly Games are excluded from Skill Rating calculations. All other mechanics (attendance, payments, MVP voting, stats counting) remain unchanged. Settable at any time — before, during, or after the Game. Toggling retroactively triggers Skill Rating reprocessing for the Event.

Use cases: casual sessions with guests, holiday matches, unbalanced rosters, first-timer introductions.
_Avoid_: exhibition, practice, scrimmage

## Match Event
A single recorded occurrence in a settled **Game**'s timeline — a **Goal**, an **Assist**, a substitution, or a note. Captured *after* the Game ends, never live. A Game's match timeline is the ordered list of its Match Events.
_Avoid_: incident, log entry, timeline item

## Goal
A **Match Event** crediting a player with scoring. For goal-scoring sports a team's score is the count of its Goals; set-based sports (tennis, padel) keep a manual set score and have no Goals. One Goal row may stand for several goals via its `count` ("X scored 3" is a single row with `count: 3`).
_Avoid_: point, goal count, score (that is the team total)

## Assist
A **Match Event** crediting the player who set up a **Goal**. Optional on a Goal; the scorer or an organizer names the assister.
_Avoid_: assist point, secondary assist

## Season
A bounded, optional competition within an **Event**. Account-linked **EventPlayers** join explicitly during registration. **Membership is whole-window** for **Crew** scoring: once enrolled, a member counts for their Crew in every eligible non-friendly **Game** whose day falls inside the Season window, regardless of when they were added — enrollment has no effective date. Only withdrawal removes them from Crew scoring, from the withdrawal moment onward; re-adding re-covers the whole window. The player table is wider than membership: everyone who played a qualifying Game in the window ranks, member or guest. A player absent from a Game's lineup simply earns nothing for it.

The Season window is **day-granular**: the opening and closing calendar days count in full, so a Game on either boundary day qualifies regardless of kickoff time. Standings, **Crew** scores, and **Season Rank** are pure replays over the current window, membership, and Crew assignment — editing any of those recomputes immediately, with no separate recalculation step. A completed Season stays frozen until an audited reopen.

A Season moves through registration, active competition, result review, and completion, or is cancelled. It starts every participant's **Rank Points** at zero and resets its own standings and awards, but never resets the Event's long-lived **Skill Rating**, which continues to support team balancing across Seasons. An Event has at most one live Season (`active` or `review`) plus any number of `registration` Seasons with non-overlapping windows (past recording, future prep); at most one window contains a given day. `status` is the lifecycle source of truth; `isCurrent` (today in window, never when cancelled) is derived for display only.
_Avoid_: league (a possible competition format, not the time boundary), Skill Rating season

## Crew
A named, Season-specific group of three to five confirmed **Season** participants competing as one entry in the Season standings. Players form Crews themselves; unassigned participants may enter registration as free agents.

Crew membership is independent of **Game** participation and match-team assignment. It creates a shared competitive identity, not an obligation to attend or a guarantee that Crew members always play on the same side. Crew assignment is read at calculation time: moving a member between Crews, adding or removing members, or editing the Season window recomputes every affected **Crew Round Score** (pure replay, ADR 0037).
_Avoid_: Team (the side fielded in one Game), squad (implies a fixed lineup)

## Season Round
An eligible **Game** inside the **Season** window. An eligible Game is played, non-friendly, and has two immutable match-team lineups. There is no fixed round count: standings always replay the whole window, so a Season holds as many rounds as eligible Games it contains — four expected Games on a short Season, a year of weekly ones on a long one. Cancelling a Game, marking it Friendly, or removing its usable lineups removes it from the Season; a later eligible Game in the window takes its place. (The pilot format's first-eight limit survives only as the Stakes Preview gate of older Seasons.)
_Avoid_: fixture (Games are not scheduled specifically for the Season), matchday

## Season Contribution
The 3, 1, or 0 points earned by a confirmed **Crew** member for a win, draw, or loss in a **Season Round**. Only players assigned to an immutable match-team lineup contribute. Bench and payment-only participants do not.
_Avoid_: Skill Rating points, individual Season score

## Crew Round Score
The arithmetic mean of all Season Contributions earned by one **Crew** in a **Season Round**, or zero when no member contributes. A Crew's standing totals its best Crew Round Scores under the Season's rule: `season-v1` counts the best six; `season-v2` counts the best six at full weight plus the next two at half; `season-v3` (the rule new Seasons are created with) scales that split to the Season's expected Games — stored on the Season when it activates, like the **Tier** cut-offs — so three quarters of the expected Games count at full weight and the rest at half (4 expected → 3 + 1, 8 → 6 + 2, 52 → 39 + 13). Games beyond the credited window earn a Crew nothing but still count toward the tie-break: crews level on the Season total are separated by their total across all represented Games, then by name. Seasons created before `season-v3` keep their rule, started or completed.
_Avoid_: team score (the Game's goals or sets), Crew Rank

## Skill Rating
The hidden, per-Event Elo value (`EventPlayer.rating`, today backed by the legacy `PlayerRating` store) that estimates a player's long-run skill. Seeded at 1000, symmetric (K=48 under six games, 32 after), unbounded, and never reset. Drives team balancing only: it never feeds **Season Rank**, **Rank Points**, **Tier** cut-offs or the **Stakes Preview**.
_Avoid_: ELO (the formula's name, not the value), MMR, Season Rank

## Rank Point (RP)
A player's score in one **Season**: 3 for each win, 1 for each draw, 0 for each loss, counted over the Season's qualifying Games from zero at the start of every Season. The same 3/1/0 scoring the **Crew** league uses for each member, so there is one rule. Exact from the first Game, whole numbers, never negative, and independent of **Skill Rating**.
_Avoid_: Points (the Crew league's score), Elo, rating, Rank (the table, not the number)

## Season Rank
The visible table of a **Season**'s players, ordered by **Rank Points**, then fewer Games played, then goal difference, goals for and wins. Rows level on every criterion share one **Place** (1, 2, 2, 4); the name only orders the display and never splits a Place. Everyone who played a qualifying Game has a Place and a **Tier** from the first Game — Season member or guest — and members who have not played yet also appear at zero. Players with no **Crew** are shown in their own "Uncrewed players" section below the crewed rows, keeping their overall Place. Every criterion is a visible column, so the order can be re-derived by reading the table. Goals, assists and MVP awards are shown but never decide a Place.
_Avoid_: ELO, MMR, rating, points, leaderboard position

## Place
A row's numbered spot in a **Season** table. Rows level on every ranking criterion share one Place. Members with no Games share a Place with each other.
_Avoid_: position (a pitch role), rank (that is **Season Rank**)

## Tier
A named band of **Rank Points**: Bronze, Silver, Gold, Platinum, Diamond, Master. Its cut-offs are fixed shares of the most RP a **Season** can award (3 × the Season's expected Games): 0, 10, 20, 32, 45 and 60 %, rounded and strictly increasing. Expected Games is the Event's recurrence rule over the Season window, at least 4, and 8 when the Event does not recur; it is stored on the Season (`expectedGames`) when the Season activates, so the cut-offs do not move mid-Season. A Tier is a pure function of RP: more RP never gives a lower Tier.
_Avoid_: rank, division, league, medal

## Rank Standing
Where a player sits in a **Season**'s **Rank** right now — their RP, **Place** and **Tier** — the value shown before a Game's score lands, and what the **Season Rank** settles to after that Game counts. Rendered on the post-game card as "Rank Standing" whenever the wrap-up Game has no score yet, with a cue that scoring is what moves it.
_Avoid_: current rank, leaderboard position, MMR

## Rank Movement
The before → after change in **Season Rank** caused by one counted Game: exactly +3, +1 or +0 RP, the Place and Tier it left the player in, and the count-up on the post-game card. A loss pays +0 and is shown as such. Rendered as "Rank Updated" only once the Game has a score. Absent while the Game is unscored — then only **Rank Standing** shows.
_Avoid_: rank change, Elo swing, MMR delta, provisional (retired: RP is exact from Game one)

## Stakes Preview
The exact Season outcome of the current, unplayed **Game** under each of the three results, shown to **Season** participants on the team view during team formation: each lineup player's **Crew** association, their **Season Contribution** and **Rank Points** (+3 / +1 / +0), the **Place** and **Tier** each would give (Place assumes the narrowest scoreline, since goals can still move players level on RP and Games), each **Crew**'s resulting **Crew Round Score**, and the Crew standings position. Shown only while the Season still has an available **Season Round**; tournament points display as whole numbers.
_Avoid_: prediction, forecast (implies certainty), odds


## Player
A participation record in a specific **Game** (via `GameParticipant`). The per-game row that tracks order/position. Linked to an **EventPlayer** (the persistent series identity). A pending invitation is not yet a Player; "joined" means having an active GameParticipant record in the current Game.

## EventPlayer
The persistent identity of a participant within an **Event** series. One per person per Event. Holds the name, optional `userId` link, cached Skill Rating, and win/loss/attendance counters. Either anonymous (name-keyed, no userId) or authenticated (userId-linked).

Anonymous EventPlayers can be **claimed** by an authenticated User, inheriting all history. Claim is blocked if any Game overlap exists between the two identities.

EventPlayer.name is mutable (owner/admin can rename for typo fixes or disambiguation). Name changes do not propagate to historical denormalized fields (GamePayment.playerName, MvpVote names capture the name at time of write).

_Avoid_: PlayerRating (absorbed into EventPlayer), series player

## Game Alarm
A scheduled vibration on the Wear app, relative to kickoff — SINGLE fires once at `kickoff + minute`, RECURRING fires every `minute` from kickoff. Displayed and scheduled from the same `computeAlarmTimes()` so the marks on the ring and the `AlarmManager` fire never diverge.
_Avoid_: alert, reminder, timer, notification

## Game Window
The interval `[kickoff, kickoff + sportDuration]` during which Game Alarms can fire. Game Alarm marks are bounded by it — recurring marks stop at the end so they never overhang beyond full time.

## Alert Tick
A visual mark on the Wear game-progress ring representing one Game Alarm fire point (a `minute/duration` fraction of the ring, computed from `computeAlarmTimes`). The next upcoming tick is emphasised; the progress head approaching it signals proximity. Not a timer — it shows *when* an alarm is planned, not how long until it fires.
_Avoid_: timer, countdown, tick mark, alarm indicator

## Elapsed Clock
The live `m:ss` shown on the Wear score screen, time since the effective kickoff. Distinct from Game Alarm marks and from the system time — kept compact and clear of the progress arc.

## Account-linked Player
An **EventPlayer** whose `userId` is set — the person has a Convocados **User** account. Represented in the player list by that user's profile identity (avatar, or first-initial placeholder when no image) rather than a badge: having an account is an *identity* statement, not a *protection* statement.

Its complement is the **Anonymous** EventPlayer — an unlinked, name-keyed guest, shown with an anonymous glyph.

Distinct from the **account-link protection rule** (a behavior, not a display): an Account-linked Player can only be removed from the list by themselves or the Event Owner/Admin.
_Avoid_: protected player (implies a security status rather than an identity)

## Guest Invite Link
A shareable `/invite/<token>` URL bound to an **Anonymous** EventPlayer (no account targeted). The inviter delivers it themselves (Web Share / WhatsApp / SMS) — nothing is sent by Convocados. Whoever opens it may **accept as guest** or, if logged in, **claim** instead. The token is a capability: unguessable, and the accept/decline answer is final until the Owner retracts.

_Avoid_: magic link (that term is reserved for authentication emails), open invite

## Claiming
Binding an Anonymous EventPlayer to a User account so the human's history becomes authenticated. Two trigger paths: (1) a logged-in user accepting a Guest Invite Link claims it at accept time; (2) an accepted-as-guest player later creates an account via the claim flow. Blocked when identities would collide (see merge rules).

_Avoid_: merging (that is the owner-driven duplicate-name tool), upgrading

## Owner
The User who created the Game or to whom ownership was transferred. Has full management control. A Game has exactly zero or one Owner.

## Admin
A User granted management privileges for a Game by the Owner (via `EventAdmin`). Can edit teams, archive players, approve Skill Rating, etc. Has no ownership rights.


## Follow
An explicit relationship between a User and a Game (stored in `EventFollow`). Following a Game means:
1. It appears on the User's "My games" dashboard.
2. It is the **gating condition** for receiving notifications from that Game — only followers receive push notifications (web + mobile), subject to per-event overrides and notification tiers.

Each `EventFollow` carries nullable per-type override columns (`mutePlayerActivity`, `muteReminders`, `mutePostGame`, `muteEventDetails`). Tri-state semantics with **role-aware defaults**:
- `null` — use role-based default: **Players** (active GameParticipant in the current Game) receive game-level notifications; **non-Players** do not. Falls through to global preference only for event-level types.
- `true` — suppress this notification type for this game regardless of role or global setting
- `false` — force-enable this type for this game regardless of role (this is how a non-Player opts into game-level notifications)

Distinct from "joined" (participation via Player record). A user can follow without playing, and play without following (though joining prompts a follow).

### Auto-follow rules (user-initiated only)
- Quick Join → auto-follow + prompt for push permission (if not already granted)
- Claim Player → auto-follow + prompt for push permission (if not already granted)
- Auto-link (owner adds, system recognizes user) → no follow
- Owner/admin adds you → no follow

Declining push permission does not prevent following — the user still sees the game on their dashboard, they just won't receive notifications until they grant permission later.

### Push permission prompt (web/iOS)
Triggered on dashboard load when:
1. User follows ≥ 1 game, AND
2. This device has no active PushSubscription, AND
3. User hasn't dismissed the prompt in the last 30 days (tracked in localStorage)

Appears as a dismissible banner/snackbar — never a modal. Accepting triggers the native browser permission dialog. Dismissing stores a timestamp; prompt reappears after 30 days.

## Device Registry
Push notification delivery channels are registered **per user**, not per event:
- `PushSubscription` — web push endpoints (browser/iOS PWA). Keyed on `[userId, endpoint]`.
- `AppPushToken` — FCM tokens (Android app). Keyed on `[userId, token]`.

`EventFollow` is the single source of truth for "who wants notifications for this event." Dispatch queries followers, then looks up their registered devices. This avoids N×M row explosion when a user follows many games.

### Auto-follow rules (user-initiated only)
- Quick Join → follow
- Claim Player → follow
- Auto-link (owner adds, system recognizes user) → no follow
- Owner/admin adds you → no follow

### Auto-unfollow rules
- Self-removal → unfollow
- Event archived → unfollow
- Owner/admin removes you → no unfollow

### Notification dispatch gating
Recipients for event notifications = users who follow the event (`EventFollow`) + the Owner (always, implicit permanent follow). Admins auto-follow when granted admin rights (with full notifications enabled by default).

Notifications are split into two tiers:

**Tier 1 — Event-level (all Followers):**
- New game created / list opens
- Event cancelled
- Event details changed (date/location/title)
- Recruitment ping (T-48h to non-playing Followers when game not full)
- "Few spots left" (spots remaining ≤ `recruitmentThreshold`)
- Game invite (player added by Owner/Admin)

**Tier 2 — Game-level (Players + opted-in Followers):**
- Player joined / left / bench promoted
- Game full / spot available
- Game reminders (24h, 2h)
- Post-game (merged with "new list open" for recurring events)
- Payment reminders / payment confirmed

Resolution order for each notification type:
1. Per-event override on `EventFollow` (if not null, wins)
2. Event admin default (if set)
3. Role-based default: Player in current Game → unmuted for Tier 2; non-Player → muted for Tier 2
4. Global user preference from `NotificationPreferences`
5. System default (all push enabled)

A non-Player Follower who wants game-level notifications sets their mute overrides to `false` (force-enable). The UI provides a "Get all updates" shortcut for this.

A player who joined but explicitly unfollowed will NOT receive notifications (they opted out of updates while retaining their spot).

## Quick Game
A purely local, ephemeral score-tracking session on Wear OS with interval alarms. Not connected to any server-side Game. Does not sync, has no teams, and does not require authentication. Lost when the user navigates away.

## Home
The signed-in default surface (web `/dashboard`, Android `games` route). Leads with **Up next**, then **Needs you**, then **Discover**, then a collapsed **Manage my games** section that groups Events by relationship:
- **Owned** — events where `Event.ownerId = userId`. Always visible. Includes archived.
- **Admin** — events where `EventAdmin.userId = userId`. Always visible. Archived events not shown.
- **Followed** — events where `EventFollow.userId = userId`. Archived events auto-unfollow.

Signed-out visitors see the marketing landing at `/`; a signed-in visitor is routed to Home instead. Profile pages (`/api/users/[id]`) continue to show **joined** (participation via Player records), not followed.
_Avoid_: dashboard (the old name), My Games (now the Manage section)

## Up next
The time-ordered list on **Home** of Games the user is *playing or organizing*: Events where the user is a **Participant** (roster `EventPlayer.userId`), **Owner**, or **Admin**. One row per Event (its current Game occurrence), ordered by kickoff ascending, with `in_progress` Games pinned first and labelled "Live now". Capped to a handful. Following an Event does *not* put it in Up next — followed-only Events live under **Manage my games**.
_Avoid_: my games (that's the relationship-grouped Manage view), followed games

## Discover
The glimpse on **Home** of **Discoverable Events** the user could join: public, not archived, kickoff in the future, spots remaining, excluding Events the user is already involved in (playing, organizing, or following). Ordered soonest-first, capped, ending with a link to the full public listing (`/public`).
_Avoid_: public games (the full listing), recruitment

## Home action item
A single thing the viewer personally has to act on, shown in the **Needs you** strip on **Home** and deep-linking to its Event. Four kinds, each self-clearing when done and scoped to the viewer's role:
- **fill_spots** — an Event they own/admin that kicks off within 72h with at least one open spot.
- **settle_score** — a recently ended Game of theirs with no score.
- **pay_share** — an Outstanding Balance they owe.
- **vote_mvp** — a recently ended Game they played in where they haven't cast their MVP vote.

Batch-computed server-side (not per-Event `PostGameStatus`), ordered by the deadline that closes each item, capped. Distinct from the **Post-game wrap-up** banner (which is per-Event and richer).
_Avoid_: to-do, task, notification

## Add your other games
The growth prompt on **Home** shown to a user who is a **Participant** in an Event they do *not* own — evidence they play with other groups. Nudges them to add those games so more games exist and get shared; dismissible with a cooldown. An added game is **Unlisted** by default and spread by its link, so partial adoption (guests, non-users) is expected and fine.
_Avoid_: import, sync

## Follow toggle (event detail page)
Authenticated users see a bell icon on the event detail page:
- **Bell filled** — following with notifications on (per global defaults)
- **Bell outline** — not following

Tapping the bell when not following → follows the event. Tapping when already following opens a **bottom sheet** with per-type toggles:
- Player activity (joins/leaves)
- Game reminders
- Post-game results
- Event changes (date/location/title)

Each toggle shows the effective state (resolved from per-event override or global default). Changing a toggle writes the per-event override. An "Unfollow" action at the bottom of the sheet removes the follow entirely.

## Notification Tier
The classification of a notification type by intended audience scope. Two tiers exist:

**Tier 1 (Event-level)** — delivered to all Followers of the Event. Concerns the series/event as a whole: new game created, event cancelled, event details changed, recruitment pings, few-spots-left alerts, game invites.

**Tier 2 (Game-level)** — delivered only to Players in the current Game and Followers who have explicitly opted in (by setting mute overrides to `false`). Concerns a specific Game occurrence: player activity, game full, spot available, reminders, post-game, payment notifications.

The tier is a property of the notification type, not a user setting. Users control what they receive via mute overrides on EventFollow.
_Avoid_: notification level, notification category (overloaded)

## Recruitment Threshold
A per-Event integer (`recruitmentThreshold`, default 3) controlling two event-level notifications:
1. **Recruitment ping** (T-48h): sent to non-playing Followers when the game has more than `recruitmentThreshold` spots remaining.
2. **Few-spots-left alert**: sent to non-playing Followers when remaining spots drop to ≤ `recruitmentThreshold`.

Configurable by the Owner. Set to 0 to disable recruitment notifications entirely.
_Avoid_: fill threshold, capacity warning

## Auto-Confirm Attendance
An opt-in per-Event setting (`autoConfirmEnabled`, default off) that automatically confirms regulars for the next Game occurrence without requiring explicit RSVP.

A player earns auto-confirm status by attending N consecutive games (N = `autoConfirmThreshold`, default 3). Auto-confirmed players are shown as "confirmed (auto)" and do not receive the T-48h RSVP ping. A no-show breaks the streak, forcing explicit RSVP for the next game.

Only applies to recurring Events. The Owner enables it in event settings.
_Avoid_: auto-RSVP, assumed attendance

## Payer
The one person a **Game**'s money is owed to: whoever fronted the cost is the creditor of that Game's debts. A **Payer** is not necessarily the **Owner** or an **Admin**, and is not the same as the person who collects.

_Today_: set per Game (`payerEventPlayerId`, or `payerExternalName` for someone with no account), by the Owner or an Admin only, and only from a post-game surface. A Payer with no linked `User` cannot be asked anything and has no **Payment Details** of their own.

_Planned, not built_ (ADR 0055): the **Event**'s **Default Payer** seeds each Game, any active roster player may claim the role, the role is settable before the Game starts, and a Payer may stand down for one Game, leaving it **Vacant**.
_Avoid_: creditor, who paid, collector, organizer (the Owner is a different thing)

## Default Payer
_Planned, not built_ (ADR 0055): the person an **Event** proposes as **Payer** for each new **Game**, so a crew that always pays the same way does not re-name them every week. Seeded onto the Game, never binding: it can be claimed by anyone, and the Default Payer may stand down for a single Game without losing the role.

There is no such thing today: a recurring Event carries the previous Game's payer only as a side effect of that Game's roster, and loses it on cancel.
_Avoid_: standing payer, permanent payer, owner

## Vacant Payer
_Planned, not built_ (ADR 0055): the state of a **Game** whose **Payer** role is held by nobody — never set, or withdrawn because the **Default Payer** stood down for that one Game. A Vacant Game can be claimed by any active roster player; the **Default Payer** is untouched and still seeds the next Game.

Standing down withdraws the commitment, not the identity: the Game still records who would have paid, so the Owner knows who to ask back. A Payer who stands down still owes their own share — they simply are not fronting the cost.
_Avoid_: no payer, unassigned, open payer

## Payment Details
_Planned, not built_ (ADR 0055): a `User`'s own instructions for sending them money — a Revolut link or tag, an MB Way number, another route they choose to offer. They belong to the person owed the money, not to an Event, and are published only while that person has opted in to sharing them with the crew in question.

Distinct from **Event Payment Details**, and from the method recorded when a debt is settled (what a debtor says they used). Identifiers deliberately keep their current names: the Event-level field stays `EventCost.paymentDetails` / `effectivePaymentDetails` (an older, still-live concept), and the webhook payload field stays `paymentMethods`. Renaming either breaks the public subscriber contract.
_Avoid_: payment methods as the name for a User's details (the wire field keeps that name), payout details, bank details

## Event Payment Details
The payment details the **Owner** or an **Admin** types into an Event's cost settings (`EventCost.paymentMethods`, sent on the wire as `paymentMethods`). They are the only source of transfer instructions today.

_Planned, not built_ (ADR 0055): they become the standing fallback when a **Payer** has none of their own, and the only source for a Payer who is an external name with no account. They are never copied onto a `User`.
_Avoid_: default payment methods, template

## Payment Nudge Escalation
A 3-stage automatic reminder sequence for unpaid debts, replacing the flat daily reminder:

1. **Soft nudge** (game ends): "You owe €X — tap to pay"
2. **Follow-up** (+48h): "Still pending — €X for [Game]"
3. **Social proof** (+5 days): "8/10 have paid. You're one of 2 who haven't."

After stage 3, the system stops nudging the debtor and alerts the Organizer: "2 players haven't paid after a week." The Organizer intervenes manually from there.

Tracked per (Event, Player) pair. Distinct from `paymentEnforcementLevel` (join-time gate).
_Avoid_: payment escalation ladder, dunning

## Organizer Digest
A daily summary notification replacing real-time Tier 2 pushes for event Owners/Admins who opt in (`digestMode`, default off). Fires at a configurable time (`digestTime`, default "09:00") the day before the game.

Contents: attendance count, open spots, pending payments, actions needed (e.g., confirm self-reported payments).

**Critical break-through events** still fire in real-time regardless of digest mode: game full, last spot opened, payment self-reported (needs confirmation), game cancelled.
_Avoid_: batch notification, summary mode

## No-Show
A Game participation record where the player was confirmed but did not attend. Marked manually by the Organizer in the game history UI (hidden behind expandable section, not shown by default).

Consequences: notification to the player with streak count, priority enrollment penalty (`noShowStreak` on PriorityEnrollment), and broken auto-confirm streak (forces explicit RSVP next week).

No automatic detection — manual marking only to avoid false positives.
_Avoid_: absence, missed game (overloaded with Wallet credit context)



## Outstanding Balance ("tab")
The total amount an **EventPlayer** still owes within an Event series, computed by summing unpaid `GamePayment` rows across all Games for that EventPlayer. Scoped **per-Event, per-EventPlayer** — it does not span Events.

A balance is only attributable to a person (and therefore eligible to drive a personal payment nudge) when the EventPlayer is linked to a `User` (authenticated). For anonymous EventPlayers, the balance is informational only — surfaced to the Owner/Admin, never as a personal nudge.

## Payment status lifecycle
A `PlayerPayment` (and each entry in a `GameHistory.paymentsSnapshot`) moves through:
- **pending** — owed, no action taken. Counts toward the Outstanding Balance.
- **sent** — the Player has self-reported paying (e.g. tapped "Pay & join" and confirmed they sent the transfer). Still counts toward the balance — the debt is not cleared until confirmed. Only the Player acting on their own behalf may move `pending → sent`.
- **paid** — the Owner/Admin has confirmed receipt. The only status that clears the balance. Only Owner/Admin may set `paid` (and may move `sent → paid` or `pending → paid` directly).

The Owner/Admin remains the single source of truth for money actually received; `sent` is a courtesy signal that gives the payer closure and gives the organizer a "confirm received" worklist. It never auto-promotes to `paid`.

## Manager-initiated add
A Player record created by the Event Owner or an Admin acting on behalf of someone else — typically a guest with no Convocados account, or a registered user the organizer is adding. Distinct from a self-initiated add (Quick Join, Claim), where the player themselves triggered the action.

Domain consequences of the distinction:
- **Confirmation**: manager-initiated adds surface a confirmation dialog in the web and Android apps; self-initiated adds do not. The misclick surface lives almost entirely in the manager path.
- **Auto-follow**: a manager-initiated add does **not** create an `EventFollow` on the added user's behalf; a self-initiated add does.
- **Payment enforcement**: manager-initiated adds always bypass the outstanding balance gate; self-initiated adds respect it.

## Payment enforcement level
A per-Game setting controlling how the Outstanding Balance is surfaced at join time. Stored on `Event`. Levels:
- **off** — balance not surfaced at join; current behaviour.
- **nudge** (default) — a dismissible interstitial + debt-aware join button when the joining Player has a balance > 0. Never blocks.
- **soft_gate** — joining while owing requires explicitly choosing "join and pay later," which notifies the Owner. Does not block.
- **hard_gate** — a self-service joiner whose **pending** balance exceeds the gate threshold is fully blocked from joining (no bench-waiting, to avoid the auto-promotion leak). Cleared by reaching `paid` **or** `sent` on the outstanding amount (so an offline Owner cannot strand a player).

Enforcement only applies to **attributable self-service joins** (Quick Join / Claim). Owner/Admin adding any Player — including unlinked guests — always bypasses enforcement. The gate threshold is a per-Game amount in the Game's currency (default `0` = any unpaid debt triggers it).

## Debt visibility
How Outstanding Balances are exposed:
- The **owing Player** always sees their own balance prominently (drives the nudge).
- **Other players** see only an aggregate social-proof signal (e.g. "9 of 11 paid for the last game") — never individual names.
- The **Owner/Admin** always sees the full per-Player breakdown.

A per-Game `showDebtorNames` toggle (default **off**) lets the Owner reveal individual debtor names to the whole group for clubs that want full transparency. Default is privacy-preserving to keep casual groups friendly.

## Monthly Subscription
A Player's standing relationship with an Event for one calendar month, granting the right to attend non-cancelled Event instances in that month without per-game payment, in exchange for a fixed monthly fee paid outside the app. The organizer marks the subscription `active` in Convocados once the money is received.
_Avoid_: membership, plan, subscription

A Monthly Subscription is **per-Event** — a player can be Monthly on Event A and Per-game on Event B at the same time.

## Per-game Player
A player paying the existing per-game share (`eventCost.totalAmount / maxPlayers`) on each Event instance. The default model.
_Avoid_: pay-as-you-go player, casual player

## Wallet
A per-(User, Event) running balance of **Game Units** — currency-agnostic "missed games." A Monthly subscriber earns 1 Game Unit per missed non-cancelled Event instance; redeemed automatically (1 unit = 1 free per-game share) on the player's next join. Game Units expire at the end of the calendar month following the month they were earned (in the Event's timezone).
_Avoid_: credits, balance, tab (tab remains the *currency* balance for Per-game Players)

## Drop-in Surcharge
A configurable per-Event amount added to the `PlayerPayment` of a Per-game Player who is not a Monthly subscriber for the Event in the current month. Incentivises monthly sign-up.
_Avoid_: penalty, casual surcharge

## Subscription Window
The calendar month (in the Event's timezone) a Monthly Subscription is valid for. A subscription for "2026-06" covers any Event instance whose `dateTime` is in June 2026. Outside the window, the player falls back to Per-game.
_Avoid_: billing period, cycle

## Game Unit
The abstract denomination of Wallet credit. 1 unit = 1 missed non-cancelled Event instance. The € value displayed next to a Game Unit is informational, **locked at the per-game share in effect on the day of the miss** (snapshot, not recompute).
_Avoid_: credit, token

## Transaction
An immutable row in the per-Event ledger recording a money or Game-Unit movement on behalf of a player. `amountCents` (in Event currency), `direction` (`debit` | `credit`), `reason` (enum: `per_game_share`, `cost_adjustment`, `monthly_fee`, `missed_game_credit`, `credit_redeemed`, `credit_expired`, `extras_declare`, `payment_received`, `payment_self_reported`), references to the source (`eventInstanceId`, `subscriptionId`, `extrasId`). The ledger is the single source of truth for balances, the join gate, and per-player history. `PlayerPayment.status` becomes a *projection* of the ledger.

`eventInstanceId` stores the `Game.id` of the occurrence the transaction applies to. For legacy rows (pre-ADR-0019), the value is the `Event.id` — treated as "game unknown" in per-game aggregates.

### Cost change scope
When an organizer changes the event cost, two scopes are offered:
- **This game only** — sets a per-Game cost override (`Game.costTotalAmount`). The template (`EventCost.totalAmount`) is unchanged; the next occurrence inherits the template.
- **This and all future** — updates the template. Past games are unaffected.

No retroactive bulk change. Individual past-game corrections are handled via the history edit UI, which writes `cost_adjustment` correction rows to the ledger (for post-migration games only).
_Avoid_: payment, ledger entry, journal line

## Extras Pot
The per-Event running balance of *forfeited* credit and declared spends, in Event currency. Credited by `credit_expired` transactions; debited by `extras_declare` transactions the organizer enters. Visible to all members of the Event. The pot is an honest ledger, not a money account — the app never touches real funds.
_Avoid_: surplus, organizer wallet, kitty

## Invite
A persisted request to participate in a specific **Game**, represented by a `PlayerInvite`. An Invite targets either an account-linked **EventPlayer** or an Anonymous EventPlayer through a shareable Guest Invite Link. While pending, its participation is visible as invited but is not part of the active Player list; accepting activates that Game participation and records Attendance=yes. An Invite is scoped to one Game, so accepting it does not accept other pending Invites for later Games in the same Event.

When the intended authenticated User adds themselves, the action is also acceptance: the system matches the stable User identity, reuses the existing EventPlayer, and promotes the current Game's pending participation instead of creating a duplicate. A conflicting second identity blocks the action rather than being silently merged.
_Avoid_: notify, ask to join, request access

## Account Invite Promotion
The self-service acceptance of a pending account-targeted **Invite** by its intended logged-in **User**. It moves that Game participation from invited to the active Player list, marks the Invite accepted, and records Attendance=yes. Matching uses the User identity, not the typed display name. It affects only the current Game; other pending Game Invites remain pending.
_Avoid_: name-match join, silent merge, duplicate Player

## EventInvite
An entry in the per-**Game** access-bypass list. Grants the linked **User** access to a password-protected **Game** without supplying the event password. Distinct from `Invite` — this is about *access* to a private game, not *participation* in any game.
_Avoid_: guest pass, share code

## Attendance
A participant's response to an upcoming **Game** — yes / no / pending — captured before kickoff so the organizer can plan teams and benches. Scoped to a specific Game (not the Event series).

The user-facing term is **Attendance**; the data model is the `Rsvp` table keyed on `gameId`. Each row is keyed on exactly one subject:
- **`userId`** — the signed-in User's own response.
- **`eventPlayerId`** — an admin/owner setting attendance on behalf of an anonymous EventPlayer.

### RSVP recipients
Only **GameParticipants** with a linked authenticated User receive the attendance prompt. Followers who aren't playing do not.

### Timing
- **T-48h (Players)**: RSVP request sent to authenticated GameParticipants
- **T-48h (non-playing Followers)**: Recruitment ping when game not full ("Game still needs N players — join now!")
- **T-24h**: summary sent to Owner + Admins if any responses are missing
- **Joining a Game = implicit "yes"**: no RSVP ping to someone who just added themselves

### What does NOT trigger notifications
- RSVP answers from players do NOT broadcast to followers or other players (that is spam)
- Player join/leave does NOT notify non-playing Followers (only Players + opted-in Followers)

Distinguished from the historical-stats API at `/api/events/[id]/attendance` (which computes per-player attendance rate from Game records).
_Avoid_: RSVP (table name only), response

### Leave / Re-join round-trip
An **EventPlayer** can leave a Game via the X button (admin) or the "Not coming" CTA (self). The leave is a **soft-archive**: `GameParticipant.archivedAt` is set, the row is hidden from the active list, and an `Rsvp` with `status="no"` is recorded for that Game.

Re-adding the same person (self or by an organizer) is a **silent un-archive**: the GameParticipant is placed at the **end of the list** (queue/join semantics), `archivedAt` is cleared, and the RSVP is reset to `status="yes"`.

## App Deep Link
A `convocados://` URL handled by the Android app's manifest intent-filter. Paths under the scheme (e.g. `convocados://events/<id>`, `convocados://auth?code=...`) launch the app and arrive as `Intent.data` on `MainActivity`. The intent can be inspected at cold start (`onCreate`) or on resume (`onNewIntent`). Two distinct consumers:
- **Navigation deep link** (`convocados://events/<id>`, `convocados://games`, `convocados://create`) — must be resolved to a Compose `Route` and navigated to. Preserved across login so a user who taps a link while logged out lands on the destination after authenticating.
- **OAuth callback** (`convocados://auth?code=...`) — handled by `RootViewModel.handleIntent`, exchanged for tokens via `ApiClient.exchangeCode`. Distinct from navigation: never fed to the navigation router.

The Android app extracts only the **extras** (`intent.getStringExtra("deep_link" | "navigate_to")`) but **not** `intent.data`, so scheme-URL deep links silently never reach the navigation layer. See ADR-0012.
_Avoid_: deeplink (one word), intent URL, app link

## Auth Callback URL
The URL the user lands on after a successful sign-in. Three transport paths, all converging on the same shape — a **relative path** on the app's own origin (validated against the open-redirect pattern `//evil`):
1. **Email/password or magic-link** (`web`) — read from `?callbackURL=` on the signin page, used by `SignInPage.handlePasswordSubmit` and the already-authenticated `useEffect` redirect.
2. **Google OAuth** (`web`) — passed to `signIn.social({callbackURL})`, written into the `better-auth.state` cookie, and read back server-side on the `/api/auth/callback/google` handler to issue the final 302. The state is the single source of truth for the destination.
3. **Mobile OAuth** (`android`) — there is no per-flow callback URL: `AuthManager.startLogin` hardcodes `convocados://auth`. Navigation to a deep-linked screen is a separate concern (see App Deep Link).

Sanitization: the web `SignInPage` rejects `//` prefixed values to block open redirects. The default fallback (when no callbackURL is present) is `/dashboard` on web, `Route.Games.route` on Android.
_Avoid_: postLoginURL (component-internal only), returnUrl, redirect_to

## OAuth State
A better-auth-managed, short-lived, HttpOnly cookie (`better-auth.state`) that carries authentication-flow context across the OAuth round-trip. On `POST /api/auth/sign-in/social` the server stores the requested `callbackURL` in the state, then redirects the browser to the provider with a `state` query param. On the provider callback (`/api/auth/callback/<provider>?state=...&code=...`) the server reads the state cookie, extracts the callbackURL, and 302-redirects the browser there. The cookie is single-use (consumed on read) and expires in 5 minutes — long enough to survive a Google sign-in, short enough that a leaked state cannot be replayed. State is the **only** carrier of the post-auth destination for social sign-in; losing it means the user lands on the default landing page.
_Avoid_: nonce (overloaded with CSRF), request_token, oauth_token

## MCP Server
The stateless HTTP endpoint at `POST /api/mcp` that speaks MCP `2026-07-28` without sessions or handshake. Each request is self-describing and header-routed; optional `server/discover` replaces `initialize`.
_Avoid_: MCP endpoint (ambiguous with transport), SSE server

## MCP Tool
A request/response operation exposed via `tools/call` on the MCP Server, named `convocados_<verb>_<noun>` and operating on a single Convocados domain concept (Game, Player, Balance). Tools are the only mutation path for AI clients.
_Avoid_: MCP function, action, command (overloaded)

## Stateless Transport
The MCP `2026-07-28` protocol core: no `initialize`/`Mcp-Session-Id`, mandatory `MCP-Protocol-Version` + `Mcp-Method`/`Mcp-Name` headers, deterministic `tools/list` with `ttlMs`/`cacheScope`, and self-contained JSON-RPC per request behind plain round-robin.
_Avoid_: sessionless API, REST wrapper

## Preview App
An ephemeral Fly.io deployment of a specific pull request (`convocados-pr-<N>`), reachable at `https://convocados-pr-<N>.fly.dev`. Created on request, destroyed when the PR closes (or earlier via explicit stop). Its database starts empty and is disposable — never carries production data. Distinct from the production app (`convocados`) and from the scheduler app; a Preview App is per-PR and short-lived.
_Avoid_: staging environment (implies shared long-lived env), review app (Vercel/Heroku jargon), test deploy

## Preview Allowlist
The set of GitHub usernames authorized to request Preview Apps: the repository owner plus any username listed in `.github/CODEOWNERS`. Both the pull-request author and the person issuing the command must be on the allowlist. Usernames only — teams and email entries in CODEOWNERS do not grant access. Adding a contributor handle there is the single act that grants preview access.
_Avoid_: codeowners permission (overloaded — the file also routes reviews), whitelist

## Preview Request
A `/preview` comment command on a pull request that triggers deploying that PR's current head to its Preview App. `/preview-stop` is the matching teardown command. Requests are opt-in per deploy: pushes to the PR never trigger deployments by themselves.
_Avoid_: preview trigger, redeploy comment



## Expressive Semantic Foundation
The cross-device design-system contract for Convocados UI meaning and interaction states. It defines semantic roles (for example success, warning, live, offline, payment, and error), motion policy, and component-state vocabulary without prescribing one rendered palette or layout. Phone and Wear map the same roles to platform-appropriate values; phone may preserve brand roles while adapting neutral surfaces with user-enabled dynamic color, and Wear remains OLED/round-device optimized.
_Avoid_: shared palette, identical UI, global theme (those imply rendered values or a single platform)

## Adaptive Scene
A width/posture-aware relationship between destinations, such as the phone Games list and Event Detail supporting pane. Compact phone and Wear use full-screen navigation; medium/expanded phone may show list and detail together. An Adaptive Scene owns selection, deep-link, back, and restoration behavior rather than merely changing padding.
_Avoid_: responsive screen (too vague), tablet-only layout

## Reduced Motion
The system accessibility instruction to simplify or remove expressive animations. It takes precedence over the app's default expressive motion policy on phone and Wear. Reduced Motion changes transitions and feedback timing, not domain state or interaction availability.
_Avoid_: disabled animation (too broad), slow mode

## Release Track
A distribution stage for an app in Google Play. Convocados uses `internal` (Internal testing), `alpha` (Closed testing), `beta` (Open testing), and `production`. The Wear app uses the same stages under the `wear:` form-factor prefix (`wear:internal`, `wear:alpha`, `wear:beta`, `wear:production`). A Release Track holds one release of a given version at a time.

The phrase "private beta" refers to the `internal` track in conversation, not to Closed testing.
_Avoid_: channel (that is a notification concept), environment (that is web infrastructure)

## Promotion
Moving an already-uploaded build — one version code — from one **Release Track** to another without rebuilding it. The promoted build carries its release notes. Promotion is how a single artifact reaches every stage, so stages never diverge into different builds.
_Avoid_: deploy (reserved for the web app and server), rebuild, re-upload

## Policy Remediation
Replacing a build that Google Play rejected for a policy violation with a compliant build on every **Release Track** that holds the violating one, at full rollout for production. Distinct from **Promotion** in intent: a promotion advances a build through stages; a remediation retires a non-compliant one everywhere.
_Avoid_: hotfix (a code fix, not the release operation), rollback (Play cannot downgrade a version code)

## Ongoing Activity
A Wear OS concept: a long-running task surfaced with an ongoing notification paired with an `OngoingActivity`, so the watch face shows a tappable indicator and the recent-apps chip references it. In Convocados a live score session — a **Game** being scored, or a **Quick Game** — is an Ongoing Activity. If the app ever gains a tile, the tile must reference the Ongoing Activity.
_Avoid_: foreground service (a different mechanism), Live Update (a distinct Wear surface)

## Identity & credentials

**User**:
The person record — one per human, holding name, **Primary email**, profile settings, and ownership of everything they created or joined.
_Avoid_: account (overloaded: OAuth client, Player account, billing), member

**Credential**:
One way of proving you are a given **User**: a password, a Google identity, or a magic-link trip to the Primary email. Multiple Credentials may attach to one User; each is independently revocable while at least one remains.
_Avoid_: login method, auth provider (too technical for product talk), account

**Primary email**:
The single address on a **User** used for invites, notifications, and account recovery. Changes only through the verified change-email flow — never overwritten by linking a Credential.
_Avoid_: username (not used for login), contact email

