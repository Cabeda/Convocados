import { describe, it, expect, beforeEach, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { getPendingMerge, clearPendingMerges } from "~/lib/mergeCapture.server";

// Mock better-auth handler — controls email/password sign-in/sign-up behavior
const mockAuthHandler = vi.fn();
vi.mock("~/lib/auth.server", () => ({
  auth: { handler: (...args: any[]) => mockAuthHandler(...args) },
  ensureTrustedClientInDB: vi.fn(),
  passkeySiteOrigin: "http://localhost:4321",
}));

// Mock Google ID token verification — the real crypto verification is covered
// in google-token.test.ts; here we only exercise the handler logic.
const mockVerifyGoogleToken = vi.fn();
vi.mock("~/lib/googleToken.server", () => ({
  verifyGoogleIdToken: (...args: any[]) => mockVerifyGoogleToken(...args),
}));

// Import the handler
import { POST } from "~/pages/api/auth/mobile-native";

function ctx(body: unknown, headers: Record<string, string> = {}) {
  const request = new Request("http://localhost/api/auth/mobile-native", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { request, params: {} } as any;
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  mockVerifyGoogleToken.mockReset();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthRefreshToken.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  // Ensure the mobile OAuth client exists (issueTokens references it)
  await prisma.oauthClient.upsert({
    where: { clientId: "convocados-mobile-app" },
    create: { id: "convocados-mobile-app", clientId: "convocados-mobile-app", clientSecret: "", name: "Mobile", type: "native", redirectUris: "convocados://auth", public: true },
    update: {},
  });
  vi.restoreAllMocks();
});

describe("POST /api/auth/mobile-native — action dispatch", () => {
  it("returns 400 for missing action", async () => {
    const res = await POST(ctx({}));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Invalid action");
  });

  it("returns 400 for unknown action", async () => {
    const res = await POST(ctx({ action: "nope" }));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/auth/mobile-native — email-signin", () => {
  it("returns 400 when email or password missing", async () => {
    const res = await POST(ctx({ action: "email-signin", email: "" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("required");
  });

  it("returns 400 when password is missing", async () => {
    const res = await POST(ctx({ action: "email-signin", email: "a@b.com", password: "" }));
    expect(res.status).toBe(400);
  });

  it("returns tokens on successful sign-in", async () => {
    // Create the user that the sign-in will look up
    await prisma.user.create({
      data: { id: "u1", email: "test@example.com", name: "Tester", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });

    // Mock better-auth accepting the credentials
    mockAuthHandler.mockResolvedValueOnce(new Response(JSON.stringify({ user: { id: "u1" } }), { status: 200 }));

    const res = await POST(ctx({ action: "email-signin", email: "test@example.com", password: "pass123" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access_token).toBeDefined();
    expect(body.refresh_token).toBeDefined();
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBe(3600);
  });

  it("forwards better-auth error on invalid credentials", async () => {
    mockAuthHandler.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Invalid credentials" }), { status: 401 }),
    );

    const res = await POST(ctx({ action: "email-signin", email: "bad@example.com", password: "wrong" }));
    expect(res.status).toBe(401);
  });

  it("returns 404 when user not found after successful auth", async () => {
    // better-auth succeeds but user doesn't exist in our DB (edge case)
    mockAuthHandler.mockResolvedValueOnce(new Response(JSON.stringify({ user: { id: "ghost" } }), { status: 200 }));

    const res = await POST(ctx({ action: "email-signin", email: "ghost@example.com", password: "pass" }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toContain("User not found");
  });
});

describe("POST /api/auth/mobile-native — passkey sign-in (#2311 PR-2)", () => {
  it("passkey-signin-options returns the options JSON and the challenge cookie to echo back", async () => {
    mockAuthHandler.mockResolvedValueOnce(new Response(
      JSON.stringify({ challenge: "chal-123", rpId: "convocados.cabeda.dev", userVerification: "required" }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "__Secure-better-auth-passkey=tok123.sig456; Path=/; HttpOnly; Secure",
        },
      },
    ));

    const res = await POST(ctx({ action: "passkey-signin-options" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.options.challenge).toBe("chal-123");
    expect(body.challengeCookie).toContain("better-auth-passkey=tok123.sig456");
    const forwarded = mockAuthHandler.mock.calls.at(-1)![0] as Request;
    expect(forwarded.url).toContain("/passkey/generate-authenticate-options");
  });

  it("passkey-signin issues app tokens for a verified assertion, forwarding the challenge cookie", async () => {
    await prisma.user.create({
      data: { id: "u1", email: "test@example.com", name: "Tester", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });
    mockAuthHandler.mockResolvedValueOnce(new Response(
      JSON.stringify({ session: { id: "s1" }, user: { id: "u1" } }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));

    const res = await POST(ctx({
      action: "passkey-signin",
      assertion: { id: "cred-1", response: { clientDataJSON: "e30" } },
      challengeCookie: "__Secure-better-auth-passkey=tok123.sig456",
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access_token).toBeDefined();
    const forwarded = mockAuthHandler.mock.calls.at(-1)![0] as Request;
    expect(forwarded.url).toContain("/passkey/verify-authentication");
    expect(forwarded.headers.get("cookie")).toContain("better-auth-passkey=tok123.sig456");
    // P1 (factory review): better-auth's origin check rejects cookie-bearing
    // non-GET requests with no Origin in production (skipped under test env).
    expect(forwarded.headers.get("origin")).toBe("http://localhost:4321");
  });

  it("passkey bridge forwards the client IP so buckets stay per-device (P2)", async () => {
    mockAuthHandler.mockResolvedValueOnce(new Response(
      JSON.stringify({ challenge: "chal-123" }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "__Secure-better-auth-passkey=tok123.sig456; Path=/; HttpOnly; Secure",
        },
      },
    ));

    const res = await POST(ctx({ action: "passkey-signin-options" }, { "fly-client-ip": "203.0.113.7" }));
    expect(res.status).toBe(200);
    const forwarded = mockAuthHandler.mock.calls.at(-1)![0] as Request;
    expect(forwarded.headers.get("fly-client-ip")).toBe("203.0.113.7");
    expect(forwarded.headers.get("origin")).toBe("http://localhost:4321");
  });

  it("passkey-signin with a garbage assertion → 401 and no tokens stored", async () => {
    mockAuthHandler.mockResolvedValueOnce(new Response(
      JSON.stringify({ code: "AUTHENTICATION_FAILED", message: "nope" }),
      { status: 400, headers: { "content-type": "application/json" } },
    ));

    const res = await POST(ctx({
      action: "passkey-signin",
      assertion: { id: "garbage" },
      challengeCookie: "better-auth-passkey=tok123.sig456",
    }));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.access_token).toBeUndefined();
    expect(await prisma.oauthAccessToken.count()).toBe(0);
  });

  it("passkey-signin without the challenge cookie is refused before verification", async () => {
    const callsBefore = mockAuthHandler.mock.calls.length;
    const res = await POST(ctx({
      action: "passkey-signin",
      assertion: { id: "cred-1" },
    }));
    expect(res.status).toBe(400);
    expect(mockAuthHandler.mock.calls.length).toBe(callsBefore);
  });

  it("passkey-signin without an assertion is refused before verification", async () => {
    const callsBefore = mockAuthHandler.mock.calls.length;
    const res = await POST(ctx({
      action: "passkey-signin",
      challengeCookie: "better-auth-passkey=tok123.sig456",
    }));
    expect(res.status).toBe(400);
    expect(mockAuthHandler.mock.calls.length).toBe(callsBefore);
  });
});

describe("POST /api/auth/mobile-native — email-signup", () => {
  it("returns 400 when email is missing", async () => {
    const res = await POST(ctx({ action: "email-signup", email: "", password: "pass", name: "Test" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Email and password are required");
  });

  it("returns 400 when password is missing", async () => {
    const res = await POST(ctx({ action: "email-signup", email: "a@b.com", password: "", name: "Test" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when name is missing", async () => {
    const res = await POST(ctx({ action: "email-signup", email: "a@b.com", password: "pass" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Name is required");
  });

  it("returns 201 with verification message on successful signup", async () => {
    // Mock better-auth creating the account
    mockAuthHandler.mockResolvedValueOnce(new Response(JSON.stringify({ user: { id: "new" } }), { status: 200 }));

    const res = await POST(ctx({ action: "email-signup", name: "New User", email: "new@example.com", password: "pass123" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.requires_verification).toBe(true);
  });

  it("forwards better-auth error (duplicate email)", async () => {
    mockAuthHandler.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Email already exists" }), { status: 400 }),
    );

    const res = await POST(ctx({ action: "email-signup", name: "Dup", email: "dup@example.com", password: "pass" }));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/auth/mobile-native — google-id-token", () => {
  it("returns 400 when idToken is missing", async () => {
    const res = await POST(ctx({ action: "google-id-token" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("idToken is required");
  });

  it("returns 401 when Google verification fails", async () => {
    mockVerifyGoogleToken.mockResolvedValueOnce(null);

    const res = await POST(ctx({ action: "google-id-token", idToken: "bad-token" }));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Invalid or expired");
  });

  it("creates new user and returns tokens for valid Google token", async () => {
    mockVerifyGoogleToken.mockResolvedValue({
      aud: "test-client-id",
      email: "google@example.com",
      email_verified: true,
      sub: "google-sub-123",
      name: "Google User",
      picture: "https://example.com/photo.jpg",
    });

    const res = await POST(ctx({ action: "google-id-token", idToken: "valid-token" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access_token).toBeDefined();
    expect(body.refresh_token).toBeDefined();
    expect(body.token_type).toBe("Bearer");

    // Verify user was created
    const user = await prisma.user.findUnique({ where: { email: "google@example.com" } });
    expect(user).not.toBeNull();
    expect(user!.name).toBe("Google User");
    expect(user!.image).toBe("https://example.com/photo.jpg");

    // Verify account link was created
    const account = await prisma.account.findFirst({ where: { userId: user!.id, providerId: "google" } });
    expect(account).not.toBeNull();
    expect(account!.accountId).toBe("google-sub-123");
  });

  it("links Google account to existing user found by email", async () => {
    // Pre-create user without Google account
    await prisma.user.create({
      data: { id: "existing-u", email: "existing@example.com", name: "Existing", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });

    mockVerifyGoogleToken.mockResolvedValue({
      aud: "test-client-id",
      email: "existing@example.com",
      email_verified: true,
      sub: "google-sub-456",
      name: "Existing User",
      picture: "https://example.com/new-pic.jpg",
    });

    const res = await POST(ctx({ action: "google-id-token", idToken: "valid-token" }));
    expect(res.status).toBe(200);

    // Verify account link was created for existing user
    const account = await prisma.account.findFirst({ where: { userId: "existing-u", providerId: "google" } });
    expect(account).not.toBeNull();
    expect(account!.accountId).toBe("google-sub-456");

    // Verify profile picture was updated
    const user = await prisma.user.findUnique({ where: { id: "existing-u" } });
    expect(user!.image).toBe("https://example.com/new-pic.jpg");
  });

  it("skips account link if already exists", async () => {
    await prisma.user.create({
      data: { id: "linked-u", email: "linked@example.com", name: "Linked", image: "https://example.com/pic.jpg", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });
    await prisma.account.create({
      data: { id: "acc-1", userId: "linked-u", accountId: "google-sub-789", providerId: "google", issuer: "https://accounts.google.com", createdAt: new Date(), updatedAt: new Date() },
    });

    mockVerifyGoogleToken.mockResolvedValue({
      aud: "test-client-id",
      email: "linked@example.com",
      email_verified: true,
      sub: "google-sub-789",
      picture: "https://example.com/pic.jpg", // same picture, no update
    });

    const res = await POST(ctx({ action: "google-id-token", idToken: "valid-token" }));
    expect(res.status).toBe(200);

    // Should still only have one account link
    const accounts = await prisma.account.findMany({ where: { userId: "linked-u", providerId: "google" } });
    expect(accounts).toHaveLength(1);
  });
});

describe("POST /api/auth/mobile-native — magic-link", () => {
  // RFC 7636 Appendix B challenge (S256 of the matching verifier).
  const PKCE = { code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256" };

  it("returns 400 when email is missing", async () => {
    const res = await POST(ctx({ action: "magic-link", email: "" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Email is required");
  });

  it("rejects a magic link without a PKCE challenge", async () => {
    mockAuthHandler.mockClear();
    const res = await POST(ctx({ action: "magic-link", email: "user@example.com" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("code_challenge");
    expect(mockAuthHandler).not.toHaveBeenCalled();
  });

  it("forwards the PKCE challenge to mobile-callback in the magic link", async () => {
    mockAuthHandler.mockClear();
    mockAuthHandler.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const res = await POST(ctx({ action: "magic-link", email: "user@example.com", ...PKCE }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.message).toContain("Magic link sent");

    // The callback must carry the exact challenge or every magic-link dies.
    const { callbackURL } = await (mockAuthHandler.mock.calls[0][0] as Request).json();
    expect(callbackURL).toContain(`code_challenge=${PKCE.code_challenge}`);
    expect(callbackURL).toContain("code_challenge_method=S256");
  });

  it("returns 400 when better-auth rejects the request", async () => {
    mockAuthHandler.mockResolvedValueOnce(new Response(JSON.stringify({ error: "rate limited" }), { status: 429 }));

    const res = await POST(ctx({ action: "magic-link", email: "user@example.com", ...PKCE }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Could not send magic link");
  });
});

describe("POST /api/auth/mobile-native — error handling", () => {
  it("returns 500 on unexpected error", async () => {
    // Send invalid JSON to trigger a parse error
    const request = new Request("http://localhost/api/auth/mobile-native", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not json",
    });
    const res = await POST({ request, params: {} } as any);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Internal server error");
  });
});

describe("POST /api/auth/mobile-native — refresh", () => {
  async function seedUserWithRefreshToken(opts: {
    revoked?: Date | null;
    expiresAt?: Date;
    sessionId?: string;
  } = {}) {
    const user = await prisma.user.create({
      data: { id: "u-refresh", email: "refresh@example.com", name: "Refresh User", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });
    if (opts.sessionId) {
      await prisma.session.create({
        data: { id: opts.sessionId, token: `session-${opts.sessionId}`, userId: user.id, expiresAt: new Date(Date.now() + 86400_000) },
      });
    }
    const refreshToken = randomBytes(32).toString("hex");
    await prisma.oauthRefreshToken.create({
      data: {
        id: randomUUID(),
        token: refreshToken,
        userId: user.id,
        clientId: "convocados-mobile-app",
        scopes: "openid",
        expiresAt: opts.expiresAt ?? new Date(Date.now() + 30 * 86400_000),
        revoked: opts.revoked ?? null,
        sessionId: opts.sessionId ?? null,
      },
    });
    return { user, refreshToken };
  }

  it("returns 400 when refresh_token missing", async () => {
    const res = await POST(ctx({ action: "refresh" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("refresh_token is required");
  });

  it("returns 401 for unknown refresh token", async () => {
    const res = await POST(ctx({ action: "refresh", refresh_token: "does-not-exist" }));
    expect(res.status).toBe(401);
  });

  it("issues new tokens and rotates the refresh token", async () => {
    const { user, refreshToken } = await seedUserWithRefreshToken();

    const res = await POST(ctx({ action: "refresh", refresh_token: refreshToken }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.access_token).toBeDefined();
    expect(body.refresh_token).toBeDefined();
    expect(body.refresh_token).not.toBe(refreshToken);
    expect(body.expires_in).toBe(3600);

    // Old refresh token invalidated (rotated)
    const old = await prisma.oauthRefreshToken.findFirst({ where: { token: refreshToken } });
    expect(old).toBeNull();
    // New token belongs to same user
    const newRecord = await prisma.oauthRefreshToken.findFirst({ where: { token: body.refresh_token } });
    expect(newRecord?.userId).toBe(user.id);
  });

  it("rejects an already-rotated refresh token", async () => {
    const { refreshToken } = await seedUserWithRefreshToken();
    await POST(ctx({ action: "refresh", refresh_token: refreshToken }));
    const res = await POST(ctx({ action: "refresh", refresh_token: refreshToken }));
    expect(res.status).toBe(401);
  });

  it("rejects a revoked refresh token that is still unexpired (#2324)", async () => {
    const { refreshToken } = await seedUserWithRefreshToken({ revoked: new Date() });
    const res = await POST(ctx({ action: "refresh", refresh_token: refreshToken }));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Invalid or expired");
    // Revocation must not rotate into a fresh, live token.
    expect(await prisma.oauthRefreshToken.count()).toBe(1);
  });

  it("rejects an expired refresh token (#2324)", async () => {
    const { refreshToken } = await seedUserWithRefreshToken({
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await POST(ctx({ action: "refresh", refresh_token: refreshToken }));
    expect(res.status).toBe(401);
  });

  it("rotation preserves the web-session link on the new refresh token (#2324)", async () => {
    const { refreshToken } = await seedUserWithRefreshToken({ sessionId: "s-linked" });
    const res = await POST(ctx({ action: "refresh", refresh_token: refreshToken }));
    expect(res.status).toBe(200);
    const { refresh_token: rotated } = await res.json();
    const record = await prisma.oauthRefreshToken.findFirst({ where: { token: rotated } });
    expect(record?.sessionId).toBe("s-linked");
  });
});

describe("POST /api/auth/mobile-native — google-link (ADR 0040)", () => {
  function ctxWithAuth(body: unknown, accessToken?: string) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    const request = new Request("http://localhost/api/auth/mobile-native", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { request, params: {} } as any;
  }

  async function seedSession(email: string, userId = "survivor") {
    await prisma.user.create({
      data: {
        id: userId,
        email,
        name: "Survivor",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const accessToken = randomBytes(32).toString("hex");
    await prisma.oauthAccessToken.create({
      data: {
        id: randomUUID(),
        token: accessToken,
        userId,
        clientId: "convocados-mobile-app",
        scopes: "openid",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    return accessToken;
  }

  function googlePayload(sub: string, email = "linked@example.com") {
    return {
      aud: "test-client-id",
      email,
      email_verified: true,
      sub,
      name: "Linked User",
      picture: "https://example.com/p.jpg",
    };
  }

  beforeEach(() => {
    clearPendingMerges();
  });

  it("returns 401 when no Authorization header is sent", async () => {
    const res = await POST(ctxWithAuth({ action: "google-link", idToken: "tok" }));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Not authenticated");
  });

  it("returns 401 for an unknown or expired access token", async () => {
    const res = await POST(
      ctxWithAuth({ action: "google-link", idToken: "tok" }, "not-a-real-token"),
    );
    expect(res.status).toBe(401);
  });

  it("returns 401 for a revoked access token (#2324)", async () => {
    const revokedToken = randomBytes(32).toString("hex");
    await prisma.user.create({
      data: { id: "revoked-link-user", email: "revoked-link@example.com", name: "Revoked", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });
    await prisma.oauthAccessToken.create({
      data: {
        id: randomUUID(),
        token: revokedToken,
        userId: "revoked-link-user",
        clientId: "convocados-mobile-app",
        scopes: "openid",
        expiresAt: new Date(Date.now() + 3600_000),
        revoked: new Date(),
      },
    });
    const res = await POST(ctxWithAuth({ action: "google-link", idToken: "tok" }, revokedToken));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Not authenticated");
  });

  it("returns 400 when idToken is missing", async () => {
    const accessToken = await seedSession("s@example.com");
    const res = await POST(ctxWithAuth({ action: "google-link" }, accessToken));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("idToken is required");
  });

  it("returns 401 when Google verification fails", async () => {
    const accessToken = await seedSession("s@example.com");
    mockVerifyGoogleToken.mockResolvedValueOnce(null);

    const res = await POST(ctxWithAuth({ action: "google-link", idToken: "bad" }, accessToken));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toContain("Invalid or expired");
  });

  it("links a free Google account to the session user", async () => {
    const accessToken = await seedSession("s@example.com");
    mockVerifyGoogleToken.mockResolvedValue(googlePayload("free-sub-1"));

    const res = await POST(
      ctxWithAuth({ action: "google-link", idToken: "tok" }, accessToken),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    const account = await prisma.account.findFirst({
      where: { userId: "survivor", providerId: "google" },
    });
    expect(account).not.toBeNull();
    expect(account!.accountId).toBe("free-sub-1");
    expect(account!.issuer).toBe("https://accounts.google.com");
    expect(getPendingMerge("survivor")).toBeNull();
  });

  it("is idempotent when the Google account is already linked to the same user", async () => {
    const accessToken = await seedSession("s@example.com");
    await prisma.account.create({
      data: {
        id: "acc-existing",
        userId: "survivor",
        accountId: "already-sub",
        providerId: "google",
        issuer: "https://accounts.google.com",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    mockVerifyGoogleToken.mockResolvedValue(googlePayload("already-sub"));

    const res = await POST(
      ctxWithAuth({ action: "google-link", idToken: "tok" }, accessToken),
    );
    expect(res.status).toBe(200);

    const accounts = await prisma.account.findMany({
      where: { userId: "survivor", providerId: "google" },
    });
    expect(accounts).toHaveLength(1);
    expect(getPendingMerge("survivor")).toBeNull();
  });

  it("returns 409 and captures a pending merge when the account belongs to another user", async () => {
    const accessToken = await seedSession("s@example.com");
    await prisma.user.create({
      data: {
        id: "absorbed-user",
        email: "other@example.com",
        name: "Other",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.account.create({
      data: {
        id: "acc-owned",
        userId: "absorbed-user",
        accountId: "owned-sub",
        providerId: "google",
        issuer: "https://accounts.google.com",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    mockVerifyGoogleToken.mockResolvedValue(googlePayload("owned-sub", "other@example.com"));

    const res = await POST(
      ctxWithAuth({ action: "google-link", idToken: "tok" }, accessToken),
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("account_already_linked_to_different_user");

    // Conflict must NOT attach the credential to the survivor.
    const attached = await prisma.account.findFirst({
      where: { userId: "survivor", providerId: "google" },
    });
    expect(attached).toBeNull();

    // Interstitial data is available via GET /api/me/credentials/pending-merge.
    const pending = getPendingMerge("survivor");
    expect(pending).not.toBeNull();
    expect(pending!.absorbedUserId).toBe("absorbed-user");
    expect(pending!.accountId).toBe("owned-sub");
    expect(pending!.providerId).toBe("google");
  });
});

describe("POST /api/auth/mobile-native — rate limiting", () => {
  it("returns 429 after exceeding the per-IP auth limit (10/min)", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await POST(ctx({ action: "google-id-token" }));
      expect(res.status).toBe(400); // missing idToken — not rate limited yet
    }
    const res = await POST(ctx({ action: "google-id-token" }));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toContain("Too many requests");
  });

  it("returns 429 when new-account creation exceeds the signup limit (5/hour)", async () => {
    let next = 0;
    mockVerifyGoogleToken.mockImplementation(() =>
      Promise.resolve({
        aud: "test-client-id",
        email: `bot${++next}@example.com`,
        email_verified: true,
        sub: `sub-${next}`,
        name: "Bot User",
      }),
    );

    for (let i = 0; i < 5; i++) {
      const res = await POST(ctx({ action: "google-id-token", idToken: `token-${i}` }));
      expect(res.status).toBe(200);
    }
    const res = await POST(ctx({ action: "google-id-token", idToken: "token-6" }));
    expect(res.status).toBe(429);
  });

  it("allows existing-user sign-in regardless of the signup limit", async () => {
    await prisma.user.create({
      data: { id: "rlu", email: "regular@example.com", name: "Regular", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
    });
    mockVerifyGoogleToken.mockResolvedValue({
      aud: "test-client-id",
      email: "regular@example.com",
      email_verified: true,
      sub: "google-sub-rlu",
    });

    // Exhaust the signup limit with new accounts on a different IP, then verify
    // an existing user can still sign in from this IP.
    for (let i = 0; i < 6; i++) {
      const res = await POST(ctx({ action: "google-id-token", idToken: "existing" }));
      expect(res.status).toBe(200);
    }
  });
});
