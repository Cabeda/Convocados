/**
 * Team formation — validate, add and remove players on the generated match
 * lineups, keeping teams balanced. Extracted from the players route so the
 * route, the leave flow and the MCP tools share one implementation instead of
 * importing from an API route.
 */
import { prisma } from "./db.server";
import { syncGamePayments } from "./settlement.server";
import type { Prisma } from "./db.server";
import { getRosterCapacity } from "./roster.server";
import { stableBalance } from "./teamBalance";
import { loadReplayGames, rosterNamesForEvent } from "./gameRoster.server";
import { canonicalNameForRoster } from "./snapshotParticipants";
import { Randomize } from "./random";
import type { Imatch } from "./random";
import { applyFormationLayout } from "./teams";
import { logEvent } from "./eventLog.server";

/** Minimal client shape the reconcile needs — a `prisma` instance or the transaction a caller already opened. */
type DbClient = Prisma.TransactionClient | typeof prisma;

/** Event fields every team flow needs: balance, naming and per-game scoping. */
const TEAM_EVENT_SELECT = {
  balanced: true, maxPlayers: true, teamOneName: true,
  teamTwoName: true, currentGameId: true, sport: true,
} as const;

/**
 * Re-derive every team's formation and slot layout from the members it
 * actually has.
 *
 * A membership change must never leave a stored row describing a team that no
 * longer exists: an appended or promoted player would sit outside the
 * formation (written with `slot: null`), and a legacy draw may carry no
 * formation id at all. The teams panel renders `TeamResult.formation`
 * verbatim, so resolving the label against the sport and re-placing every
 * member here is what keeps the label describing the split it labels.
 * Members beyond the formation's slots stay unplaced — the panel shows them
 * as "Not placed" instead of inventing a position.
 *
 * Every writer of team membership calls this — the roster flows and the
 * organiser's manual save alike — so none of them can derive slots from a
 * formation the team does not store.
 *
 * `db` is the client to read and write through: pass a caller's transaction so
 * the layout joins it instead of committing on its own, and pass nothing to
 * keep the standalone (own-transaction) behaviour the roster flows rely on.
 */
export async function reconcileFormations(eventId: string, sport: string | null, db: DbClient = prisma): Promise<void> {
  const teams = await db.teamResult.findMany({
    where: { eventId },
    include: { members: true },
  });
  if (teams.length === 0) return;

  const matches: Imatch[] = teams.map((team) => ({
    id: team.id,
    team: team.name,
    formation: team.formation,
    players: team.members.map((m) => ({ name: m.name, order: m.order, slot: m.slot })),
  }));
  const laidOut = applyFormationLayout(matches, sport);

  // Key the write-back by the row's id, not its label or its array position:
  // two teams may legitimately share a name (the rename route accepts identical
  // labels), and a name-keyed map would collapse them onto the last one and
  // stamp its formation onto both. `applyFormationLayout` preserves each match
  // object's id, so the layout stays paired with the row it came from.
  const laidOutByTeam = new Map(laidOut.map((match) => [match.id, match]));

  const writes = teams.flatMap((team) => {
    const match = laidOutByTeam.get(team.id);
    if (!match) return [];
    const ops = [];
    if (team.formation !== match.formation) {
      ops.push(db.teamResult.update({ where: { id: team.id }, data: { formation: match.formation } }));
    }
    // `applyFormationLayout` preserves the input arrays, so laid-out player j
    // is member j of THIS team: a name lookup would collapse two members
    // sharing a display name onto one row and leave the other unplaced.
    for (const [j, player] of match.players.entries()) {
      const member = team.members[j];
      if (member && member.slot !== (player.slot ?? null)) {
        ops.push(db.teamMember.update({ where: { id: member.id }, data: { slot: player.slot ?? null } }));
      }
    }
    return ops;
  });

  if (writes.length > 0) {
    if (db === prisma) {
      await prisma.$transaction(writes);
    } else {
      // A caller's transaction already makes these writes atomic, and Prisma
      // refuses to open a nested one on a transaction client.
      for (const write of writes) await write;
    }
  }
}

