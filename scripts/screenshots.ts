#!/usr/bin/env tsx
/**
 * Capture real Astro pages against a local, migrated and seeded development database.
 * See docs/match-day-design.md for setup and interpretation of the manifest.
 */
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { captureExitCode, captureSucceeded } from "./screenshots-manifest.ts";

const base = new URL(process.env.UI_REVIEW_URL ?? "http://localhost:4321");
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)) {
  throw new Error("Use a local development server with synthetic fixtures.");
}
const output = path.resolve(process.env.UI_REVIEW_DIR ?? "screenshots");
const database = process.env.UI_REVIEW_DB ?? "dev.db";
const devices = {
  compact: { width: 320, height: 740 },
  phone: { width: 390, height: 844 },
  landscape: { width: 844, height: 390 },
  foldable: { width: 673, height: 841 },
  tablet: { width: 840, height: 900 },
  desktop: { width: 1440, height: 900 },
};
const themes = ["dark", "light"] as const;
const selected = (value: string, filter?: string) => !filter || filter.split(",").includes(value);

function fixture(sql: string) {
  return execFileSync("sqlite3", ["-readonly", database, sql], { encoding: "utf8" }).trim();
}

const user = "demo-organizer-001";
const event = fixture("SELECT eventId FROM Season ORDER BY status = 'active' DESC, id LIMIT 1");
const season = fixture(`SELECT id FROM Season WHERE eventId = '${event}' ORDER BY id LIMIT 1`);
const history = fixture(`SELECT id FROM GameHistory WHERE eventId = '${event}' ORDER BY id LIMIT 1`);
const invite = fixture("SELECT token FROM PlayerInvite WHERE status = 'pending' ORDER BY id LIMIT 1");
const fixtures: Record<string, string> = { event, season, history, invite, user };

interface RegistryPage { route: string; source: string }
interface RegistryState { name: string; route: string; source: string; prepare?: string }
interface DesignSystemRegistry {
  web: { pages: RegistryPage[]; states: RegistryState[]; redirects: RegistryPage[] };
}

const registry = JSON.parse(readFileSync(new URL("../src/theme/design-system.json", import.meta.url), "utf8")) as DesignSystemRegistry;
const redirects = new Set(registry.web.redirects.map(({ route }) => route));
interface Route {
  name: string;
  url: string;
  anonymous: boolean;
  missing?: string;
  prepare?: (page: Page) => Promise<void>;
}

function prepareFor(command?: string): ((page: Page) => Promise<void>) | undefined {
  if (!command) return undefined;
  if (command === "signin-password") {
    return async (page) => { await page.getByRole("tab", { name: "Password", exact: true }).click(); };
  }
  if (command === "dashboard-create") {
    return async (page) => {
      await page.getByRole("button", { name: "Create a Game", exact: true }).first().click();
      await page.getByRole("dialog").waitFor();
    };
  }
  if (command.startsWith("settle-tab:")) {
    const tab = command.slice("settle-tab:".length);
    return async (page) => { await page.getByRole("tab", { name: tab, exact: true }).click(); };
  }
  throw new Error(`Unknown design-system prepare command: ${command}`);
}

function reviewRoute(pattern: string, name: string, prepare?: string): Route {
  const id = pattern === "/users/[id]" ? "user" : "event";
  const keys: Record<string, string> = { id, seasonId: "season", historyId: "history", token: "invite" };
  const tokens = [...pattern.matchAll(/\[(\w+)\]/g)].map((match) => keys[match[1]]);
  const missing = tokens.find((key) => !fixtures[key]);
  const url = pattern.replace(/\[(\w+)\]/g, (_, key: string) => encodeURIComponent(fixtures[keys[key]]));
  const anonymous = /^(\/$|\/(docs|auth|invite)(\/|$)|\/(public|privacy|terms)$)/.test(pattern);
  return { name, url, anonymous, missing, prepare: prepareFor(prepare) };
}

const nameForRoute = (route: string) => route.slice(1).replaceAll("/", "--").replace(/[\[\]]/g, "") || "landing";
const routes: Route[] = [
  ...registry.web.states.map((state) => reviewRoute(state.route, state.name, state.prepare)),
  ...registry.web.pages.map((page) => reviewRoute(page.route, nameForRoute(page.route))),
];
for (const route of routes) {
  if (route.url === "/oauth/consent") route.url += "?client_id=Review%20Client&scope=openid%20profile%20read%3Aevents";
  if (route.url === "/auth/verify-email") route.url += "?email=demo%40convocados.app";
}

async function authenticate(context: BrowserContext) {
  const response = await context.request.post(new URL("/api/auth/sign-in/email", base).href, {
    headers: { Origin: base.origin },
    data: { email: "demo@convocados.app", password: "demo123" },
  });
  const session = await context.request.get(new URL("/api/auth/get-session", base).href);
  if (!response.ok() || !(await session.json())?.user) throw new Error(`Seed sign-in failed (HTTP ${response.status()})`);
}

