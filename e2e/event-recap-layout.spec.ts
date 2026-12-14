import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

/**
 * Layout claims jsdom cannot prove: where things are on a phone-sized screen.
 * Each one failed in review with the unit tests green.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../e2e-test.db");
const sql = (statement: string) => execSync(`sqlite3 "${DB_PATH}" "${statement}"`, { stdio: "pipe" });

// A random start: a failed test restarts the worker, and a reused address would trip the per-minute write limit.
let ipCounter = Math.floor(Math.random() * 60_000);
const uniqueIp = () => { ipCounter++; return `10.77.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`; };

function withIp(request: APIRequestContext, ip: string) {
  const headers = { "X-Forwarded-For": ip };
  return {
    post: (url: string, opts?: object) => request.post(url, { ...opts, headers: { ...headers, ...(opts as { headers?: object })?.headers } }),
    put: (url: string, opts?: object) => request.put(url, { ...opts, headers: { ...headers, ...(opts as { headers?: object })?.headers } }),
    get: (url: string) => request.get(url, { headers }),
  };
}

/** A finished game the signed-in viewer played in: 16 players, one of them is the viewer. */
async function finishedGame(page: Page, opts: { score: boolean; name: string; cost?: boolean }) {
  const request = page.context().request;
  const ip = uniqueIp();
  const api = withIp(request, ip);
  const email = `e2e-layout-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  await request.post("/api/auth/sign-up/email", { data: { email, password: "TestPassword123!", name: opts.name }, headers: { "X-Forwarded-For": ip } });
  sql(`UPDATE User SET emailVerified = 1 WHERE email = '${email}'`);
  const signIn = await request.post("/api/auth/sign-in/email", { data: { email, password: "TestPassword123!" }, headers: { "X-Forwarded-For": ip } });
  expect(signIn.status()).toBe(200);

  const create = await api.post("/api/events", {
    data: { title: "Layout game", location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: 16, sport: "football-5v5" },
  });
  const { id: eventId } = await create.json();
  const names = [opts.name, ...Array.from({ length: 15 }, (_, i) => `Player ${String.fromCharCode(65 + i)}`)];
  for (const name of names) await api.post(`/api/events/${eventId}/players`, { data: { name, linkToAccount: name === opts.name } });
  const port = Number(process.env.PLAYWRIGHT_PORT ?? 3001);
  await api.post(`/api/events/${eventId}/randomize`, { headers: { Origin: `http://localhost:${port}` } });
  const eventRes = await api.get(`/api/events/${eventId}`);
  expect(eventRes.status(), "the event is readable").toBe(200);
  const data = await eventRes.json();
  const teamsSnapshot = data.teamResults.map((tr: { name: string; members: { name: string; order: number }[] }) => ({
    team: tr.name, players: tr.members.map((m) => ({ name: m.name, order: m.order })),
  }));
  const ended = new Date(Date.now() - 2 * 3_600_000).toISOString();
  await api.put(`/api/events/${eventId}/datetime`, { data: { dateTime: ended, timezone: "UTC" } });
  const history = await api.post(`/api/events/${eventId}/history`, {
    data: {
      dateTime: ended, teamOneName: data.teamOneName, teamTwoName: data.teamTwoName, teamsSnapshot,
      ...(opts.score ? { scoreOne: 3, scoreTwo: 2 } : {}),
    },
  });
  expect(history.status()).toBe(201);
  if (opts.cost) expect((await api.put(`/api/events/${eventId}/cost`, { data: { totalAmount: 80, currency: "EUR" } })).status()).toBe(200);
  return eventId as string;
}

const inView = async (page: Page, locator: ReturnType<Page["locator"]>) => {
  const box = await locator.boundingBox();
  const vh = page.viewportSize()!.height;
  expect(box, "element has a box").not.toBeNull();
  return box!.y >= 0 && box!.y + box!.height <= vh;
};

