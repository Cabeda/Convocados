import { describe, it, expect, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "~/lib/db.server";
import { auth } from "~/lib/auth.server";
import { hashPassword } from "better-auth/crypto";
import { authenticateRequest } from "~/lib/authenticate.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { POST } from "~/pages/api/auth/mobile-native";

// #2324: web "sign out of other devices" / password change deleted Better Auth
// Session rows but left the phone's OAuth tokens alive, so a lost device kept
// rotating its refresh token forever. These tests cover every path through
// that seam: both web revocation endpoints, the password-change flag, failure
// and empty states, and the access-token readers.

const PASSWORD = "old-password-1";
const MOBILE = "convocados-mobile-app";

function ctx(body: unknown) {
  const request = new Request("http://localhost/api/auth/mobile-native", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { request, params: {} } as any;
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthRefreshToken.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  await prisma.oauthClient.upsert({
    where: { clientId: MOBILE },
    create: { id: MOBILE, clientId: MOBILE, clientSecret: "", name: "Mobile", type: "native", redirectUris: "convocados://auth", public: true },
    update: {},
  });
});

async function seedUser(id: string) {
  const user = await prisma.user.create({
    data: { id, name: id, email: `${id}@example.com`, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      id: `${id}-cred`,
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: await hashPassword(PASSWORD),
    },
  });
  return user;
}

async function signIn(email: string) {
  const res = await auth.api.signInEmail({
    body: { email, password: PASSWORD },
    asResponse: true,
  });
  expect(res.status).toBe(200);
  const pair = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("better-auth.session_token="))!
    .split(";")[0];
  const headers = new Headers({ cookie: pair });
  const session = await auth.api.getSession({ headers });
  return { headers, sessionId: session!.session.id };
}

async function seedMobileTokens(userId: string, sessionId: string | null = null) {
  const refresh = randomBytes(32).toString("hex");
  const access = randomBytes(32).toString("hex");
  const row = await prisma.oauthRefreshToken.create({
    data: {
      id: randomUUID(),
      token: refresh,
      userId,
      clientId: MOBILE,
      scopes: "openid write:events manage:players",
      expiresAt: new Date(Date.now() + 30 * 86400_000),
      sessionId,
    },
  });
  await prisma.oauthAccessToken.create({
    data: {
      id: randomUUID(),
      token: access,
      userId,
      clientId: MOBILE,
      scopes: "openid write:events manage:players",
      expiresAt: new Date(Date.now() + 3600_000),
      refreshId: row.id,
      sessionId,
    },
  });
  return { refresh, access, refreshId: row.id };
}

async function refreshStatus(token: string): Promise<number> {
  const res = await POST(ctx({ action: "refresh", refresh_token: token }));
  return res.status;
}

function accessRequest(token: string): Request {
  return new Request("http://localhost:4321/api/me/profile", {
    headers: { authorization: `Bearer ${token}` },
  });
}