async function capture(browser: Browser, device: keyof typeof devices, theme: typeof themes[number]) {
  const folder = path.join(output, device, theme);
  await mkdir(folder, { recursive: true });
  const contextOptions = { viewport: devices[device], colorScheme: theme };
  const anonymous = await browser.newContext(contextOptions);
  const signedIn = await browser.newContext(contextOptions);
  const selectedRoutes = routes.filter(({ name }) => selected(name, process.env.UI_REVIEW_ROUTES));
  try {
    if (selectedRoutes.some((route) => !route.anonymous)) await authenticate(signedIn);
    const adminAvailable = !selectedRoutes.some(({ name }) => name === "admin") ||
      (await signedIn.request.get(new URL("/api/admin/stats", base).href)).ok();
    for (const context of [anonymous, signedIn]) {
      await context.addInitScript((mode) => {
        localStorage.setItem("themeMode", mode);
        localStorage.setItem("convocados-locale", "en");
      }, theme);
    }
    const pages = { anonymous: await anonymous.newPage(), signedIn: await signedIn.newPage() };
    const manifest = [];
    for (const route of selectedRoutes) {
      if (route.name === "admin" && !adminAvailable) {
        manifest.push({ ...route, error: "Start the review server with ADMIN_EMAIL=demo@convocados.app" });
        continue;
      }
      if (route.missing) {
        manifest.push({ ...route, error: `Missing ${route.missing} fixture` });
        continue;
      }
      const page = pages[route.anonymous ? "anonymous" : "signedIn"];
      const pageErrors: string[] = [];
      const recordError = (err: Error) => pageErrors.push(err.message);
      page.on("pageerror", recordError);
      try {
        const requested = new URL(route.url, base);
        const navigate = () => page.goto(requested.href, { waitUntil: "domcontentloaded", timeout: 20_000 });
        const response = await navigate().catch(navigate);
        for (const island of await page.locator('astro-island[client="visible"][ssr]').all()) {
          await island.locator(":scope > :not(style, script, template)").first().scrollIntoViewIfNeeded();
        }
        await page.locator("astro-island[ssr]").first().waitFor({ state: "detached", timeout: 10_000 });
        await route.prepare?.(page);
        await page.locator("astro-dev-toolbar").evaluateAll((toolbars) => toolbars.forEach((toolbar) => toolbar.remove()));
        await page.locator('[role="progressbar"]:visible:not([aria-valuenow]), .MuiSkeleton-root:visible').first()
          .waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
        if (route.name === "public-map") {
          await page.locator(".leaflet-marker-icon").first().waitFor({ timeout: 8_000 });
          await page.locator(".leaflet-tile-loaded").first().waitFor({ timeout: 4_000 }).catch(() => {});
        }
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          return document.fonts.ready.then(() => undefined);
        });
        const layout = await page.evaluate(() => ({
          heading: document.querySelector("h1, h2, [role=heading]")?.textContent?.trim() ?? null,
          hasVisibleContent: Boolean(document.body?.innerText.trim()),
          loading: [...document.querySelectorAll('[role="progressbar"], .MuiSkeleton-root')].some((el) => !el.hasAttribute("aria-valuenow") && el.getClientRects().length > 0),
          mapMarkers: document.querySelectorAll(".leaflet-marker-icon").length,
          mapTiles: document.querySelectorAll(".leaflet-tile-loaded").length,
          horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }));
        const screenshot = `${route.name}.png`;
        await page.screenshot({ path: path.join(folder, screenshot), fullPage: true, animations: "disabled" });
        manifest.push({ ...route, screenshot, status: response?.status(), rendered: page.url(), ...layout, pageErrors });
      } catch (error) {
        manifest.push({ ...route, error: String(error), pageErrors });
      } finally {
        page.off("pageerror", recordError);
      }
    }
    await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ device, theme, viewport: devices[device], redirects: [...redirects], manifest }, null, 2));
    const captured = manifest.filter((entry) => "screenshot" in entry).length;
    console.log(`${device}/${theme} ${captured}/${manifest.length} screenshots`);
    return captured === manifest.length && manifest.every((entry) => captureSucceeded(entry, base));
  } finally {
    await Promise.all([anonymous.close(), signedIn.close()]);
  }
}

async function run() {
  const browser = await chromium.launch();
  try {
    const matrix = (Object.keys(devices) as (keyof typeof devices)[])
      .filter((device) => selected(device, process.env.UI_REVIEW_DEVICES))
      .flatMap((device) => themes.filter((theme) => selected(theme, process.env.UI_REVIEW_THEMES))
        .map((theme) => ({ device, theme })));
    if (!matrix.length) throw new Error("No matching device and theme combinations.");
    const results = [];
    for (let index = 0; index < matrix.length; index += 3) {
      results.push(...await Promise.all(matrix.slice(index, index + 3).map(({ device, theme }) => capture(browser, device, theme))));
    }
    process.exitCode = captureExitCode(results);
  } finally {
    await browser.close();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
