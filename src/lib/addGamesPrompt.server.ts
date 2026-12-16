import { prisma } from "./db.server";

/**
 * Growth prompt (#1166, #2381): should this viewer be nudged to add their
 * *other* games? True when they play in an Event they don't own (proof of
 * other groups), or own no active events at all. One answer for every surface
 * that shows the prompt: Home (web/Android) and the post-game recap.
 */
export async function shouldSuggestAddGames(userId: string): Promise<boolean> {
  const [playedElsewhere, ownedActive] = await Promise.all([
    prisma.event.count({
      where: {
        archivedAt: null,
        ownerId: { not: userId },
        eventPlayers: { some: { userId } },
      },
    }),
    prisma.event.count({ where: { archivedAt: null, ownerId: userId } }),
  ]);
  return playedElsewhere > 0 || ownedActive === 0;
}
