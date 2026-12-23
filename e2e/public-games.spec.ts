import { test, expect, type APIRequestContext } from "@playwright/test";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../e2e-test.db");
const sql = (statement: string) => execSync(`sqlite3 "${DB_PATH}" "${statement}"`, { stdio: "pipe" });

// A random start: a failed test restarts the worker, and a reused address would trip the per-minute write limit.
let ipCounter = Math.floor(Math.random() * 60_000);
const uniqueIp = () => { ipCounter++; return `10.71.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`; };

/** A public, recurring game in Pacific/Auckland so the Date / Time cell carries a short zone token. */
async function seedPublicEvent(request: APIRequestContext, dateTime: string): Promise<void> {
  const ip = uniqueIp();
  const email = `e2e-table-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  expect((await request.post("/api/auth/sign-up/email", {
    data: { email, password: "TestPassword123!", name: "Table Viewer" },
    headers: { "X-Forwarded-For": ip },
  })).status()).toBe(200);
  sql(`UPDATE User SET emailVerified = 1 WHERE email = '${email}'`);
  expect((await request.post("/api/auth/sign-in/email", {
    data: { email, password: "TestPassword123!" },
    headers: { "X-Forwarded-For": ip },
  })).status()).toBe(200);

  const create = await request.post("/api/events", {
    data: {
      title: "Auckland Table Kickoff",
      location: "Auckland Domain",
      latitude: -36.85,
      longitude: 174.77,
      dateTime,
      timezone: "Pacific/Auckland",
      maxPlayers: 10,
      sport: "football-5v5",
      isPublic: true,
      isRecurring: true,
      recurrenceFreq: "weekly",
    },
    headers: { "X-Forwarded-For": ip },
  });
  expect(create.status(), await create.text()).toBe(200);
}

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

test.describe("Public Games Table view", () => {
  test.setTimeout(60_000);

  test("keeps Join inside the table and the full kickoff unclipped at 390x844 and 1440x900 (#2501)", async ({ page, request }) => {
    const dateTime = new Date(Date.now() + 7 * 86_400_000).toISOString();
    await seedPublicEvent(request, dateTime);

    for (const { width, height } of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize({ width, height });
      await page.goto("/public?view=table");

      const region = page.getByRole("region", { name: "Table" });
      await expect(region).toBeVisible();
      const join = region.getByRole("link", { name: "Join" }).first();
      await expect(join).toBeVisible();

      const m = await page.evaluate((kickoffIso) => {
        const regionEl = document.querySelector('[role="region"][aria-label="Table"]')!;
        const box = regionEl.getBoundingClientRect();
        const rows = [...regionEl.querySelectorAll("tbody tr")];
        const textOf = (el: Element | null | undefined) => el?.textContent?.trim() ?? null;
        const metrics = (el: Element | null | undefined) => {
          if (!el) return null;
          const style = getComputedStyle(el);
          return {
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            whiteSpace: style.whiteSpace,
            textOverflow: style.textOverflow,
          };
        };
        const aucklandRow = rows.find((r) => textOf(r)?.includes("Auckland Table Kickoff"));
        const aucklandTd = aucklandRow?.querySelectorAll("td")[3];
        const aucklandEl = aucklandTd?.querySelector("p, span, div") ?? aucklandTd;
        return {
          regionLeft: box.left,
          regionRight: box.right,
          scrollWidth: regionEl.scrollWidth,
          clientWidth: regionEl.clientWidth,
          rows: rows.length,
          joins: rows.map((r) => {
            const a = r.querySelector("td:last-child a");
            if (!a) return null;
            const b = a.getBoundingClientRect();
            return { left: b.left, right: b.right, width: b.width };
          }),
          dates: rows.map((r) => {
            const td = r.querySelectorAll("td")[3];
            return metrics(td?.querySelector("p, span, div") ?? td);
          }),
          auckland: {
            text: textOf(aucklandEl),
            expected: new Date(kickoffIso).toLocaleString("en-US", {
              weekday: "short", month: "short", day: "numeric",
              hour: "2-digit", minute: "2-digit", timeZoneName: "short",
              timeZone: "Pacific/Auckland",
            }),
            ...(metrics(aucklandEl) ?? { scrollWidth: 0, clientWidth: 0, whiteSpace: "", textOverflow: "" }),
          },
        };
      }, dateTime);

      const where = `at ${width}x${height}`;
      expect(m.rows, `${where}: rows are rendered`).toBeGreaterThan(0);
      expect(m.scrollWidth, `${where}: no horizontal scroll inside the table`).toBeLessThanOrEqual(m.clientWidth + 1);
      for (const j of m.joins) {
        expect(j, `${where}: every row has a Join link`).not.toBeNull();
        expect(j!.width, `${where}: Join is visible`).toBeGreaterThan(0);
        expect(j!.left, `${where}: Join is inside the table`).toBeGreaterThanOrEqual(m.regionLeft - 1);
        expect(j!.right, `${where}: Join is inside the table`).toBeLessThanOrEqual(m.regionRight + 1);
      }
      for (const d of m.dates) {
        expect(d, `${where}: every row has a Date / Time cell`).not.toBeNull();
        expect(d!.scrollWidth, `${where}: Date / Time is not clipped`).toBeLessThanOrEqual(d!.clientWidth + 1);
        expect(d!.textOverflow, `${where}: Date / Time is not ellipsised`).not.toBe("ellipsis");
      }
      expect(m.auckland.text, `${where}: full kickoff with short timezone`).toBe(m.auckland.expected);
      expect(m.auckland.expected, `${where}: short timezone abbreviation present`).toMatch(/NZ[S|D]T/);
      expect(m.auckland.whiteSpace, `${where}: kickoff wraps instead of clipping`).not.toBe("nowrap");
    }
  });
});
