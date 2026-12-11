import { apiRequest } from "./client";
import { MAX_PAGE_SIZE } from "../pagination";

export interface EventRatingRow {
  name: string;
  rating: number;
  gamesPlayed: number;
}

/**
 * Every rated player in the event, following the cursor to the end. The
 * manager's re-rank gate needs a player's game count, and one default page
 * (20 rows, ordered by rating) hides everyone below the top 20 — which read
 * as "0 games" and made the gate offer an action the server refuses.
 */
export async function fetchAllEventRatings(eventId: string): Promise<EventRatingRow[]> {
  const rows: EventRatingRow[] = [];
  let cursor: string | null = null;
  do {
    const page = (await apiRequest("GET /api/events/{id}/ratings", {
      params: { id: eventId },
      query: { limit: MAX_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
    })) as { data?: EventRatingRow[]; nextCursor?: string | null; hasMore?: boolean };
    rows.push(...(page.data ?? []));
    cursor = page.hasMore ? (page.nextCursor ?? null) : null;
  } while (cursor);
  return rows;
}
