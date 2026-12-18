/**
 * The single wire seam for history teams/payments (part 2 of #2174).
 *
 * History reads and writes speak parsed `teams` / `payments`, not the frozen
 * GameHistory blobs. The legacy field names are accepted on input and echoed on
 * output so older clients keep working, but no caller has to know the blob
 * format: this module is the only place that parses or serialises it.
 */
import type { GameHistory } from "./__generated__/prisma/client";
import { prisma } from "./db.server";
import { servedTeamsSnapshot, servedTeamsSnapshots } from "./gameRoster.server";
import { settlementPaymentsSnapshot, type CurrentGameSettlement } from "./settlement.server";

export interface HistoryTeam {
  team: string;
  formation?: string | null;
  players: { name: string; order?: number; slot?: number | null }[];
}

export interface HistoryPayment {
  playerName: string;
  amount: number;
  status: string;
  method?: string | null;
}

/** Parse the served lineup string once, at the boundary. */
export function parseTeamsWire(raw: string | null | undefined): HistoryTeam[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HistoryTeam[]) : null;
  } catch {
    return null;
  }
}

/** Parse the served payment roll once, at the boundary. */
export function parsePaymentsWire(raw: string | null | undefined): HistoryPayment[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HistoryPayment[]) : null;
  } catch {
    return null;
  }
}

/**
 * The full history wire projection. `teams`/`payments` are the forward
 * contract; the string aliases are kept only for older clients, so a reader
 * never has to parse a blob itself.
 */
export function historyWire(teamsRaw: string | null, paymentsRaw: string | null) {
  return {
    teams: parseTeamsWire(teamsRaw),
    payments: parsePaymentsWire(paymentsRaw),
    teamsSnapshot: teamsRaw,
    paymentsSnapshot: paymentsRaw,
  };
}

/** The same wire shape built from already-parsed values (POST/list replies). */
export function wireFromParsed(
  teams: Array<{
    team?: string;
    formation?: string | null;
    players?: Array<{ name?: string; order?: number; slot?: number | null }>;
  }> | null,
  payments: Array<{
    playerName?: string;
    amount?: number;
    status?: string;
    method?: string | null;
  }> | null,
) {
  return {
    teams,
    payments,
    teamsSnapshot: teams ? JSON.stringify(teams) : null,
    paymentsSnapshot: payments ? JSON.stringify(payments) : null,
  };
}

/**
 * Neutral-name wrapper around the served-lineup read: history routes pass an
 * already-resolved `gameId` (or an explicit `null` for a pre-Game row), never
 * a frozen blob, and never name the legacy column themselves.
 */
export async function servedTeamsRaw(
  eventId: string,
  occurrence: { gameId?: string | null; dateTime?: Date | null; frozen?: string | null },
): Promise<string | null> {
  return servedTeamsSnapshot(eventId, {
    gameId: occurrence.gameId,
    dateTime: occurrence.dateTime,
    teamsSnapshot: occurrence.frozen,
  });
}

/** Batched form of `servedTeamsRaw`, keyed by the caller's own occurrence key. */
export async function servedTeamsRawMap<K extends string>(
  eventId: string,
  occurrences: Array<{ key: K; gameId?: string | null; dateTime?: Date | null; frozen?: string | null }>,
): Promise<Map<K, string | null>> {
  return servedTeamsSnapshots(
    eventId,
    occurrences.map((o) => ({
      key: o.key,
      gameId: o.gameId,
      dateTime: o.dateTime,
      teamsSnapshot: o.frozen,
    })),
  );
}

/** The payment projection in one place, with the legacy fallback the route chose. */
export function servedPaymentsRaw(
  settlement: CurrentGameSettlement | null,
  fallback: string | null = null,
): string | null {
  return settlementPaymentsSnapshot(settlement) ?? fallback;
}

/** The event's current draw, as the parsed wire teams for a first save. */
export async function currentDrawTeams(eventId: string): Promise<HistoryTeam[] | null> {
  const teamResults = await prisma.teamResult.findMany({
    where: { eventId },
    include: { members: { orderBy: { order: "asc" } } },
  });
  return teamResults.length
    ? teamResults.map((tr) => ({
        team: tr.name,
        formation: tr.formation,
        players: tr.members.map((m) => ({ name: m.name, order: m.order, slot: m.slot })),
      }))
    : null;
}

/** New wire fields win; the legacy aliases stay accepted during the rename. */
function legacyValue(body: unknown, current: string, old: string): unknown {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  return record[current] !== undefined ? record[current] : record[old];
}

export function historyBodyTeams(body: unknown): unknown {
  return legacyValue(body, "teams", "teamsSnapshot");
}

export function historyBodyPayments(body: unknown): unknown {
  return legacyValue(body, "payments", "paymentsSnapshot");
}

type HistoryCreateData = Omit<GameHistory, "id" | "createdAt">;

/** A freshly materialised history row carries no frozen blobs. */
export function freshHistoryData(
  row: Omit<HistoryCreateData, "teamsSnapshot" | "paymentsSnapshot">,
): HistoryCreateData {
  return { ...row, teamsSnapshot: null, paymentsSnapshot: null };
}