/**
 * Event's ELO ratings keyed by canonical roster name; unrated players score
 * 1000. A legacy case-variant row resolves to its roster player instead of
 * being an unrated twin, so rebalances never read 1000 for someone whose rating
 * was recorded under another spelling.
 */
export async function loadRatingMap(eventId: string): Promise<Map<string, number>> {
  const [ratings, roster] = await Promise.all([
    prisma.playerRating.findMany({ where: { eventId } }),
    rosterNamesForEvent(eventId),
  ]);
  const map = new Map<string, number>();
  for (const r of ratings) {
    const name = canonicalNameForRoster(r.name, roster);
    // When two spellings collapsed onto one player, the canonical row wins.
    if (!map.has(name) || r.name.trim() === name) map.set(name, r.rating);
  }
  return map;
}

/**
 * Replace both teams' memberships with `matches`. The delete and the creates
 * share one transaction: a half-applied draw would leave a team nameless or
 * short. Formations are re-derived after, so each stored label still
 * describes the split it labels.
 */
async function replaceTeamMembers(eventId: string, teams: { id: string; name: string }[], matches: Imatch[], sport: string | null): Promise<void> {
  const claimed = new Set<string>();
  await prisma.$transaction([
    prisma.teamMember.deleteMany({ where: { teamResultId: { in: teams.map((t) => t.id) } } }),
    ...matches.flatMap((match, i) => {
      // Anchor on the team RESULT id, not the label: the draw is keyed by the
      // Event's names, and a label that no longer matches any row (a rename
      // applied to the Event only) must not drop the whole side — the delete
      // above already runs in this transaction, so a miss would silently empty
      // both lineups. Name first (the invariant the rename keeps), then side
      // position: `matches[i]` is the Event's i-th team name (draws are keyed
      // [teamOneName, teamTwoName]), and `teams` are read team-one-first via
      // `orderBy: { id: "asc" }` — the convention GET /teams reads
      // teamResults[0] with. Every row may be claimed once: with duplicate
      // labels (the rename route accepts identical names) or a stale row label
      // equal to the OTHER side's Event name, a bare name lookup hands both
      // drawn sides to the same row and empties the other — the very wipe this
      // anchor exists to prevent.
      const target =
        teams.find((t) => t.name === match.team && !claimed.has(t.id)) ??
        (teams[i] && !claimed.has(teams[i].id)
          ? teams[i]
          : teams.find((t) => !claimed.has(t.id)));
      if (!target) return [];
      claimed.add(target.id);
      return match.players.map((p) => prisma.teamMember.create({ data: { name: p.name, order: p.order, teamResultId: target.id } }));
    }),
  ]);

  await reconcileFormations(eventId, sport);
}

/**
 * Side index (0 = `teamNames[0]`) per player in a draw. Rows are matched to
 * sides exactly as replaceTeamMembers writes them back — name first, then
 * position, each row once — so a re-balance never swaps the lineups between rows.
 */
function sidesOf(teams: { name: string; members: { name: string }[] }[], teamNames: [string, string]): Map<string, 0 | 1> {
  const sides = new Map<string, 0 | 1>();
  const claimed = new Set<number>();
  for (const side of [0, 1] as const) {
    const named = teams.findIndex((t, i) => t.name === teamNames[side] && !claimed.has(i));
    const row = named !== -1 ? named : !claimed.has(side) && teams[side] ? side : teams.findIndex((_, i) => !claimed.has(i));
    if (row === -1) continue;
    claimed.add(row);
    for (const m of teams[row].members) sides.set(m.name, side);
  }
  return sides;
}

/**
 * Re-balance `playerNames` after a join or leave, keeping everyone on the side
 * they already had unless a swap is needed to stay within the balance band.
 */
