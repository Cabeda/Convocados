import { prisma } from "../db.server";
import type { AuthContext } from "../authenticate.server";
import { fetchMyGames } from "../myGames.server";
import { getRosterCapacity } from "../roster.server";
import { getEventBalanceSummary } from "../balance.server";
import { canReadEventFinances } from "../eventReadAccess.server";
import { checkEventAdmin } from "../auth.helpers.server";
import { checkAccess } from "../eventAccess";
import { servedTeamsSnapshots } from "../gameRoster.server";
import { settledGameIdsByOccurrence } from "../participants.server";
import { McpError } from "./errors";
import { WRITE_TOOLS } from "./writeTools";

export interface ToolDef {
  name: string;
  /**
   * Human label, required by the Claude directory: every listed tool must carry
   * a `title` plus the applicable `readOnlyHint`/`destructiveHint`, and the
   * submission portal flags tools that lack them.
   */
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Result contract. When set, `tools/list` advertises it as `outputSchema` and
   * `tools/call` returns the same object as `structuredContent` alongside the
   * text JSON. ChatGPT reads this for tools marked `openai/profile`.
   */
  outputSchema?: Record<string, unknown>;
  /** Tool-level `_meta` advertised by `tools/list` (e.g. OpenAI's profile marker). */
  meta?: Record<string, unknown>;
  scope: string;
  /** Read tools never touch state; set when the registry is assembled. */
  readOnly?: boolean;
  /** Write tools only: true when the call overwrites or removes existing data. */
  destructive?: boolean;
  /** True when the tool touches an independently controlled external system (public listing, scheduler, etc.). */
  openWorld?: boolean;
  /**
   * When true (default), `tools/call` requires a valid OAuth token. Set false
   * for tools that anonymous callers may use (read-only public data).
   */
  requiresAuth?: boolean;
  handler: (args: Record<string, unknown>, ctx: AuthContext) => Promise<unknown>;
}

async function listMyGames(_args: Record<string, unknown>, ctx: AuthContext) {
  const result = await fetchMyGames(ctx.userId, 50);
  // Return only active games for MCP simplicity; strip archived variants
  return {
    owned: result.owned,
    admin: result.admin,
    followed: result.followed,
    ownedHasMore: result.ownedHasMore,
    followedHasMore: result.followedHasMore,
  };
}

async function getGame(args: Record<string, unknown>, ctx: AuthContext) {
  const eventId = args.eventId as string;
  if (!eventId) throw new McpError("eventId required", -32602, 400);
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) throw new McpError("Game not found", -32001, 404);

  // Password-locked events reveal only their title unless the caller is the
  // owner, an invitee/admin, or holds a valid ev_access cookie (MCP has no
  // cookie, so only owner/invitee/admin qualify).
  if (event.accessPassword) {
    const isInvited = ctx.userId
      ? (await prisma.eventInvite.count({ where: { eventId: event.id, userId: ctx.userId } })) > 0
        || (await checkEventAdmin(event.id, ctx.userId))
      : false;
    const granted = checkAccess({
      eventOwnerId: event.ownerId,
      accessPassword: event.accessPassword,
      requestUserId: ctx.userId ?? null,
      cookieHeader: null,
      eventId: event.id,
      isInvited,
    }).granted;
    if (!granted) {
      return { id: event.id, title: event.title, locked: true, hasPassword: true };
    }
  }

  const capacity = await getRosterCapacity(event.id, event.maxPlayers, event.currentGameId);

  return {
    id: event.id,
    title: event.title,
    location: event.location,
    dateTime: event.dateTime.toISOString(),
    sport: event.sport,
    maxPlayers: event.maxPlayers,
    playerCount: capacity.totalCount,
    spotsLeft: capacity.spotsLeft,
    ownerId: event.ownerId,
    isPublic: event.isPublic,
  };
}

