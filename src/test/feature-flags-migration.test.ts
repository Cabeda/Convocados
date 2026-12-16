import { describe, expect, it } from "vitest";
import { GET } from "~/pages/api/feature-flags";

describe("feature flag migration seed", () => {
  it("ships player-first Home enabled on a freshly migrated database", async () => {
    const response = await GET({ request: new Request("http://localhost/api/feature-flags") } as never);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ flags: { playerHome: true, multiGroupJourney: false } });
  });
});