async function rebalanceTeams(eventId: string, teams: { id: string; name: string; members: { name: string }[] }[], playerNames: string[], teamNames: [string, string], sport: string | null): Promise<void> {
  const ratingMap = await loadRatingMap(eventId);
  const { teams: newMatches } = stableBalance(
    playerNames.map((name) => ({ name, rating: ratingMap.get(name) ?? 1000 })),
    sidesOf(teams, teamNames),
    teamNames,
  );
  await replaceTeamMembers(eventId, teams, newMatches, sport);
}

/**
 * Sides from the last played lineup, for the first draw of a new occurrence:
 * last week's teams are the starting point, not a blank sheet.
 */
async function lastLineupSides(eventId: string, teamNames: [string, string]): Promise<Map<string, 0 | 1>> {
  // Walk back to the latest played occurrence that resolves a lineup.
  const played = await prisma.gameHistory.findMany({
    where: { eventId, status: "played" },
    orderBy: { dateTime: "desc" },
    select: { id: true, dateTime: true },
  });
  const [game] = await loadReplayGames(
    eventId,
    played.map((row) => ({ ...row, status: "played", isFriendly: false, scoreOne: null, scoreTwo: null })),
  );
  const teams = game?.teams;
  return teams ? sidesOf(teams.map((t) => ({ name: t.name, members: t.players.map((name) => ({ name })) })), teamNames) : new Map();
}

/**
 * Validate that all team members are active players (order < maxPlayers).
 * Removes any invalid members from teams rather than clearing all teams.
 * Returns true if any members were removed.
 */
export async function validateTeams(eventId: string, maxPlayers: number, currentGameId?: string | null): Promise<boolean> {
  const teams = await prisma.teamResult.findMany({
    where: { eventId },
    include: { members: true },
  });
  if (teams.length === 0) return false;

  const activeNames = new Set((await getRosterCapacity(eventId, maxPlayers, currentGameId)).active.map((m) => m.name));

  const idsToRemove: string[] = [];
  for (const team of teams) {
    for (const member of team.members) {
      if (!activeNames.has(member.name)) {
        idsToRemove.push(member.id);
      }
    }
  }

  if (idsToRemove.length > 0) {
    await prisma.teamMember.deleteMany({ where: { id: { in: idsToRemove } } });
    // The eviction shrank a team: re-place the survivors on the stored formation.
    await reconcileFormations(eventId, (await prisma.event.findUnique({ where: { id: eventId }, select: { sport: true } }))?.sport ?? null);
    return true;
  }
  return false;
}

/**
 * Auto-randomize teams when the game becomes full (active players === maxPlayers)
 * and no teams have been drawn yet. The manual "Randomize" button remains
 * available at all times for re-randomization.
 *
 * Empty TeamResult shells left behind by the non-destructive recurrence reset
 * (advanceOccurrence clears members but keeps the rows) do NOT count as a
 * draw: they must neither block this trigger nor receive incremental
 * placements — otherwise a new occurrence shows teams from the first joiner
 * and never re-draws at full strength (prod: cmmkfrx8b0000o2ixrix1yp2m).
 */
