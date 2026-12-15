import { describe, it, expect, beforeEach } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "~/lib/db.server";
import { auth } from "~/lib/auth.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { hashPassword } from "better-auth/crypto";
import { POST } from "~/pages/api/auth/mobile-native";

// #2324: native (:app / :wear) tokens are OAuth rows, not Session rows, so
// web revocation ("sign out of other devices", password change) used to
// leave a lost phone refreshing forever. These tests drive the real web
// endpoints and then assert through the real native refresh endpoint.
const PASSWORD = "old-password-1";
const MOBILE_CLIENT_ID = "convocados-mobile-app";

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthRefreshToken.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  await prisma.oauthClient.upsert({
    where: { clientId: MOBILE_CLIENT_ID },
    create: { id: MOBILE_CLIENT_ID, clientId: MOBILE_CLIENT_ID, clientSecret: "", name: "Mobile", type: "native", redirectUris: "convocados://auth", public: true },
    update: {},
  });
});

async function seedUser(id: string) {
  const user = await prisma.user.create({
    data: { id, name: "Native Revoker", email: `${id}@example.com`, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      id: `${id}-acc`,
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: await hashPassword(PASSWORD),
    },
  });
  return user;
}

async function signIn(email: string): Promise<Headers> {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  expect(res.status).toBe(200);
  const pair = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("better-auth.session_token="))
    ?.split(";")[0];
  expect(pair).toBeTruthy();
  return new Headers({ cookie: pair! });
}

/** Seed a native token pair exactly as issued today: no session link. */
async function seedNativeToken(userId: string, opts: { sessionId?: string | null } = {}) {
  const refreshToken = randomBytes(32).toString("hex");
  const accessToken = randomBytes(32).toString("hex");
  const refresh = await prisma.oauthRefreshToken.create({
    data: {
      id: randomUUID(),
      token: refreshToken,
      userId,
      clientId: MOBILE_CLIENT_ID,
      sessionId: opts.sessionId ?? null,
      scopes: "openid profile email offline_access read:events write:events manage:players",
      expiresAt: new Date(Date.now() + 30 * 86400_000),
    },
  });
  await prisma.oauthAccessToken.create({
    data: {
      id: randomUUID(),
      token: accessToken,
      userId,
      clientId: MOBILE_CLIENT_ID,
      sessionId: opts.sessionId ?? null,
      refreshId: refresh.id,
      scopes: "openid profile email offline_access read:events write:events manage:players",
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return { refreshToken, accessToken };
}

function refresh(refreshToken: string) {
  const request = new Request("http://localhost/api/auth/mobile-native", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "refresh", refresh_token: refreshToken }),
  });
  return POST({ request, params: {} } as unknown as Parameters<typeof POST>[0]);
}

function bearerRequest(accessToken: string) {
  return new Request("http://localhost/api/events", {
    headers: { authorization: `Bearer ${accessToken}` },
  });
}

