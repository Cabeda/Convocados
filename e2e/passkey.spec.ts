import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { execSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, "../e2e-test.db");

let ipCounter = Math.floor(Math.random() * 60_000);
const uniqueIp = () => { ipCounter++; return `10.77.${Math.floor(ipCounter / 256) % 256}.${ipCounter % 256}`; };

/** Signed-in browser session (cookie on the page context), password path. */
async function signIn(page: Page, name: string): Promise<{ ctx: APIRequestContext; email: string }> {
  const ip = uniqueIp();
  await page.context().setExtraHTTPHeaders({ "X-Forwarded-For": uniqueIp() });
  const ctx = page.context().request;
  const email = `e2e-passkey-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.com`;
  await ctx.post("/api/auth/sign-up/email", { data: { email, password: "TestPassword123!", name }, headers: { "X-Forwarded-For": ip } });
  execSync(`sqlite3 "${DB_PATH}" "UPDATE User SET emailVerified = 1 WHERE email = '${email}'"`, { stdio: "pipe" });
  const res = await ctx.post("/api/auth/sign-in/email", { data: { email, password: "TestPassword123!" }, headers: { "X-Forwarded-For": ip } });
  expect(res.status()).toBe(200);
  return { ctx, email };
}

function passkeyRows(email: string): number {
  const out = execSync(
    `sqlite3 "${DB_PATH}" "SELECT COUNT(*) FROM Passkey p JOIN User u ON u.id = p.userId WHERE u.email = '${email}'"`,
    { encoding: "utf8" },
  ).trim();
  return Number(out);
}

async function sessionUserId(ctx: APIRequestContext): Promise<string | null> {
  const res = await ctx.get("/api/auth/get-session");
  const body = (await res.json().catch(() => null)) as { user?: { id: string } } | null;
  return body?.user?.id ?? null;
}

// The ceremony needs a virtual authenticator (CTAP2, resident key, UV):
// Chrome's CDP WebAuthn emulation is the same one the plugin docs point at.
test.describe("Passkey sign-in (#2311)", () => {
  test("register on profile, then sign in by button and by conditional UI", async ({ page }) => {
    test.setTimeout(90_000);
    const { ctx, email } = await signIn(page, "Passkey Owner");
    const userId = await sessionUserId(ctx);
    expect(userId).toBeTruthy();

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        automatedUpdating: false,
        hasUserVerification: true,
        isUserVerified: true,
        supportsLargeBlob: false,
        automaticPresenceSimulation: true,
      },
    });

    // Register from the profile credentials area. Success is the DB row,
    // not the snackbar (auto-hides after 3s — a flake source under CI load).
    await page.goto(`/users/${userId}`);
    await page.getByRole("button", { name: /add a passkey/i }).click();
    await expect.poll(() => passkeyRows(email), { timeout: 30_000 }).toBe(1);

    // Sign out (from the page, like the real client), then sign in with
    // the passkey button → callbackURL honoured.
    const signOut = async () => {
      // The autofill success path navigates the page; the session poll can
      // pass while that navigation is still in flight, destroying the
      // evaluate context. Wait for load, and retry once if it still races.
      const doFetch = () =>
        page.evaluate(async () => {
          const r = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
          return r.status;
        });
      let status: number;
      try {
        status = await doFetch();
      } catch {
        await page.waitForLoadState("load");
        status = await doFetch();
      }
      expect(status).toBe(200);
      expect(await sessionUserId(ctx)).toBeNull();
    };

    // Conditional UI: autofill signs in on page load, no click needed.
    await signOut();
    await page.goto("/auth/signin?callbackURL=/dashboard");
    await expect.poll(async () => sessionUserId(ctx), { timeout: 15_000 }).toBe(userId);

    // Button: with conditional mediation stubbed off, the click is the
    // only path — and success must honour callbackURL.
    await signOut();
    await page.addInitScript(() => {
      (window as any).PublicKeyCredential.isConditionalMediationAvailable = async () => false;
    });
    await page.goto("/auth/signin?callbackURL=/dashboard");
    await page.getByTestId("passkey-signin").click();
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
    await expect.poll(async () => sessionUserId(ctx), { timeout: 10_000 }).toBe(userId);
  });
});
