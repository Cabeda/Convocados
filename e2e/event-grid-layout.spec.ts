import { test, expect, type Page } from "@playwright/test";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

/**
 * Where the event page puts its two halves, proved in a real browser (jsdom has no layout): the story on the left and the
 * line-up or teams on the right from 900px; one capped, centred column below; the story alone, centred, when there is no roster.
 * Measures boxes and computed grid tracks, never font heights, so it holds on any machine's fonts.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../e2e-test.db");
const sql = (statement: string) => execSync(`sqlite3 "${DB_PATH}" "${statement}"`, { stdio: "pipe" });

// A random start: a failed test restarts the worker, and a reused address would trip the per-minute write limit.
let ipCounter = Math.floor(Math.random() * 60_000);
const uniqueIp = () => { ipCounter++; return `10.66.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`; };

const REM = 16;
const NAMES = ["Ana Silva", "Bo Reis", "Marta Silva-Nogueira", "Rui Costa", "Zé Pinto", "Inês Ribeiro", "Tomás Ventura", "Beatriz Lopes"];

/** A game tomorrow with 8 of 8 in and teams drawn (`roster`), or one that ended three hours ago and does not repeat (`ended`). */
async function seed(page: Page, kind: "roster" | "ended"): Promise<string> {
  const request = page.context().request;
  const origin = `http://localhost:${Number(process.env.PLAYWRIGHT_PORT ?? 3001)}`;
  const call = (method: "post" | "put" | "get", url: string, data?: object) =>
    request[method](url, { data, headers: { "X-Forwarded-For": uniqueIp(), Origin: origin } });

  const email = `e2e-grid-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  await call("post", "/api/auth/sign-up/email", { email, password: "TestPassword123!", name: "Grid Viewer" });
  sql(`UPDATE User SET emailVerified = 1 WHERE email = '${email}'`);
  expect((await call("post", "/api/auth/sign-in/email", { email, password: "TestPassword123!" })).status()).toBe(200);

  const create = await call("post", "/api/events", {
    title: `Grid ${kind}`, location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: 8, sport: "football-5v5",
  });
  expect(create.status()).toBe(200);
  const { id } = await create.json();
  if (kind === "roster") {
    for (const name of ["Grid Viewer", ...NAMES.slice(0, 7)]) {
      expect((await call("post", `/api/events/${id}/players`, { name, linkToAccount: name === "Grid Viewer" })).status()).toBe(200);
    }
    expect((await call("post", `/api/events/${id}/randomize`, {})).status()).toBe(200);
  } else {
    expect((await call("put", `/api/events/${id}/datetime`, { dateTime: new Date(Date.now() - 3 * 3_600_000).toISOString(), timezone: "UTC" })).status()).toBe(200);
  }
  return id as string;
}

/** Boxes of the page's grid and its two halves, and what the browser computed for the grid's columns. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element | null) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
    const grid = document.querySelector('[data-testid="event-grid"]')!;
    const next = document.querySelector('[data-testid="next-game"]');
    const roster = document.querySelector('[data-area="roster"]');
    const title = document.querySelector("h1");
    return {
      grid: rect(grid), next: rect(next), roster: rect(roster), title: rect(title),
      columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
      nextBeforeRoster: next && roster ? !!(next.compareDocumentPosition(roster) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewport: window.innerWidth,
    };
  });
}

test.describe("The event page's grid", () => {
  test.setTimeout(90_000);

  test("from 900px the roster is the right-hand column beside the story, both capped inside 70rem", async ({ page }) => {
    const id = await seed(page, "roster");
    for (const width of [900, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/events/${id}`);
      await expect(page.getByTestId("team-columns")).toBeVisible();
      const m = await layout(page);
      const where = `at ${width}px`;
      expect(m.columns, `${where}: two columns`).toBe(2);
      expect(m.grid!.width, `${where}: capped at 70rem`).toBeLessThanOrEqual(70 * REM + 1);
      expect(m.roster!.x, `${where}: the roster is to the right of the story`).toBeGreaterThanOrEqual(m.next!.right - 1);
      expect(m.roster!.y, `${where}: level with the title, not pushed below the story`).toBeLessThanOrEqual(m.title!.bottom);
      expect(m.nextBeforeRoster, `${where}: the story comes first in the page order`).toBe(true);
      // Centred: the same room either side of the grid.
      expect(Math.abs(m.grid!.x - (m.viewport - m.grid!.right)), `${where}: centred`).toBeLessThanOrEqual(2);
      expect(m.overflow, `${where}: no sideways scroll`).toBeLessThanOrEqual(0);
    }
  });

  test("between 600 and 900px it is one column, capped near 40rem and centred, the roster under the story", async ({ page }) => {
    const id = await seed(page, "roster");
    for (const width of [620, 768, 899]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/events/${id}`);
      await expect(page.getByTestId("team-columns")).toBeVisible();
      const m = await layout(page);
      const where = `at ${width}px`;
      expect(m.columns, `${where}: one column`).toBe(1);
      expect(m.grid!.width, `${where}: capped at 40rem`).toBeLessThanOrEqual(40 * REM + 1);
      expect(m.roster!.y, `${where}: the roster is under the story`).toBeGreaterThanOrEqual(m.next!.bottom - 1);
      expect(Math.abs(m.roster!.x - m.next!.x), `${where}: both start at the same edge`).toBeLessThanOrEqual(1);
      expect(Math.abs(m.grid!.x - (m.viewport - m.grid!.right)), `${where}: centred`).toBeLessThanOrEqual(2);
      expect(m.overflow, `${where}: no sideways scroll`).toBeLessThanOrEqual(0);
    }
  });

  test("on a phone, and at 320px, it is one full-width column that never scrolls sideways", async ({ page }) => {
    const id = await seed(page, "roster");
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/events/${id}`);
      await expect(page.getByTestId("team-columns")).toBeVisible();
      const m = await layout(page);
      expect(m.columns, `at ${width}px: one column`).toBe(1);
      expect(m.roster!.y, `at ${width}px: the roster is under the story`).toBeGreaterThanOrEqual(m.next!.bottom - 1);
      expect(m.roster!.width, `at ${width}px: it uses the width`).toBeGreaterThanOrEqual(width - 64);
      expect(m.overflow, `at ${width}px: no sideways scroll`).toBeLessThanOrEqual(0);
    }
  });

  test("with no roster the story stays one capped, centred column on a wide screen: no empty right half", async ({ page }) => {
    const id = await seed(page, "ended");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/events/${id}`);
    await expect(page.getByTestId("event-grid")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Play again?" })).toBeVisible();
    const m = await layout(page);
    expect(m.roster, "there is no roster area").toBeNull();
    expect(m.columns).toBe(1);
    expect(m.grid!.width).toBeLessThanOrEqual(40 * REM + 1);
    expect(Math.abs(m.grid!.x - (m.viewport - m.grid!.right))).toBeLessThanOrEqual(2);
  });
});
