import { describe, it, expect } from "vitest";
import { auth } from "~/lib/auth.server";

// Regression: web sessions fell back to Better Auth's 7-day default expiry, so
// users who open the app roughly weekly on iOS Safari kept getting signed out
// between visits. The session must slide over 30 days, renewing at most daily.
describe("web session lifetime", () => {
  it("expires after 30 days and renews at most daily", async () => {
    const ctx = await auth.$context;
    expect(ctx.sessionConfig.expiresIn).toBe(60 * 60 * 24 * 30);
    expect(ctx.sessionConfig.updateAge).toBe(60 * 60 * 24);
  });
});
