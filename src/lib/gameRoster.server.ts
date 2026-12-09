import { prisma } from "./db.server";
import { namesFromTeamsSnapshot } from "./snapshotParticipants";
import { activeParticipantsWhere } from "./activeParticipants.server";
import { parseTeamsSnapshot } from "./gameSnapshot";

export interface LineupTeam {
  name: string;
  players: string[];
}

export interface RosterOccurrence {
  /** Game id when a Game row exists for the occurrence, else null. */
  gameId: string | null;
  /** The occurrence's roster, in order. */
  names: string[];
  /** Who actually played: the drawn sides, else the frozen snapshot, else the roster. */
  playedNames: string[];
  /** The drawn sides, when GameParticipant.team carries both (else the frozen sides). */
  teams: [LineupTeam, LineupTeam] | null;
  /** True when the names came from GameParticipant (durable), false = snapshot residue. */
  fromGame: boolean;
}

type Occurrence = {
  gameId?: string | null;
  historyId?: string | null;
  dateTime?: Date | null;
  teamsSnapshot?: string | null;
};

/** The frozen snapshot of the same occurrence, for a legacy row with no drawn side. */
async function snapshotForOccurrence(eventId: string, occurrence: Occurrence): Promise<string | null> {
  if (occurrence.historyId) {
    const byId = await prisma.gameHistory.findFirst({
      where: { id: occurrence.historyId, eventId },
      select: { teamsSnapshot: true },
    });
    if (byId) return byId.teamsSnapshot;
  }
  if (!occurrence.dateTime) return null;
  const byTime = await prisma.gameHistory.findFirst({
    where: { eventId, dateTime: occurrence.dateTime },
    orderBy: { createdAt: "desc" },
    select: { teamsSnapshot: true },
  });
  return byTime?.teamsSnapshot ?? null;
}
function teamsFromParticipants(
  teamOneName: string | null,
  teamTwoName: string | null,
  participants: Array<{ team: string | null; eventPlayer: { name: string } }>,
): [LineupTeam, LineupTeam] | null {
  const groups = new Map<string, string[]>();
  for (const participant of participants) {
    const team = participant.team?.trim();
    const name = participant.eventPlayer.name?.trim();
    if (team && name) groups.set(team, [...(groups.get(team) ?? []), name]);
  }
  const keys = [...groups.keys()];
  if (keys.length !== 2) return null;
  const oneKey = teamOneName && groups.has(teamOneName)
    ? teamOneName
    : teamTwoName && groups.has(teamTwoName)
      ? keys.find((key) => key !== teamTwoName)!
      : keys[0];
  const twoKey = keys.find((key) => key !== oneKey)!;
  return [
    { name: oneKey, players: groups.get(oneKey)! },
    { name: twoKey, players: groups.get(twoKey)! },
  ];
}

function parsedTeams(frozen: string | null | undefined): [LineupTeam, LineupTeam] | null {
  const parsed = parseTeamsSnapshot(frozen ?? null);
  if (!parsed) return null;
  return [
    { name: parsed[0].name, players: [...parsed[0].players] },
    { name: parsed[1].name, players: [...parsed[1].players] },
  ];
}

function lineupNames(teams: [LineupTeam, LineupTeam] | null, fallback: string[]): string[] {
  return [...new Set(teams ? teams.flatMap((team) => team.players) : fallback)];
}

/**
 * Who played one occurrence (ADR 0016 / mrcokrf9), and on which sides.
 *
 * The durable `GameParticipant.team` assignment is the lineup; the frozen
 * `GameHistory.teamsSnapshot` is only the legacy fallback for an occurrence
 * whose sides were never written through to the Game.
 */
export async function occurrenceRoster(eventId: string, occurrence: Occurrence): Promise<RosterOccurrence> {
  const game = occurrence.gameId
    ? await prisma.game.findFirst({
        where: { id: occurrence.gameId, eventId },
        select: { id: true, teamOneName: true, teamTwoName: true },
      })
    : occurrence.dateTime
      ? await prisma.game.findFirst({
          where: { eventId, dateTime: occurrence.dateTime },
          orderBy: { createdAt: "desc" },
          select: { id: true, teamOneName: true, teamTwoName: true },
        })
      : null;

  const frozen = occurrence.teamsSnapshot !== undefined
    ? occurrence.teamsSnapshot
    : await snapshotForOccurrence(eventId, occurrence);

  if (game) {
    const participants = await prisma.gameParticipant.findMany({
      where: activeParticipantsWhere(game.id),
      orderBy: [{ slot: "asc" }, { order: "asc" }],
      select: { team: true, eventPlayer: { select: { name: true } } },
    });
    if (participants.length > 0) {
      const rosterNames = participants.map((p) => p.eventPlayer.name);
      const drawn = teamsFromParticipants(game.teamOneName, game.teamTwoName, participants);
      const frozenTeams = parsedTeams(frozen);
      const frozenNames = namesFromTeamsSnapshot(frozen);
      const playedNames = drawn
        ? lineupNames(drawn, [])
        : frozenTeams
          ? lineupNames(frozenTeams, [])
          : frozenNames.length
            ? [...new Set(frozenNames)]
            : rosterNames;
      return {
        gameId: game.id,
        teams: drawn ?? frozenTeams,
        names: drawn ? lineupNames(drawn, rosterNames) : rosterNames,
        playedNames,
        fromGame: true,
      };
    }
    // Game exists but nobody recorded — fall through to snapshot residue.
  }
  const teams = parsedTeams(frozen);
  const names = lineupNames(teams, namesFromTeamsSnapshot(frozen));
  return { gameId: game?.id ?? null, teams, names, playedNames: names, fromGame: false };
}

/** Batch variant: names per occurrence, keyed by the caller's own key. */
export async function occurrenceRosterNamesMap<K extends string>(
  eventId: string,
  occurrences: Array<{
    key: K;
    gameId?: string | null;
    historyId?: string | null;
    dateTime?: Date | null;
    teamsSnapshot?: string | null;
  }>,
): Promise<Map<K, string[]>> {
  const out = new Map<K, string[]>();
  for (const o of occurrences) {
    const roster = await occurrenceRoster(eventId, o);
    out.set(o.key, roster.names);
  }
  return out;
}

/**
 * Attach durable who-played names (GameParticipant) to history-shaped rows,
 * snapshot residue as fallback (mrcokrf9).
 */
export async function withRosterNames<T extends { id: string; dateTime: Date; teamsSnapshot: string | null }>(
  eventId: string,
  history: T[],
): Promise<Array<T & { playerNames: string[] }>> {
  const namesById = await occurrenceRosterNamesMap(
    eventId,
    history.map((h) => ({ key: h.id, dateTime: h.dateTime, teamsSnapshot: h.teamsSnapshot })),
  );
  return history.map((h) => ({ ...h, playerNames: namesById.get(h.id) ?? [] }));
}