test.describe("Recap layout on a phone (390 x 667)", () => {
  test.use({ viewport: { width: 390, height: 667 }, hasTouch: true, isMobile: true });
  test.setTimeout(60_000);

  test("Confirm vote is in the viewport after picking a name", async ({ page }) => {
    const eventId = await finishedGame(page, { score: true, name: "Layout Viewer" });
    await page.goto(`/events/${eventId}`);
    await page.getByRole("button", { name: /^Vote/ }).first().click();
    const radios = page.getByRole("radio");
    await expect(radios.first()).toBeVisible();
    // A keyboard or thumb pick of the name already in view: the page does not scroll for it.
    await expect(radios.first()).toBeFocused();
    await page.keyboard.press("Space");
    await expect(radios.first()).toBeChecked();
    const confirm = page.getByRole("button", { name: "Confirm vote" });
    await expect(confirm).toBeEnabled();
    await expect.poll(() => inView(page, confirm), { message: "Confirm vote is inside the viewport", timeout: 3000 }).toBe(true);
  });

  test("after voting, the confirmation is on screen where the vote row was", async ({ page }) => {
    const eventId = await finishedGame(page, { score: true, name: "Layout Voter" });
    await page.goto(`/events/${eventId}`);
    await page.getByRole("button", { name: /^Vote/ }).first().click();
    await page.getByRole("radio").first().check();
    await page.getByRole("button", { name: "Confirm vote" }).click();
    const line = page.getByTestId("recap-live");
    await expect(line).toContainText("You voted for");
    await expect(line).toBeFocused();
    await expect.poll(() => inView(page, line), { message: "the confirmation line is inside the viewport", timeout: 3000 }).toBe(true);
    // The card did not shrink past the line: its heading is not scrolled out of the page above it.
    const card = await page.getByTestId("last-game-recap").boundingBox();
    expect(card!.y + card!.height).toBeGreaterThan(0);
  });

  for (const lang of ["de", "pt", "fr", "es", "it"]) {
    for (const width of [320, 390]) {
      test(`${lang} at ${width}px: the eyebrow clears the scoreboard, the link tiles line up, nothing scrolls sideways`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await page.addInitScript((l) => localStorage.setItem("convocados-locale", l), lang);
        const eventId = await finishedGame(page, { score: true, name: "Layout Viewer", cost: true });
        await page.goto(`/events/${eventId}`);
        const heading = page.locator("#recap-heading");
        await expect(heading).toBeVisible();
        const eyebrow = (await heading.boundingBox())!;
        const board = (await page.getByTestId("score-one").boundingBox())!;
        const names = (await page.getByTestId("last-game-recap").locator("p").first().boundingBox())!;
        expect(eyebrow.y + eyebrow.height, "eyebrow ends above the team names").toBeLessThanOrEqual(Math.min(board.y, names.y) + 1);
        // The link tiles with the share tile present are four: at phone width they
        // wrap to two rows of two (long pt/de labels cannot share one row), and
        // tiles aligned in a row share top, height and label y. Scope to the
        // links grid: the recap also carries task links to /payments.
        await expect(page.getByTestId("recap-share-result")).toBeVisible();
        const tiles = await page.getByTestId("recap-links").locator("a, button").evaluateAll((els) =>
          els.map((el) => ({ top: el.getBoundingClientRect().top, h: el.getBoundingClientRect().height, label: (el.children[1] as HTMLElement).getBoundingClientRect().top })));
        expect(tiles).toHaveLength(4);
        const rows = [...new Map(tiles.map((t) => [Math.round(t.top), t])).values()];
        expect(rows).toHaveLength(2);
        for (const tile of tiles) {
          const rowTop = Math.round(tile.top);
          const row = tiles.filter((t) => Math.round(t.top) === rowTop);
          expect(Math.abs(tile.h - row[0].h)).toBeLessThan(1);
          expect(Math.abs(tile.label - row[0].label)).toBeLessThan(1);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      });
    }
  }
});

test.describe("App bar when signed out", () => {
  test.setTimeout(60_000);

  for (const width of [320, 360, 390]) {
    test(`at ${width}px "Sign in" stays on one line and the bar does not overflow`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      const api = withIp(page.context().request, uniqueIp());
      const created = await api.post("/api/events", {
        data: { title: "Bar game", location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: 10, sport: "football-5v5" },
      });
      const { id } = await created.json();
      await page.goto(`/events/${id}`);
      const signIn = page.locator("header").first().getByRole("button", { name: "Sign in", exact: true });
      await expect(signIn).toBeVisible();
      const box = (await signIn.boundingBox())!;
      expect(box.height, "one line of text, not two").toBeLessThan(50);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      // The preferences (language, dark mode) stay reachable: the gear is still there.
      await expect(page.locator("header").first().getByRole("button", { name: "Preferences" })).toBeVisible();
    });
  }
});

