import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { prisma } from "~/lib/db.server";

const mockGetSession = vi.fn();
vi.mock("~/lib/auth.server", () => ({
  auth: { api: { getSession: (...args: unknown[]) => mockGetSession(...args) } },
}));

import { GET, POST } from "~/pages/api/auth/mobile-callback";

const REDIRECT_URI = "convocados://auth";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const OTHER_VERIFIER = "a".repeat(43);

function getCtx(query: string) {
  const request = new Request(`http://localhost/api/auth/mobile-callback?${query}`);
  return { request, params: {} } as any;
}

function postCtx(body: unknown) {
  return {
    request: new Request("http://localhost/api/auth/mobile-callback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
  } as any;
}

async function seedSession() {
  await prisma.user.create({
    data: { id: "pkce-user", email: "pkce@example.com", name: "PKCE User", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
  });
  mockGetSession.mockResolvedValue({ user: { id: "pkce-user" } });
}

function codeRequestQuery(challenge = CHALLENGE, method = "S256") {
  return new URLSearchParams({ redirect_uri: REDIRECT_URI, code_challenge: challenge, code_challenge_method: method }).toString();
}

async function requestCode(challenge = CHALLENGE, method = "S256") {
  const res = await GET(getCtx(codeRequestQuery(challenge, method)));
  const location = res.headers.get("location") ?? "";
  const code = new URL(location).searchParams.get("code") ?? "";
  return { res, code, location };
}

async function findCode(code: string) {
  return prisma.oauthAccessToken.findUnique({ where: { id: `mcode_${code}` } });
}

beforeEach(async () => {
  mockGetSession.mockReset();
  await prisma.oauthAccessToken.deleteMany();
  await prisma.oauthRefreshToken.deleteMany();
  await prisma.user.deleteMany();
  await prisma.oauthClient.upsert({
    where: { clientId: "convocados-mobile-app" },
    create: {
      id: "convocados-mobile-app",
      clientId: "convocados-mobile-app",
      clientSecret: "",
      name: "Mobile",
      type: "native",
      redirectUris: REDIRECT_URI,
      public: true,
    },
    update: {},
  });
  await seedSession();
});

describe("GET /api/auth/mobile-callback — PKCE challenge", () => {
  it("rejects a code request without a code_challenge", async () => {
    const res = await GET(
      getCtx(`redirect_uri=${encodeURIComponent(REDIRECT_URI)}`),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/code_challenge/i);
  });

  it("rejects a challenge that is not S256", async () => {
    const res = await GET(getCtx(codeRequestQuery(CHALLENGE, "plain")));
    expect(res.status).toBe(400);
  });

  it("stores only the challenge, never the verifier, on the one-time code row", async () => {
    const { res, code } = await requestCode();
    expect(res.status).toBe(302);
    expect(code).not.toBe("");

    const record = await findCode(code);
    expect(record).not.toBeNull();
    expect(record!.codeChallenge).toBe(CHALLENGE);
    expect(record!.token).not.toContain(VERIFIER);
    expect(JSON.stringify(record)).not.toContain(VERIFIER);
  });
});

describe("POST /api/auth/mobile-callback — PKCE verification", () => {
  it("rejects an exchange without a code_verifier and leaves the code redeemable", async () => {
    const { code } = await requestCode();

    const missing = await POST(postCtx({ code }));
    expect(missing.status).toBe(400);
    expect((await missing.json()).error).toMatch(/code_verifier/i);
    expect(await findCode(code)).not.toBeNull();

    const ok = await POST(postCtx({ code, code_verifier: VERIFIER }));
    expect(ok.status).toBe(200);
    const tokens = await ok.json();
    expect(tokens.access_token).toBeDefined();
    expect(tokens.refresh_token).toBeDefined();
  });

  it("refuses a legacy code minted without a challenge", async () => {
    // Pre-PKCE codes carry no challenge and must never redeem (5-min expiry).
    const code = crypto.randomBytes(32).toString("hex");
    const data = { id: `mcode_${code}`, token: `mcode_${code}`, expiresAt: new Date(Date.now() + 60_000), userId: "pkce-user", clientId: "convocados-mobile-app", scopes: "_onetime_code", codeChallenge: null };
    await prisma.oauthAccessToken.create({ data });
    const res = await POST(postCtx({ code, code_verifier: VERIFIER }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/code_verifier/i);
    expect(await findCode(code)).not.toBeNull();
  });

  it("rejects a wrong verifier without consuming the code", async () => {
    const { code } = await requestCode();

    const wrong = await POST(postCtx({ code, code_verifier: OTHER_VERIFIER }));
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toMatch(/code_verifier/i);
    expect(await prisma.oauthRefreshToken.count()).toBe(0);
    expect(await findCode(code)).not.toBeNull();

    const ok = await POST(postCtx({ code, code_verifier: VERIFIER }));
    expect(ok.status).toBe(200);
    expect(await findCode(code)).toBeNull();
  });
});