export async function autoRandomizeIfFull(eventId: string, maxPlayers: number, currentGameId?: string | null): Promise<void> {
  // Only trigger when no POPULATED teams exist yet
  const existingTeams = await prisma.teamResult.count({
    where: { eventId, members: { some: {} } },
  });
  if (existingTeams > 0) return;

  // Count active players
  const activeNames = new Set((await getRosterCapacity(eventId, maxPlayers, currentGameId)).active.map((m) => m.name));
  if (activeNames.size < maxPlayers) return;

  // Game is full and no teams — auto-generate
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { balanced: true, teamOneName: true, teamTwoName: true, sport: true },
  });
  if (!event) return;

  const players = [...activeNames];
  let matches: Imatch[];

  if (event.balanced) {
    const ratingMap = await loadRatingMap(eventId);
    matches = stableBalance(
      players.map((name) => ({ name, rating: ratingMap.get(name) ?? 1000 })),
      await lastLineupSides(eventId, [event.teamOneName, event.teamTwoName]),
      [event.teamOneName, event.teamTwoName],
    ).teams;
  } else {
    matches = Randomize(players, [event.teamOneName, event.teamTwoName]);
  }

  await prisma.$transaction([
    // Replace any empty shells so the draw cannot land next to stale rows.
    prisma.teamResult.deleteMany({ where: { eventId } }),
    ...applyFormationLayout(matches, event.sport).map((match) =>
      prisma.teamResult.create({
        data: {
          name: match.team,
          formation: match.formation ?? null,
          eventId,
          members: { create: match.players.map((p) => ({ name: p.name, order: p.order, slot: p.slot ?? null })) },
        },
      })
    ),
  ]);

  logEvent(eventId, "teams_randomized", null, null, { balanced: event.balanced, playerCount: players.length, auto: true }).catch(() => {});
}

/**
 * If teams have been generated, add a player to the appropriate team.
 * When the event has balanced=true, triggers a full rebalance (minimum swaps).
 * Otherwise, adds to the team with fewer players.
 *
 * Only a player inside the active slice (order < maxPlayers) is ever drawn
 * onto a team: a bench joiner appended here would sit under a formation that
 * cannot hold them, which is exactly the label-contradicts-the-split state the
 * teams panel must never render.
 */
export async function addPlayerToTeams(eventId: string, playerName: string, currentGameId?: string | null) {
  const teams = await prisma.teamResult.findMany({
    where: { eventId },
    include: { members: true },
    orderBy: { id: "asc" },
  });
  // No teams yet, or only empty shells from the recurrence reset — placement
  // waits for the full-roster draw (autoRandomizeIfFull) or the manual button.
  if (teams.length === 0 || teams.every((t) => t.members.length === 0)) return;

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: TEAM_EVENT_SELECT });
  const gameId = currentGameId ?? event?.currentGameId;
  const activeNames = new Set((await getRosterCapacity(eventId, event?.maxPlayers ?? 0, gameId)).active.map((m) => m.name));
  if (!activeNames.has(playerName)) return; // bench player — never onto the pitch

  if (event?.balanced && teams.length === 2) {
    // Full rebalance: include all current members + new player
    await rebalanceTeams(eventId, teams, [...activeNames], [event.teamOneName, event.teamTwoName], event?.sport ?? null);
    return;
  }

  // Non-balanced: just add to smaller team
  const sorted = [...teams].sort((a, b) => a.members.length - b.members.length);
  const target = sorted[0];

  await prisma.teamMember.create({
    data: {
      name: playerName,
      order: target.members.length,
      teamResultId: target.id,
    },
  });

  // The draw no longer matches what it did when it was made: the label has to
  // describe the teams as they now stand.
  await reconcileFormations(eventId, event?.sport ?? null);
}

/**
 * Shared tail of every roster-add entry point (join, re-join, admin grant,
 * MCP add, undo, invite accept, priority confirm): place the player when they
 * hold an active slot, evict any member who fell off the active slice, and
 * draw teams the first time the game becomes full.
 *
 * Each step is self-guarding — addPlayerToTeams no-ops for bench players and
 * absent/empty teams, validateTeams no-ops without teams, autoRandomizeIfFull
 * only fires on a full roster with no populated draw — so callers can invoke
 * it unconditionally without duplicating the bench/full checks that used to
 * drift apart across the six call sites.
 */