test.describe("Accessibility settings", () => {
  test.setTimeout(60_000);

  test("200% text at 320px: a long title is shown whole, nothing is clipped, nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    // An init script runs before the document has an <html> element, and then `document.documentElement` is null
    // and the line throws — the page opens at 100% and the test measures the wrong thing (it did, after other
    // tests had warmed the browser). Apply the size the moment <html> exists.
    await page.addInitScript(() => {
      const apply = () => { if (document.documentElement) document.documentElement.style.fontSize = "200%"; return !!document.documentElement; };
      if (!apply()) new MutationObserver((_, observer) => { if (apply()) observer.disconnect(); }).observe(document, { childList: true });
    });
    const api = withIp(page.context().request, uniqueIp());
    const title = "Thursday night five-a-side at the old school pitch behind the market";
    const created = await api.post("/api/events", {
      data: { title, location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: 10, sport: "football-5v5" },
    });
    const { id } = await created.json();
    await page.goto(`/events/${id}`);
    await expect(page.locator("[data-ssr-event-summary]")).toHaveCount(0);
    // The setting really is on: this test passed for a while with the text at 100%, because the script above threw.
    expect(await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeGreaterThanOrEqual(32);
    const h1 = page.getByRole("heading", { level: 1 });
    await expect(h1).toHaveText(title);
    // The server cannot know the reader's text size, so the title is first drawn clamped to three lines and the
    // page lifts the clamp once it has hydrated and read the size (useLargeText). The text is in the DOM the whole
    // time, so waiting for the text is not waiting for the clamp: poll until the title is whole. It must get there.
    await expect.poll(
      () => h1.evaluate((el) => el.scrollHeight > el.clientHeight + 1).catch(() => true),
      { message: "the title is cut off", timeout: 15_000 },
    ).toBe(false);
    // Same for the width: the page is still settling (hydration, the title's clamp lifting) when the text is first
    // readable, and one run on a loaded runner read 353px at that moment. It must settle at the viewport's width.
    await expect.poll(
      () => page.evaluate(() => document.documentElement.scrollWidth),
      { message: "nothing scrolls sideways", timeout: 15_000 },
    ).toBeLessThanOrEqual(320);
  });

  test("at normal size the same title stops at three lines", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    const api = withIp(page.context().request, uniqueIp());
    const created = await api.post("/api/events", {
      data: { title: "Thursday night five-a-side at the old school pitch behind the market with the long name", location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: 10, sport: "football-5v5" },
    });
    const { id } = await created.json();
    await page.goto(`/events/${id}`);
    // The server's read-only summary has its own heading until the page takes over.
    await expect(page.locator("[data-ssr-event-summary]")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Thursday night");
    // One reading, taken atomically, then judged: a heading that is re-rendered or briefly missing between two
    // reads (a slow runner hydrating) must not turn into a zero-height title and a NaN line count.
    // Lines are counted from the title's own computed line-height, not from a font size times a guessed ratio.
    const measure = () => page.getByRole("heading", { level: 1 }).evaluate((el) => ({ h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight), sh: el.scrollHeight })).catch(() => ({ h: 0, lh: NaN, sh: 0 }));
    await expect.poll(async () => {
      const m = await measure();
      if (!(m.h > 0) || !(m.lh > 0)) return { settled: false, m };
      const lines = Math.round(m.h / m.lh);
      return { settled: true, atMostThreeLines: lines <= 3, restIsCutOff: m.sh > m.h, m };
    }, { message: "the title stops at three lines and the rest is cut off, not shown", timeout: 15_000 })
      .toMatchObject({ settled: true, atMostThreeLines: true, restIsCutOff: true });
  });

  test("forced colors: the Add a friend capsule keeps its dashed outline in the text colour, and the viewer's row differs by weight, not colour", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const eventId = await finishedGameFuture(page, "Forced Viewer");
    await page.goto(`/events/${eventId}`);
    const list = page.getByTestId("lineup-list");
    await expect(list).toBeVisible();
    const probe = async (css: string) => page.evaluate((c) => { const d = document.createElement("div"); d.style.cssText = c; document.body.appendChild(d); const v = getComputedStyle(d); const out = { color: v.color }; d.remove(); return out; }, css);
    const canvasText = (await probe("color: CanvasText")).color;
    const capsule = await page.getByTestId("add-capsule").evaluate((el) => { const v = getComputedStyle(el); return { w: parseFloat(v.borderTopWidth), c: v.borderTopColor, style: v.borderTopStyle }; });
    expect(capsule.style).toBe("dashed");
    expect(capsule.w, "a real outline, not a hairline of zero").toBeGreaterThanOrEqual(1);
    expect(capsule.c).toBe(canvasText);
    // Colour is overridden in forced colours, so the viewer's own name has to stand out by weight alone.
    const weight = (testid: string) => page.locator(testid).first().evaluate((el) => Number(getComputedStyle(el.querySelector("span:last-of-type") ?? el).fontWeight));
    const mine = await weight('[data-testid="roster-row"][data-me="true"]');
    const other = await weight('[data-testid="roster-row"]:not([data-me])');
    expect(mine).toBeGreaterThan(other);
  });
});

