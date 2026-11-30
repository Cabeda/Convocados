import { test, expect, type Page } from "@playwright/test";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

/**
 * The pitch view's one promise, proved in a real browser: no marker sits on another marker, none leaves the
 * pitch, and none cuts its own name short, at every team size and every screen width. jsdom has no layout, so
 * only a browser can say so. Measures boxes, never font heights, so it holds on any machine's fonts.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../e2e-test.db");
const sql = (statement: string) => execSync(`sqlite3 "${DB_PATH}" "${statement}"`, { stdio: "pipe" });

// A random start: a failed test restarts the worker, and a reused address would trip the per-minute write limit.
let ipCounter = Math.floor(Math.random() * 60_000);
const uniqueIp = () => { ipCounter++; return `10.88.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`; };

/** Names of very different lengths: a short one, a double surname, an emoji, CJK, and one no phone can fit on a line. */
const NAMES = [
  "Ana Silva", "Bo", "Marta Silva-Nogueira", "李小龍", "Rui ⚽ Costa", "Zé",
  "João Pedro Albuquerque Mendonça de Vasconcelos", "Inês Ribeiro", "Tomás Ventura", "Beatriz Lopes", "Nuno Matos",
  "Sara Pinto", "Vasco Rocha", "Xavier Teles", "Yara Uchoa", "Wilson Xu", "Eva Faria", "Hugo Inácio", "Carla Dias",
  "Diogo Eira", "Filipe Gomes", "Gabriela Henriques-Montenegro",
];

const SIZES = [
  { per: 4, sport: "futsal" },
  { per: 5, sport: "football-5v5" },
  { per: 8, sport: "football-7v7" },
  { per: 11, sport: "football-11v11" },
];
const WIDTHS = [320, 390, 430, 768, 1280];

async function seedDrawnGame(page: Page, per: number, sport: string): Promise<string> {
  const request = page.context().request;
  // Every call from its own address: seeding 22 players would otherwise run into the per-minute write limit.
  const call = (method: "post" | "get", url: string, data?: object) =>
    request[method](url, { data, headers: { "X-Forwarded-For": uniqueIp(), Origin: `http://localhost:${Number(process.env.PLAYWRIGHT_PORT ?? 3001)}` } });

  const email = `e2e-pitch-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  await call("post", "/api/auth/sign-up/email", { email, password: "TestPassword123!", name: "Pitch Viewer" });
  sql(`UPDATE User SET emailVerified = 1 WHERE email = '${email}'`);
  expect((await call("post", "/api/auth/sign-in/email", { email, password: "TestPassword123!" })).status()).toBe(200);

  const create = await call("post", "/api/events", {
    title: `Pitch ${per} a side`, location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: per * 2, sport,
  });
  expect(create.status()).toBe(200);
  const { id } = await create.json();
  // The viewer first, so the highlighted marker is part of every layout.
  const roster = ["Pitch Viewer", ...NAMES.slice(0, per * 2 - 1)];
  for (const name of roster) {
    const res = await call("post", `/api/events/${id}/players`, { name, linkToAccount: name === "Pitch Viewer" });
    expect(res.status(), `adding ${name}`).toBe(200);
  }
  expect((await call("post", `/api/events/${id}/randomize`, {})).status()).toBe(200);
  return id as string;
}

interface Box { x: number; y: number; width: number; height: number }

async function openPitch(page: Page, id: string) {
  await page.goto(`/events/${id}`);
  await page.getByRole("button", { name: "Pitch view", exact: true }).click();
  await expect(page.getByTestId("team-field")).toBeVisible();
}

/** Every geometry claim, read from the page as it is now. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    const markers = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="field-player-"]'));
    const halves = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="field-half"]'));
    return {
      pitch: rect(document.querySelector('[data-testid="team-field"]')!),
      halves: halves.map(rect),
      markers: markers.map((el) => ({
        name: el.dataset.testid!.replace("field-player-", ""),
        ...rect(el),
        // A name wider or taller than its marker is cut off or spills out.
        clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
        half: halves.findIndex((h) => h.contains(el)),
      })),
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

const overlap = (a: Box, b: Box) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5
  && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;

async function expectCleanPitch(page: Page, count: number, where: string) {
  const m = await measure(page);
  expect(m.markers, `${where}: every player once`).toHaveLength(count);
  expect(new Set(m.markers.map((x) => x.name)).size, `${where}: no name twice`).toBe(count);
  for (let i = 0; i < m.markers.length; i++) {
    const a = m.markers[i];
    expect(a.width, `${where}: ${a.name} wide enough to touch`).toBeGreaterThanOrEqual(44);
    expect(a.height, `${where}: ${a.name} tall enough to touch`).toBeGreaterThanOrEqual(44);
    expect(inside(a, m.pitch), `${where}: ${a.name} stays on the pitch`).toBe(true);
    expect(inside(a, m.halves[a.half]), `${where}: ${a.name} stays in its own half`).toBe(true);
    expect(a.clipped, `${where}: ${a.name} is not cut off`).toBe(false);
    for (let j = i + 1; j < m.markers.length; j++) {
      expect(overlap(a, m.markers[j]), `${where}: ${a.name} and ${m.markers[j].name} do not overlap`).toBe(false);
    }
  }
  // The two teams are two bands, one above the other: the halves never share a row.
  expect(m.halves[0].y + m.halves[0].height, `${where}: halves do not overlap`).toBeLessThanOrEqual(m.halves[1].y + 0.5);
  expect(m.pageOverflow, `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(0);
}

test.describe("Pitch view geometry", () => {
  test.setTimeout(120_000);

  for (const { per, sport } of SIZES) {
    test(`${per} a side: no marker overlaps another at any width, light and dark`, async ({ page }) => {
      const id = await seedDrawnGame(page, per, sport);
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.addInitScript((mode) => { try { localStorage.setItem("themeMode", mode); } catch { /* private mode */ } }, scheme);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await openPitch(page, id);
          await expectCleanPitch(page, per * 2, `${per}v${per} ${scheme} ${width}px`);
        }
      }
    });
  }

  test("a move keeps the pitch clean, and undo puts the person back", async ({ page }) => {
    const id = await seedDrawnGame(page, 8, "football-7v7");
    await page.setViewportSize({ width: 390, height: 900 });
    await openPitch(page, id);
    const first = page.getByTestId("field-half").first().locator('[data-testid^="field-player-"]');
    expect(await first.count()).toBe(8);

    // The viewer stays where they are; move someone else.
    const mover = first.filter({ hasNot: page.locator('[data-you="true"]') }).first();
    await mover.click();
    await expect(first).toHaveCount(7);
    await expect(page.getByTestId("field-half").nth(1).locator('[data-testid^="field-player-"]')).toHaveCount(9);
    await expectCleanPitch(page, 16, "after a move");

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(first).toHaveCount(8);
    await expectCleanPitch(page, 16, "after undo");
  });

  test("the viewer's marker is highlighted and every marker has a full-name label", async ({ page }) => {
    const id = await seedDrawnGame(page, 5, "football-5v5");
    await page.setViewportSize({ width: 390, height: 900 });
    await openPitch(page, id);
    await expect(page.locator('[data-you="true"]')).toHaveCount(1);
    await expect(page.locator('[data-testid^="field-player-"][aria-label^="Move "]')).toHaveCount(10);
    // 44px to touch: the formation menu too.
    const select = await page.getByRole("combobox", { name: /^Formation/ }).first().boundingBox();
    expect(select!.height).toBeGreaterThanOrEqual(44);
  });
});