describe("web revocation reaches native tokens (#2324)", () => {
  it("revokeOtherSessions kills the lost phone and keeps the acting device's linked token", async () => {
    const user = await seedUser("u-revoke-other");
    const acting = await signIn(user.email);
    await signIn(user.email); // a second web session must be evicted
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);
    const actingTokens = await seedMobileTokens(user.id, acting.sessionId);
    const phone = await seedMobileTokens(user.id, null);

    const res = await auth.api.revokeOtherSessions({ headers: acting.headers, asResponse: true });
    expect(res.status).toBe(200);

    // Lost phone: refresh and its access token are both dead.
    expect(await refreshStatus(phone.refresh)).toBe(401);
    expect((await prisma.oauthRefreshToken.findUnique({ where: { id: phone.refreshId } }))?.revoked).toBeTruthy();
    expect(await authenticateRequest(accessRequest(phone.access))).toBeNull();

    // Acting device: token linked to the surviving session still refreshes,
    // and rotation keeps that link for a later revocation.
    expect(await refreshStatus(actingTokens.refresh)).toBe(200);
    const rotated = await prisma.oauthRefreshToken.findFirst({
      where: { sessionId: acting.sessionId },
    });
    expect(rotated).not.toBeNull();
  });

  it("does not revoke another user's mobile tokens", async () => {
    const actor = await seedUser("u-bystander-actor");
    const other = await seedUser("u-bystander-other");
    const acting = await signIn(actor.email);
    const otherTokens = await seedMobileTokens(other.id);

    const res = await auth.api.revokeOtherSessions({ headers: acting.headers, asResponse: true });
    expect(res.status).toBe(200);
    expect(await refreshStatus(otherTokens.refresh)).toBe(200);
  });

  it("password change with revokeOtherSessions:true revokes refresh and access tokens", async () => {
    const user = await seedUser("u-pw-true");
    const acting = await signIn(user.email);
    const phone = await seedMobileTokens(user.id);

    const res = await auth.api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "new-password-2", revokeOtherSessions: true },
      headers: acting.headers,
      asResponse: true,
    });
    expect(res.status).toBe(200);
    expect(await refreshStatus(phone.refresh)).toBe(401);
    expect(await authenticateRequest(accessRequest(phone.access))).toBeNull();
  });

  it("password change with revokeOtherSessions:false keeps the phone working", async () => {
    const user = await seedUser("u-pw-false");
    const acting = await signIn(user.email);
    const phone = await seedMobileTokens(user.id);

    const res = await auth.api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "new-password-2", revokeOtherSessions: false },
      headers: acting.headers,
      asResponse: true,
    });
    expect(res.status).toBe(200);
    expect(await refreshStatus(phone.refresh)).toBe(200);
  });

  it("a failed password change does not revoke anything", async () => {
    const user = await seedUser("u-pw-wrong");
    const acting = await signIn(user.email);
    const phone = await seedMobileTokens(user.id);

    const res = await auth.api.changePassword({
      body: { currentPassword: "wrong-password", newPassword: "new-password-2", revokeOtherSessions: true },
      headers: acting.headers,
      asResponse: true,
    });
    expect(res.status).toBe(400);
    expect(await refreshStatus(phone.refresh)).toBe(200);
  });

  it("revokeSessions (sign out everywhere) revokes session-linked tokens too", async () => {
    const user = await seedUser("u-everywhere");
    const acting = await signIn(user.email);
    const linked = await seedMobileTokens(user.id, acting.sessionId);
    const phone = await seedMobileTokens(user.id);

    const res = await auth.api.revokeSessions({ headers: acting.headers, asResponse: true });
    expect(res.status).toBe(200);
    expect(await refreshStatus(linked.refresh)).toBe(401);
    expect(await refreshStatus(phone.refresh)).toBe(401);
  });

  it("is a no-op when the user has no native tokens", async () => {
    const user = await seedUser("u-empty");
    const acting = await signIn(user.email);
    const res = await auth.api.revokeOtherSessions({ headers: acting.headers, asResponse: true });
    expect(res.status).toBe(200);
    expect(await prisma.oauthRefreshToken.count()).toBe(0);
  });

  it("does not revoke an in-flight one-time mobile sign-in code", async () => {
    const user = await seedUser("u-code");
    const acting = await signIn(user.email);
    await prisma.oauthAccessToken.create({
      data: {
        id: "mcode_pending",
        token: "mcode_pending",
        userId: user.id,
        clientId: MOBILE,
        scopes: "_onetime_code",
        expiresAt: new Date(Date.now() + 300_000),
      },
    });

    const res = await auth.api.revokeOtherSessions({ headers: acting.headers, asResponse: true });
    expect(res.status).toBe(200);
    const code = await prisma.oauthAccessToken.findUnique({ where: { id: "mcode_pending" } });
    expect(code?.revoked).toBeNull();
  });
});