/** Anonymous read: discover public (discoverable) events. */
async function listPublicEvents(args: Record<string, unknown>) {
  const raw = Number(args.limit);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 50) : 20;
  const events = await prisma.event.findMany({
    where: { isPublic: true, archivedAt: null },
    orderBy: { dateTime: "asc" },
    take: limit,
    select: {
      id: true, title: true, location: true, dateTime: true,
      sport: true, maxPlayers: true,
    },
  });
  return {
    events: events.map((e) => ({ ...e, dateTime: e.dateTime.toISOString(), url: `/events/${e.id}` })),
  };
}

type PlayerLike = { id: string; name: string; userId: string | null; rating?: number };
async function assertEventReadable(eventId: string, ctx: AuthContext) {
  if (!eventId) throw new McpError("eventId required", -32602, 400);
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, isPublic: true, accessPassword: true },
  });
  if (!event) throw new McpError("Game not found", -32001, 404);
  if (event.accessPassword) {
    const isInvited = ctx.userId
      ? (await prisma.eventInvite.count({ where: { eventId: event.id, userId: ctx.userId } })) > 0
        || (await checkEventAdmin(event.id, ctx.userId))
      : false;
    const granted = checkAccess({
      eventOwnerId: event.ownerId,
      accessPassword: event.accessPassword,
      requestUserId: ctx.userId ?? null,
      cookieHeader: null,
      eventId: event.id,
      isInvited,
    }).granted;
    if (!granted) throw new McpError("Access denied", -32003, 403);
  }
  return event;
}

/** Raw ELO is an owner/admin tool, never exposed to non-admins (see get_ratings). */
async function canReadEventRatings(eventId: string, ownerId: string | null, userId: string | null | undefined) {
  if (!userId) return false;
  if (userId === ownerId) return true;
  return checkEventAdmin(eventId, userId);
}

async function listPlayers(args: Record<string, unknown>, ctx: AuthContext) {
  const eventId = args.eventId as string;
  const event = await assertEventReadable(eventId, ctx);
  const showRatings = await canReadEventRatings(eventId, event.ownerId, ctx.userId);
  const eventPlayers = await prisma.eventPlayer.findMany({ where: { eventId }, select: { id: true, name: true, userId: true, rating: true } });
  // fallback to legacy Player for older events
  const legacy = await prisma.player.findMany({ where: { eventId }, select: { id: true, name: true, userId: true } });
  const map = new Map<string, PlayerLike>();
  for (const p of eventPlayers) map.set(p.name, p);
  for (const p of legacy) if (!map.has(p.name)) map.set(p.name, { ...p, rating: undefined });
  const players = Array.from(map.values()).map((p) =>
    showRatings ? p : { id: p.id, name: p.name, userId: p.userId },
  );
  return { players };
}

async function getBalance(args: Record<string, unknown>, ctx: AuthContext) {
  const eventId = args.eventId as string;
  if (!eventId) throw new McpError("eventId required", -32602, 400);
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, isPublic: true, accessPassword: true },
  });
  if (!event) throw new McpError("Game not found", -32001, 404);
  const allowed = await canReadEventFinances(new Request("http://localhost"), event, ctx.userId ?? null);
  if (!allowed) throw new McpError("Access denied", -32003, 403);
  const summary = await getEventBalanceSummary(eventId);
  return {
    eventId,
    paidCount: summary.paidCount,
    totalCount: summary.totalCount,
    balances: summary.balances,
    aggregate: `${summary.paidCount}/${summary.totalCount} paid`,
  };
}

