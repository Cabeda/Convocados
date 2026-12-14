import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchAllEventRatings } from "~/lib/api/eventRatings";

// The re-rank gate needs a player's game count, and the ratings endpoint
// paginates (20 by default, ordered by rating). Reading one page reads the top
// 20 as "everyone", and every player below it as "0 games" — which made the
// history card offer a reset the server refuses. This follows the cursor.

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchAllEventRatings", () => {
  it("follows nextCursor until hasMore is false", async () => {
    const calls: string[] = [];
    const pages = [
      { data: [{ name: "A", rating: 1200, gamesPlayed: 9 }], nextCursor: "c1", hasMore: true },
      { data: [{ name: "B", rating: 900, gamesPlayed: 1 }], nextCursor: null, hasMore: false },
    ];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      return jsonResponse(pages[calls.length - 1]);
    }));

    const rows = await fetchAllEventRatings("evt-1");

    expect(rows.map((r) => r.name)).toEqual(["A", "B"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/api/events/evt-1/ratings?");
    expect(calls[0]).toContain("limit=100");
    expect(calls[1]).toContain("cursor=c1");
  });

  it("returns the single page when there is no next cursor", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse({ data: [{ name: "A", rating: 1000, gamesPlayed: 0 }], nextCursor: null, hasMore: false })));

    const rows = await fetchAllEventRatings("evt-1");
    expect(rows).toEqual([{ name: "A", rating: 1000, gamesPlayed: 0 }]);
  });
});