export async function finishRosterAdd(
  eventId: string,
  rosterName: string,
  maxPlayers: number,
  currentGameId?: string | null,
): Promise<void> {
  await addPlayerToTeams(eventId, rosterName, currentGameId);
  await validateTeams(eventId, maxPlayers, currentGameId);
  await autoRandomizeIfFull(eventId, maxPlayers, currentGameId);

  // Settlement reads the lineup, so the payment roll must be re-synced AFTER
  // placement: syncing before it charges a returning player who is not yet in
  // the draw nothing. Idempotent through the share ledgerKey, and the
  // cancelled-game guard still applies.
  if (currentGameId) {
    await syncGamePayments(currentGameId, eventId);
  }
}

/**
 * If teams have been generated, remove a player from their team.
 * If a promoted bench player name is given, slot them into the same team.
 * When the event has balanced=true, triggers a full rebalance instead of a single swap.
 */
export async function removePlayerFromTeams(eventId: string, playerName: string, promotedName?: string, currentGameId?: string | null) {
  const teams = await prisma.teamResult.findMany({
    where: { eventId },
    include: { members: true },
    orderBy: { id: "asc" },
  });
  // No teams yet, or only empty shells from the recurrence reset — nothing was
  // drawn, so nothing to remove and nothing to rebalance. Without this guard
  // the balanced branch below calls rebalanceTeams, which DRAWS the remaining
  // players: a self-leave before the roster was full materialised teams out of
  // an undrawn game (prod: cmmkfrx8b0000o2ixrix1yp2m, leaving at 7/10).
  if (teams.length === 0 || teams.every((t) => t.members.length === 0)) return;

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: TEAM_EVENT_SELECT });
  const gameId = currentGameId ?? event?.currentGameId;

  // Bench promotion at full strength: the roster composition changed, so
  // re-run the event's draw instead of letting the promoted player inherit
  // the leaver's slot — ELO rebalance when balanced, fresh random otherwise.
  if (promotedName && teams.length === 2 && event) {
    const activeNames = [...new Set((await getRosterCapacity(eventId, event.maxPlayers, gameId)).active.map((m) => m.name))].filter((n) => n !== playerName);
    if (!activeNames.includes(promotedName)) {
      activeNames.push(promotedName);
    }
    if (activeNames.length >= 2) {
      if (event.balanced) {
        await rebalanceTeams(eventId, teams, activeNames, [event.teamOneName, event.teamTwoName], event.sport);
      } else {
        await replaceTeamMembers(eventId, teams, Randomize(activeNames, [event.teamOneName, event.teamTwoName]), event.sport);
      }
      return;
    }
  }

  // Balanced mode without a promotion: rebalance the remaining players
  if (event?.balanced && teams.length === 2) {
    const activeNames = [...new Set((await getRosterCapacity(eventId, event.maxPlayers, gameId)).active.map((m) => m.name))].filter(n => n !== playerName);

    if (activeNames.length >= 2) {
      await rebalanceTeams(eventId, teams, activeNames, [event.teamOneName, event.teamTwoName], event?.sport ?? null);
      return;
    }
  }

  // Non-balanced, no promotion: remove the leaver, keep everyone else in place
  for (const team of teams) {
    const member = team.members.find((m) => m.name === playerName);
    if (!member) continue;

    await prisma.teamMember.delete({ where: { id: member.id } });

    const remaining = team.members
      .filter((m) => m.id !== member.id)
      .sort((a, b) => a.order - b.order);
    for (let i = 0; i < remaining.length; i++) {
      if (remaining[i].order !== i) {
        await prisma.teamMember.update({ where: { id: remaining[i].id }, data: { order: i } });
      }
    }

    if (promotedName) {
      // Degenerate fallback: promotion with <2 active names or a single team —
      // the normal 2-team promotion re-draws above.
      await prisma.teamMember.create({
        data: {
          name: promotedName,
          order: remaining.length,
          teamResultId: team.id,
        },
      });
    }

    break;
  }

  // A leaving player frees a slot and a promoted one takes it: re-derive both
  // teams' layouts so the stored formation still describes the split.
  await reconcileFormations(eventId, event?.sport ?? null);
}
