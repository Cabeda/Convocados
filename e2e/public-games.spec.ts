import { test, expect, type Page } from "@playwright/test";

test.describe("Public Games page", () => {
  test("should load the public games page", async ({ page }) => {
    await page.goto("/public");
    await expect(page).toHaveTitle(/Public Games/);
  });

  test("GET /api/events/public returns paginated list", async ({ request }) => {
    const res = await request.get("/api/events/public");
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body).toHaveProperty("data");
    expect(body).toHaveProperty("hasMore");
    expect(Array.isArray(body.data)).toBe(true);
  });
});

// Layout claims jsdom cannot prove: where things are at phone/tablet widths
// (#2242). The feed is stubbed so the long title is deterministic and does
// not depend on whatever the shared e2e database contains.
const LONG_TITLE = "Thursday night five-a-side football with the old school crew at the market pitch";

async function stubPublicGames(page: Page) {
  const event = (overrides: Record<string, unknown>) => ({
    id: "layout-event",
    title: LONG_TITLE,
    location: "Market Pitch",
    city: "Porto",
    latitude: null,
    longitude: null,
    sport: "football-5v5",
    dateTime: new Date(Date.now() + 86_400_000).toISOString(),
    maxPlayers: 10,
    playerCount: 7,
    spotsLeft: 3,
    isRecurring: true,
    recurrenceRule: null,
    ...overrides,
  });
  await page.route("**/api/events/public**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        data: [event({}), event({ id: "layout-event-2", title: "Saturday morning tennis", isRecurring: false })],
        nextCursor: null,
        hasMore: false,
      }),
    });
  });
}

test.describe("Public Games layout (#2242)", () => {
  for (const width of [320, 390, 600]) {
    test(`at ${width}px every filter and the view toggle sit inside the filter card`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await stubPublicGames(page);
      await page.goto("/public");

      const card = page.getByTestId("public-filters");
      await expect(card).toBeVisible();
      await expect(page.getByTestId("public-game-title").first()).toBeVisible();
      const cardBox = (await card.boundingBox())!;
      expect(cardBox, "filter card has a box").not.toBeNull();

      const controls = [
        page.getByRole("combobox", { name: "Sport" }),
        page.getByRole("combobox", { name: "City" }),
        page.getByRole("combobox", { name: "Type" }),
        page.getByRole("switch", { name: "Has spots" }),
        page.getByTestId("public-view-toggle"),
      ];
      for (const control of controls) {
        const box = (await control.boundingBox())!;
        expect(box, "control has a box").not.toBeNull();
        expect(box.x).toBeGreaterThanOrEqual(cardBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }

  for (const width of [390, 600, 1440]) {
    test(`at ${width}px a long card title is shown whole, not truncated beside the chips`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await stubPublicGames(page);
      await page.goto("/public");

      const title = page.getByTestId("public-game-title").first();
      await expect(title).toBeVisible();
      await expect(title).toHaveText(LONG_TITLE);
      const measure = await title.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        whiteSpace: getComputedStyle(el).whiteSpace,
      }));
      expect(measure.whiteSpace).not.toBe("nowrap");
      expect(measure.scrollWidth, "the whole title fits its box (it wrapped, it was not clipped)").toBeLessThanOrEqual(measure.clientWidth + 1);

      const titleBox = (await title.boundingBox())!;
      const chipsBox = (await page.getByTestId("public-game-chips").first().boundingBox())!;
      expect(titleBox.y + titleBox.height, "chips sit below the title, not beside it").toBeLessThanOrEqual(chipsBox.y + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
});
