import { test, expect, type Page } from "@playwright/test";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

/**
 * "Who's collecting?" on the next game, in a real browser: it says who, offers the one thing the viewer can do, takes
 * the claim and gives it back, and stays inside the screen from 320px to a desktop. Measures boxes, never font heights.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../e2e-test.db");
const sql = (statement: string) => execSync(`sqlite3 "${DB_PATH}" "${statement}"`, { stdio: "pipe" });

let ipCounter = Math.floor(Math.random() * 60_000);
const uniqueIp = () => { ipCounter++; return `10.77.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`; };

/** A game tomorrow at €60 with the viewer (its owner) on the list, and nobody collecting. */
async function seed(page: Page): Promise<string> {
  const request = page.context().request;
  const origin = `http://localhost:${Number(process.env.PLAYWRIGHT_PORT ?? 3001)}`;
  const call = (method: "post" | "put", url: string, data?: object) =>
    request[method](url, { data, headers: { "X-Forwarded-For": uniqueIp(), Origin: origin } });

  const email = `e2e-collect-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  await call("post", "/api/auth/sign-up/email", { email, password: "TestPassword123!", name: "Collect Viewer" });
  sql(`UPDATE User SET emailVerified = 1 WHERE email = '${email}'`);
  expect((await call("post", "/api/auth/sign-in/email", { email, password: "TestPassword123!" })).status()).toBe(200);
  const create = await call("post", "/api/events", {
    title: "Collect game", location: "Test Stadium", dateTime: new Date(Date.now() + 86_400_000).toISOString(), maxPlayers: 8, sport: "football-5v5",
  });
  expect(create.status()).toBe(200);
  const { id } = await create.json();
  expect((await call("post", `/api/events/${id}/players`, { name: "Collect Viewer", linkToAccount: true })).status()).toBe(200);
  expect((await call("put", `/api/events/${id}/cost`, { totalAmount: 60, currency: "EUR" })).status()).toBe(200);
  return id as string;
}

const boxes = (page: Page) => page.evaluate(() => {
  const group = document.querySelector('[data-testid="who-collects"]')!;
  const r = group.getBoundingClientRect();
  const targets = [...group.querySelectorAll("button, a")].map((el) => { const b = el.getBoundingClientRect(); return { text: el.textContent, height: b.height, width: b.width, right: b.right, left: b.left }; });
  return { left: r.left, right: r.right, targets, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, viewport: window.innerWidth };
});

test.describe("Who's collecting? on the next game", () => {
  test.setTimeout(90_000);

  test("says nobody is, then you are, then nobody again; the choice survives a reload", async ({ page }) => {
    const id = await seed(page);
    await page.goto(`/events/${id}`);
    const line = page.getByTestId("collector-line");
    await expect(line).toHaveText("Nobody's collecting yet");

    await page.getByRole("button", { name: "I'll collect" }).click();
    await expect(line).toHaveText("You're collecting");
    await expect(page.getByTestId("collect-needs-details")).toContainText("otherwise the reminder has no link");
    await expect(page.getByRole("status").filter({ hasText: "You're collecting for the next game" })).toBeAttached();

    await page.reload();
    await expect(page.getByTestId("collector-line")).toHaveText("You're collecting");

    await page.getByRole("button", { name: "I can't this week" }).click();
    await expect(page.getByTestId("collector-line")).toHaveText("Nobody's collecting yet");
    // The owner may also name someone else, from the payments page.
    await expect(page.getByRole("link", { name: "Choose who" })).toHaveAttribute("href", `/events/${id}/payments?collect=1`);
  });

  test("'Choose who' opens the chooser on the payments page, for a game that has not been played", async ({ page }) => {
    const id = await seed(page);
    await page.goto(`/events/${id}`);
    await page.getByRole("link", { name: "Choose who" }).click();

    const dialog = page.getByRole("dialog", { name: "Choose who collects" });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: "Collect Viewer" }).click();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Collect Viewer is collecting")).toBeVisible();
    await expect(page).toHaveURL(/\/payments$/);
  });

  test("stays inside the screen with 44px targets at 320, 390 and 1280px", async ({ page }) => {
    const id = await seed(page);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/events/${id}`);
      await expect(page.getByTestId("collector-line")).toBeVisible();
      const m = await boxes(page);
      const where = `at ${width}px`;
      expect(m.overflow, `${where}: no sideways scroll`).toBeLessThanOrEqual(0);
      expect(m.left, `${where}: inside the left edge`).toBeGreaterThanOrEqual(0);
      expect(m.right, `${where}: inside the right edge`).toBeLessThanOrEqual(m.viewport);
      expect(m.targets.length, `${where}: something to do`).toBeGreaterThan(0);
      for (const t of m.targets) {
        expect(t.height, `${where}: ${t.text} is 44px tall`).toBeGreaterThanOrEqual(43.5);
        expect(t.right, `${where}: ${t.text} is on screen`).toBeLessThanOrEqual(m.viewport);
      }
    }
  });

  test("is not there for a game with no price", async ({ page }) => {
    const id = await seed(page);
    const request = page.context().request;
    await request.delete(`/api/events/${id}/cost`, { headers: { "X-Forwarded-For": uniqueIp(), Origin: `http://localhost:${Number(process.env.PLAYWRIGHT_PORT ?? 3001)}` } });
    await page.goto(`/events/${id}`);
    await expect(page.getByTestId("next-game")).toBeVisible();
    await expect(page.getByTestId("who-collects")).toHaveCount(0);
  });
});