/** A game that has not been played yet, 6 of 10 places taken, with the signed-in viewer on the list. */
async function finishedGameFuture(page: Page, name: string) {
  const request = page.context().request;
  const ip = uniqueIp();
  const api = withIp(request, ip);
  const email = `e2e-slots-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  await request.post("/api/auth/sign-up/email", { data: { email, password: "TestPassword123!", name }, headers: { "X-Forwarded-For": ip } });
  sql(`UPDATE User SET emailVerified = 1 WHERE email = '${email}'`);
  await request.post("/api/auth/sign-in/email", { data: { email, password: "TestPassword123!" }, headers: { "X-Forwarded-For": ip } });
  const created = await api.post("/api/events", {
    data: { title: "Slots game", location: "Test Stadium", dateTime: new Date(Date.now() + 2 * 86_400_000).toISOString(), maxPlayers: 10, sport: "football-5v5" },
  });
  const { id } = await created.json();
  for (const n of [name, "Ana Maria", "Beto Santos", "Carla Dias"]) await api.post(`/api/events/${id}/players`, { data: { name: n, linkToAccount: n === name } });
  return id as string;
}

test.describe("Toasts and the fixed banners", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test.setTimeout(60_000);

  test("a toast shows above the Update banner, not behind it", async ({ page }) => {
    // A waiting service worker is what makes the Update banner appear.
    await page.addInitScript(() => {
      const fake = { waiting: { postMessage() {} }, addEventListener() {}, installing: null };
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: { register: async () => fake, ready: Promise.resolve(fake), addEventListener() {}, removeEventListener() {}, controller: {}, getRegistration: async () => fake },
      });
    });
    const eventId = await finishedGameFuture(page, "Toast Viewer");
    await page.goto(`/events/${eventId}`);
    // Adding a name says so in a toast.
    await page.getByRole("button", { name: "Add a friend" }).click();
    await page.getByRole("textbox", { name: "Their name or email" }).fill("Rui Costa");
    await page.keyboard.press("Enter");
    const banner = page.locator(".MuiPaper-root").filter({ has: page.getByRole("button", { name: "Update", exact: true }) }).last();
    await expect(banner).toBeVisible();
    const toast = page.locator(".MuiSnackbar-root").first();
    await expect(toast).toBeVisible();
    const t = (await toast.boundingBox())!;
    const b = (await banner.boundingBox())!;
    expect(t.y + t.height, "the toast ends above the banner").toBeLessThanOrEqual(b.y + 1);
  });
});

test.describe("Soft keyboard", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test.setTimeout(60_000);

  test("with the keyboard up (a short screen) the Add field and its button are both still on screen", async ({ page }) => {
    const eventId = await finishedGameFuture(page, "Keyboard Viewer");
    await page.goto(`/events/${eventId}`);
    await page.getByRole("button", { name: "Add a friend" }).click();
    const field = page.getByRole("textbox", { name: "Their name or email" });
    await expect(field).toBeFocused();
    // The keyboard takes about half of a phone's height: the page now has this much room.
    await page.setViewportSize({ width: 390, height: 380 });
    await page.getByRole("textbox", { name: "Their name or email" }).fill("Rui Costa");
    const button = page.getByRole("button", { name: "Add to the game" });
    await expect.poll(() => inView(page, field), { message: "the field is on screen", timeout: 3000 }).toBe(true);
    await expect.poll(() => inView(page, button), { message: "the Add button is on screen", timeout: 3000 }).toBe(true);
  });
});