describe("web revocation reaches native mobile tokens (#2324)", () => {
  it("revokeOtherSessions revokes native tokens, keeps the acting device's linked token", async () => {
    const user = await seedUser("u-native-revoke-other");
    const acting = await signIn(user.email);
    const actingSession = await prisma.session.findFirst({ where: { userId: user.id } });
    expect(actingSession).toBeTruthy();

    const lostPhone = await seedNativeToken(user.id);
    const actingDevice = await seedNativeToken(user.id, { sessionId: actingSession!.id });
    const bystander = await seedUser("u-native-bystander");
    const bystanderToken = await seedNativeToken(bystander.id);

    // The lost phone's access token authenticates before revocation.
    expect((await authenticateRequest(bearerRequest(lostPhone.accessToken)))?.userId).toBe(user.id);

    await signIn(user.email); // a second browser session to revoke

    const res = await auth.api.revokeOtherSessions({ headers: acting, asResponse: true });
    expect(res.status).toBe(200);

    // Lost phone: refresh rejected, access token dead immediately, rows gone.
    expect((await refresh(lostPhone.refreshToken)).status).toBe(401);
    expect(await authenticateRequest(bearerRequest(lostPhone.accessToken))).toBeNull();
    expect(await prisma.oauthRefreshToken.findFirst({ where: { token: lostPhone.refreshToken } })).toBeNull();
    expect(await prisma.oauthAccessToken.findFirst({ where: { token: lostPhone.accessToken } })).toBeNull();

    // Acting device: a token linked to the acting session still refreshes,
    // and rotation keeps the link.
    const actingRefresh = await refresh(actingDevice.refreshToken);
    expect(actingRefresh.status).toBe(200);
    const rotated = await actingRefresh.json();
    const rotatedRow = await prisma.oauthRefreshToken.findFirst({ where: { token: rotated.refresh_token } });
    expect(rotatedRow?.sessionId).toBe(actingSession!.id);

    // Another user's native token is untouched, and the acting web
    // session itself survives.
    expect((await refresh(bystanderToken.refreshToken)).status).toBe(200);
    expect(await auth.api.getSession({ headers: acting })).not.toBeNull();
  });

  it("password change with revokeOtherSessions:true revokes native tokens", async () => {
    const user = await seedUser("u-native-pw-change");
    const acting = await signIn(user.email);
    const actingSession = await prisma.session.findFirst({ where: { userId: user.id } });
    expect(actingSession).toBeTruthy();

    const lostPhone = await seedNativeToken(user.id);
    const actingDevice = await seedNativeToken(user.id, { sessionId: actingSession!.id });
    await signIn(user.email);

    const res = await auth.api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "new-password-2", revokeOtherSessions: true },
      headers: acting,
      asResponse: true,
    });
    expect(res.status).toBe(200);

    expect((await refresh(lostPhone.refreshToken)).status).toBe(401);
    // Password change rotates the acting session out, so even the linked
    // token belonged to a pre-change sign-in and is revoked.
    expect((await refresh(actingDevice.refreshToken)).status).toBe(401);

    // Control: the acting device's fresh web session works.
    const freshPair = res.headers
      .getSetCookie()
      .find((c) => c.startsWith("better-auth.session_token="))
      ?.split(";")[0];
    expect(freshPair).toBeTruthy();
    expect(await auth.api.getSession({ headers: new Headers({ cookie: freshPair! }) })).not.toBeNull();
  });

  it("password change with revokeOtherSessions:false keeps native tokens (why the flag matters)", async () => {
    const user = await seedUser("u-native-pw-keep");
    const acting = await signIn(user.email);
    const phone = await seedNativeToken(user.id);

    const res = await auth.api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "new-password-2", revokeOtherSessions: false },
      headers: acting,
      asResponse: true,
    });
    expect(res.status).toBe(200);
    expect((await refresh(phone.refreshToken)).status).toBe(200);
  });

  it("a failed password change (wrong current password) does not revoke native tokens", async () => {
    const user = await seedUser("u-native-pw-fail");
    const acting = await signIn(user.email);
    const phone = await seedNativeToken(user.id);

    const res = await auth.api.changePassword({
      body: { currentPassword: "wrong-password-1", newPassword: "new-password-2", revokeOtherSessions: true },
      headers: acting,
      asResponse: true,
    });
    expect(res.status).toBe(400);
    expect((await refresh(phone.refreshToken)).status).toBe(200);
  });

  it("revokeSessions (sign out everywhere) revokes native tokens", async () => {
    const user = await seedUser("u-native-revoke-all");
    const acting = await signIn(user.email);
    const phone = await seedNativeToken(user.id);

    const res = await auth.api.revokeSessions({ headers: acting, asResponse: true });
    expect(res.status).toBe(200);
    expect((await refresh(phone.refreshToken)).status).toBe(401);
  });
});
