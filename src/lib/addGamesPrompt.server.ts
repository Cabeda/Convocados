/**
 * The one answer to "should we grow this viewer's game list?" — shared by the
 * Home feed (#1166) and the post-game recap (#2381) so the two surfaces can
 * never disagree about who is eligible for the prompt.
 */
import { prisma } from "./db.server";

export async function shouldSuggestAddGames(userId: string): Promise<boolean> {
  // The viewer plays in an Event they don't own (proof of another group), or
  // owns no active Event at all. Cheap counts; no roster expansion.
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