async function getHistory(args: Record<string, unknown>, ctx: AuthContext) {
  const eventId = args.eventId as string;
  const readableEvent = await assertEventReadable(eventId, ctx);
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, ownerId: true, showCompetitiveData: true, dateTime: true, currentGameId: true },
  });
  if (!event) throw new McpError("Game not found", -32001, 404);
  // The paid ledger needs the same grant as REST /history, /payments and /cost.
  // MCP has no cookie: resolve the token's user id explicitly as getBalance does.
  const canReadFinances = await canReadEventFinances(
    new Request("http://localhost"),
    readableEvent,
    ctx.userId ?? null,
  );
  const isOwner = !!ctx.userId && ctx.userId === event.ownerId;
  const isAdmin = ctx.userId ? await checkEventAdmin(eventId, ctx.userId) : false;
  const hideCompetitive = !event.showCompetitiveData && !isOwner && !isAdmin;

  const rows = await prisma.gameHistory.findMany({ where: { eventId }, orderBy: { dateTime: "desc" }, take: 20 });
  // Who played each occurrence, served from the durable Game roster through
  // the chooser-resolved Game (frozen snapshot only pre-Game) — the same
  // served lineup the history list shows, with the response shape unchanged.
  const servedTeamsByHistory = new Map<string, string | null>();
  if (rows.length > 0) {
    try {
      const gameIdByHistoryId = await settledGameIdsByOccurrence(
        rows.map((r) => ({
          key: r.id,
          event,
          latestHistory: { id: r.id, teamsSnapshot: r.teamsSnapshot, dateTime: r.dateTime, createdAt: r.createdAt },
        })),
      );
      const served = await servedTeamsSnapshots(
        eventId,
        rows.map((r) => ({
          key: r.id,
          gameId: gameIdByHistoryId.get(r.id) ?? null,
          dateTime: r.dateTime,
          teamsSnapshot: r.teamsSnapshot,
        })),
      );
      for (const [historyId, servedSnapshot] of served) servedTeamsByHistory.set(historyId, servedSnapshot);
    } catch {
      // The lineup is an enhancement over the already-loaded score rows:
      // blank it (served null, never the frozen teams) rather than losing
      // the whole history to a lineup-read failure — the same degradation
      // /api/me/stats applies per event.
      for (const r of rows) servedTeamsByHistory.set(r.id, null);
    }
  }
  return {
    history: rows.map((r) => ({
      ...r,
      // A row absent from the served map is a failure blank, never the
      // frozen snapshot — the same rule /api/me/stats serves.
      teamsSnapshot: servedTeamsByHistory.has(r.id) ? servedTeamsByHistory.get(r.id) ?? null : null,
      paymentsSnapshot: canReadFinances ? r.paymentsSnapshot : null,
      scoreOne: hideCompetitive ? null : r.scoreOne,
      scoreTwo: hideCompetitive ? null : r.scoreTwo,
      scoreSets: hideCompetitive ? null : r.scoreSets,
      dateTime: r.dateTime.toISOString(),
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

async function getRatings(args: Record<string, unknown>, ctx: AuthContext) {
  const eventId = args.eventId as string;
  const event = await assertEventReadable(eventId, ctx);
  if (!(await canReadEventRatings(eventId, event.ownerId, ctx.userId))) {
    throw new McpError("Ratings are hidden for this event.", -32003, 403);
  }
  const ratings = await prisma.playerRating.findMany({ where: { eventId } });
  const fallback = ratings.length ? ratings : await prisma.eventPlayer.findMany({ where: { eventId }, select: { name: true, rating: true, gamesPlayed: true, wins: true, losses: true } });
  return { ratings: fallback };
}

/**
 * Shape ChatGPT expects from a tool marked `openai/profile`: the stable user id
 * plus the fields it uses to label and recognise the same account after a
 * reconnect. Everything the handler returns is declared here, so the structured
 * response can never drift from its contract.
 */
const PROFILE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", description: "Stable opaque user ID" },
    name: { type: "string", description: "Account display name" },
    email: { type: "string", description: "Account email address" },
    nickname: { type: "string", description: "Short label for the account" },
    role: { type: "string", description: "Account role" },
    emailVerified: { type: "boolean", description: "Whether the email is verified" },
    authMethod: { type: "string", description: "How the request authenticated" },
    grantedScopes: { type: "array", items: { type: "string" }, description: "Scopes granted to the token" },
  },
  required: ["id", "name", "email", "nickname"],
  additionalProperties: false,
};

/**
 * Which account this token acts as. Not decoration: an MCP tool call mutates
 * real data, so the first thing to check when one behaves unexpectedly is
 * whether it ran as the account you expected. Deliberately returns no token,
 * secret or session material.
 */
async function whoami(_args: Record<string, unknown>, ctx: AuthContext) {
  const user = await prisma.user.findUnique({
    where: { id: ctx.userId },
    select: { id: true, name: true, email: true, role: true, emailVerified: true },
  });
  if (!user) throw new McpError("User not found", -32001, 404);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    nickname: user.name,
    role: user.role,
    emailVerified: user.emailVerified,
    authMethod: ctx.authMethod,
    grantedScopes: ctx.scopes,
  };
}

const READ_TOOLS: ToolDef[] = [
  {
    name: "convocados_get_balance",
    title: "Get game balance",
    description: "Get outstanding balance and payment summary for a Game (Event). Requires eventId.",
    inputSchema: { type: "object", properties: { eventId: { type: "string", description: "Event ID" } }, required: ["eventId"] },
    scope: "read:events",
    handler: getBalance,
  },
  {
    name: "convocados_get_game",
    title: "Get game details",
    description: "Get Game (Event) details by ID: title, location, dateTime, sport, players, spots left. Anonymous; a password-locked event returns { locked: true }.",
    inputSchema: { type: "object", properties: { eventId: { type: "string", description: "Event ID" } }, required: ["eventId"] },
    scope: "read:events",
    requiresAuth: false,
    handler: getGame,
  },
  {
    name: "convocados_list_public_events",
    title: "List public games",
    description: "List public (discoverable) Games looking for players. Anonymous; no arguments required.",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "Max results (1-50, default 20)" } }, additionalProperties: false },
    scope: "read:events",
    requiresAuth: false,
    handler: listPublicEvents,
  },
  {
    name: "convocados_get_history",
    title: "Get game history",
    description: "Get game history for an Event (past Games). Requires eventId.",
    inputSchema: { type: "object", properties: { eventId: { type: "string", description: "Event ID" } }, required: ["eventId"] },
    scope: "read:history",
    handler: getHistory,
  },
  {
    name: "convocados_get_ratings",
    title: "Get player ratings",
    description: "Get ELO ratings for an Event. Requires eventId.",
    inputSchema: { type: "object", properties: { eventId: { type: "string", description: "Event ID" } }, required: ["eventId"] },
    scope: "read:ratings",
    handler: getRatings,
  },
  {
    name: "convocados_list_my_games",
    title: "List my games",
    description: "List authenticated user's Games (owned, admin, followed). No arguments.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "read:events",
    handler: listMyGames,
  },
  {
    name: "convocados_list_players",
    title: "List game players",
    description: "List players for a Game (Event). Requires eventId.",
    inputSchema: { type: "object", properties: { eventId: { type: "string", description: "Event ID" } }, required: ["eventId"] },
    scope: "read:events",
    handler: listPlayers,
  },
  {
    name: "convocados_whoami",
    title: "Check signed-in account",
    description:
      "Return the account this MCP token acts as, plus the scopes it was granted. Self-service read-only; call it first when a write tool behaves unexpectedly, to confirm which user it ran as.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: PROFILE_OUTPUT_SCHEMA,
    meta: { "openai/profile": true },
    scope: "read:profile",
    handler: whoami,
  },
];

export const TOOLS: ToolDef[] = [
  ...READ_TOOLS.map((t) => ({ ...t, readOnly: true as const })),
  ...WRITE_TOOLS.map((t) => ({ ...t, readOnly: false as const })),
].sort((a, b) => a.name.localeCompare(b.name));
