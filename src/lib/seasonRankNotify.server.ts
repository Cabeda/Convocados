/**
 * Post-game Season Rank push (ADR 0031, ADR 0058).
 *
 * When a Game's score is first saved, every account-linked player drawn into
 * that Game's lineup gets a personalized push about their Rank Point
 * movement (+3 for a win, +1 for a draw), deep-linking to the per-event
 * explainer pre-filled with the exact inputs behind that Game. A loss pays 0 RP
 * and moves nothing, so it pushes nothing. Non-counting Games (friendly, no
 * score) and players without a viewer Rank produce nothing. Who played is
 * resolved from the durable `GameParticipant` rows through the settled-game
 * seam; the frozen snapshot the caller carries is only the pre-Game residue.
 *
 * The push also carries the plain fields `delta`, `rankAfter`, `place`,
 * `tierAfter` and `tierName`, so a client can render its own wording.
 */
import { prisma } from "./db.server";
import { occurrenceRoster } from "./gameRoster.server";
import { settledGameId } from "./participants.server";
import { createLogger } from "./logger.server";
import { createT, translations, type Locale } from "./i18n";
import { buildRankExplainerHref } from "./rankExplainer";
import { getViewerGameRank } from "./seasonRank.server";
import { sendPushToUser } from "./push.server";
import {
  DEFAULTS,
  wantsPushWithOverrides,
  type EventFollowOverrides,
} from "./notificationPrefs.server";
import { TIER_NAMES } from "./seasonRank";

const log = createLogger("season-rank-notify");

export interface RankNotifyGame {
  /** The GameHistory id, when the caller has it: keys the settled-game resolution. */
  id?: string | null;
  createdAt?: Date;
  dateTime: Date;
  status: string;
  isFriendly: boolean;
  scoreOne: number | null;
  scoreTwo: number | null;
  /**
   * The lineup the caller already served (Game-derived on the score-save
   * path), kept only as the fallback for an occurrence with no Game yet.
   * The audience itself is resolved from `GameParticipant` rows.
   */
  teamsSnapshot: string | null;
}

const SUPPORTED_LOCALES = new Set<string>(Object.keys(translations));

function toLocale(value: string | null | undefined): Locale {
  return value && SUPPORTED_LOCALES.has(value) ? (value as Locale) : "en";
}

/**
 * Who played this occurrence, resolved the way the post-game banner resolves
 * it: the settled Game's durable lineup first (a kickoff edit moves the Game
 * with the Event, so dateTime alone can pair the wrong Game), the passed
 * snapshot only when no Game exists for the occurrence.
 */
async function playedNamesForGame(
  event: { id: string; dateTime: Date; currentGameId?: string | null },
  game: RankNotifyGame,
): Promise<string[]> {
  const settledId = await settledGameId(event, {
    id: game.id ?? undefined,
    dateTime: game.dateTime,
    createdAt: game.createdAt,
  });
  const roster = await occurrenceRoster(event.id, {
    gameId: settledId,
    historyId: game.id ?? null,
    dateTime: game.dateTime,
    teamsSnapshot: game.teamsSnapshot,
  });
  return roster.playedNames;
}

/**
 * Fire-and-forget: never rejects, never blocks the caller's response. Errors
 * are swallowed and logged.
 */
