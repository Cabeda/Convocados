import { test, expect } from "@playwright/test";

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

test("keeps all public-game filters and views within a compact viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/public");
  await expect(page.getByRole("combobox")).toHaveCount(3);
  const city = await page.getByRole("combobox").nth(1).boundingBox();
  expect(city!.x + city!.width).toBeLessThanOrEqual(320);
  const widest = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(widest).toBeLessThanOrEqual(320);
});

test("keeps docs tables and navigation within a compact viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/docs/api/events");
  await expect(page.getByRole("main").getByRole("table").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("mounts the settlement screen and renders the API error for a missing event", async ({ page }) => {
  await page.goto("/events/unknown-review-event/settle");
  await expect(page.getByRole("alert")).toBeVisible();
});