export async function notifySeasonRankChanges(eventId: string, game: RankNotifyGame): Promise<void> {
  try {
    if (game.status !== "played" || game.isFriendly) return;
    if (game.scoreOne === null || game.scoreTwo === null) return;

    const eventRow = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, dateTime: true, currentGameId: true, notificationDefaults: true },
    });
    const names = eventRow
      ? await playedNamesForGame(eventRow, game)
      : (await occurrenceRoster(eventId, {
        dateTime: game.dateTime,
        teamsSnapshot: game.teamsSnapshot,
      })).playedNames;
    if (names.length === 0) return;

    const players = await prisma.eventPlayer.findMany({
      where: { eventId, name: { in: names }, userId: { not: null } },
      select: { name: true, userId: true },
    });
    const byUser = new Map<string, string>();
    for (const player of players) {
      if (player.userId && !byUser.has(player.userId)) byUser.set(player.userId, player.name);
    }
    if (byUser.size === 0) return;
    const userIds = [...byUser.keys()];

    const [prefsRows, follows, appTokens, subs] = await Promise.all([
      prisma.notificationPreferences.findMany({ where: { userId: { in: userIds } } }),
      prisma.eventFollow.findMany({
        where: { eventId, userId: { in: userIds } },
        select: {
          userId: true,
          mutePlayerActivity: true,
          muteReminders: true,
          mutePostGame: true,
          muteEventDetails: true,
        },
      }),
      prisma.appPushToken.findMany({ where: { userId: { in: userIds } }, select: { userId: true, locale: true } }),
      prisma.pushSubscription.findMany({ where: { userId: { in: userIds } }, select: { userId: true, locale: true } }),
    ]);

    const eventDefaults = eventRow?.notificationDefaults
      ? (JSON.parse(eventRow.notificationDefaults) as Partial<Record<keyof EventFollowOverrides, boolean | null>>)
      : null;

    const prefsMap = new Map(prefsRows.map((p) => [p.userId, { ...DEFAULTS, ...p }]));
    const overridesMap = new Map<string, EventFollowOverrides>(
      follows.map((f) => [
        f.userId,
        {
          mutePlayerActivity: f.mutePlayerActivity,
          muteReminders: f.muteReminders,
          mutePostGame: f.mutePostGame,
          muteEventDetails: f.muteEventDetails,
        },
      ]),
    );

    // Same locale source as the notification queue: the locale stored on each
    // push target. Fall back from web subscription to app token, then English.
    const localeMap = new Map<string, Locale>();
    for (const sub of subs) {
      if (sub.userId && !localeMap.has(sub.userId)) localeMap.set(sub.userId, toLocale(sub.locale));
    }
    for (const token of appTokens) if (!localeMap.has(token.userId)) localeMap.set(token.userId, toLocale(token.locale));

    await Promise.all(
      [...byUser].map(async ([userId, playerName]) => {
        try {
          const prefs = prefsMap.get(userId) ?? DEFAULTS;
          const overrides = overridesMap.get(userId) ?? null;
          // Post-game notifications are Tier 2 / players-only (ADR 0017). Every
          // recipient here played the Game, so isPlayer is always true.
          if (!wantsPushWithOverrides(prefs, "post_game", overrides, eventDefaults, true)) return;

          const rank = await getViewerGameRank(eventId, game, playerName);
          // A loss pays 0 RP: nothing moved, so there is nothing to announce.
          if (!rank || !rank.counted || rank.delta === 0) return;

          const t = createT(localeMap.get(userId) ?? "en");
          const tierName = TIER_NAMES[rank.tierAfter] ?? "";
          const body = t("notifySeasonRankBody", {
            delta: `+${rank.delta}`,
            rank: String(rank.after),
            tier: tierName,
          });
          // The viewer's own result: a win is 3 RP, a draw 1.
          const url = buildRankExplainerHref(eventId, {
            seasonId: rank.seasonId,
            rank: rank.after,
            delta: rank.delta,
            outcome: rank.delta === 3 ? 1 : 0.5,
            place: rank.place,
          });

          await sendPushToUser(userId, t("notifySeasonRankTitle"), body, url, {
            type: "season_rank",
            delta: String(rank.delta),
            rankAfter: String(rank.after),
            place: String(rank.place),
            tierAfter: String(rank.tierAfter),
            tierName,
          });
        } catch (err) {
          log.error({ eventId, userId, err }, "Failed to notify player of Season Rank change");
        }
      }),
    );
  } catch (err) {
    log.error({ eventId, err }, "Failed to notify Season Rank changes");
  }
}
