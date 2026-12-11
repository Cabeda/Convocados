import { describe, it, expect, beforeAll, beforeEach } from "vitest";

/**
 * Passkey server wiring (#2311 PR-1): RP ID/origin derivation and the
 * generate-options endpoints through the REAL better-auth handler.
 * The ceremony itself (browser authenticator) is proven in e2e/passkey.spec.ts.
 */

const BASE = "https://convocados.cabeda.dev";
const EMAIL = "passkey-owner@example.com";
const PASSWORD = "passkey-test-password-1";

let auth: any;
let prisma: any;
let passkeyRpId: (url: string) => string;
let passkeyOrigin: (url: string) => string;
let passkeyRpName: string;

beforeAll(async () => {
  process.env.BETTER_AUTH_URL = BASE;
  process.env.BETTER_AUTH_SECRET ??= "test-better-auth-secret-0123456789";
  const mod = await import("~/lib/auth.server");
  auth = mod.auth;
  passkeyRpId = mod.passkeyRpId;
  passkeyOrigin = mod.passkeyOrigin;
  passkeyRpName = mod.passkeyRpName;
  const db = await import("~/lib/db.server");
  prisma = db.prisma;
});

async function signUpAndIn(): Promise<string> {
  await auth.handler(
    new Request(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ name: "Passkey Owner", email: EMAIL, password: PASSWORD }),
    }),
  );
  await prisma.user.updateMany({ where: { email: EMAIL }, data: { emailVerified: true } });
  const res = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    }),
  );
  const cookies = (res.headers.getSetCookie?.() ?? [])
    .map((c: string) => c.split(";")[0])
    .join("; ");
  if (!cookies.includes("better-auth.session_token=")) {
    throw new Error(`sign-in failed: ${res.status} ${await res.clone().text()}`);
  }
  return cookies;
}

beforeEach(async () => {
  await prisma.user.deleteMany({ where: { email: EMAIL } });
});

describe("passkey RP derivation", () => {
  it("derives the production RP ID (hostname) and origin from BETTER_AUTH_URL", () => {
    expect(passkeyRpId("https://convocados.cabeda.dev")).toBe("convocados.cabeda.dev");
    expect(passkeyOrigin("https://convocados.cabeda.dev")).toBe("https://convocados.cabeda.dev");
    expect(passkeyRpName).toBe("Convocados");
  });

  it("keeps local dev working: localhost is a valid RP ID", () => {
    expect(passkeyRpId("http://localhost:4321")).toBe("localhost");
    expect(passkeyOrigin("http://localhost:4321")).toBe("http://localhost:4321");
  });
});

describe("Android origin (#2311 PR-2)", () => {
  it("passkeyOrigins contains the android:apk-key-hash origin derived from assetlinks.json, and no fly.dev", async () => {
    const { readFileSync } = await import("node:fs");
    const { androidApkKeyHashOrigin, passkeyOrigins } = await import("~/lib/auth.server");
    const assetlinks = JSON.parse(
      readFileSync(new URL("../../public/.well-known/assetlinks.json", import.meta.url), "utf8"),
    );
    const fingerprints: string[] = assetlinks[0].target.sha256_cert_fingerprints;
    for (const fp of fingerprints) {
      expect(passkeyOrigins).toContain(androidApkKeyHashOrigin(fp));
    }
    expect(passkeyOrigins.some((o: string) => o.includes("fly.dev"))).toBe(false);
    expect(passkeyOrigins[0]).toBe("https://convocados.cabeda.dev");
  });
});

describe("generate-register-options", () => {
  it("requires a session", async () => {
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/passkey/generate-register-options`, {
        method: "GET",
        headers: { origin: BASE },
      }),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe("UNAUTHORIZED");
  });

  it("with a session, options carry the derived RP ID and required user verification", async () => {
    const cookie = await signUpAndIn();
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/passkey/generate-register-options`, {
        method: "GET",
        headers: { origin: BASE, cookie },
      }),
    );
    expect(res.status).toBe(200);
    const options = await res.json();
    expect(options.rp).toEqual({ id: "convocados.cabeda.dev", name: "Convocados" });
    expect(options.authenticatorSelection.userVerification).toBe("required");
    expect(options.challenge).toBeTruthy();
    // The challenge is stored server-side (Verification row) and the
    // challenge cookie is set — both are needed at verify time.
    const cookies = res.headers.getSetCookie?.() ?? [];
    expect(cookies.some((c: string) => c.includes("better-auth-passkey="))).toBe(true);
    const verification = await prisma.verification.findFirst({
      where: { value: { contains: options.challenge } },
    });
    expect(verification).not.toBeNull();
  });
});

describe("delete-passkey sole-method guard (#2311)", () => {
  async function seedPasskey(userId: string, credentialID: string) {
    return prisma.passkey.create({
      data: {
        id: `pk-${credentialID}`,
        credentialID,
        publicKey: "pQECAyYgASFYIHtest",
        userId,
        counter: 0,
        deviceType: "multiDevice",
        backedUp: true,
      },
    });
  }

  async function postDeletePasskey(cookie: string, id: string, extraHeaders: Record<string, string> = {}) {
    const { POST } = await import("~/pages/api/auth/[...all]");
    return POST({
      request: new Request(`${BASE}/api/auth/passkey/delete-passkey`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, cookie, ...extraHeaders },
        body: JSON.stringify({ id }),
      }),
      params: {},
    } as any);
  }

  it("refuses to delete the last sign-in method (passkey only, no account)", async () => {
    const cookie = await signUpAndIn();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
    await prisma.account.deleteMany({ where: { userId: user.id } });
    const pk = await seedPasskey(user.id, "sole-cred-1");

    const res = await postDeletePasskey(cookie, pk.id);
    expect(res.status).toBe(403);
    expect(await prisma.passkey.findUnique({ where: { id: pk.id } })).not.toBeNull();
  });

  it("refuses sole-method deletion even with an invalid Bearer header alongside the cookie", async () => {
    // getSession() returns null (no cookie fallback) for a garbage Bearer
    // token; the guard must resolve the cookie identity the plugin acts on.
    const cookie = await signUpAndIn();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
    await prisma.account.deleteMany({ where: { userId: user.id } });
    const pk = await seedPasskey(user.id, "sole-cred-bearer");

    const res = await postDeletePasskey(cookie, pk.id, { authorization: "Bearer invalid-token" });
    expect(res.status).toBe(403);
    expect(await prisma.passkey.findUnique({ where: { id: pk.id } })).not.toBeNull();
  });

  it("deletes a passkey when an account credential remains", async () => {
    const cookie = await signUpAndIn();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
    const pk = await seedPasskey(user.id, "second-method-1");
    const accounts = await prisma.account.count({ where: { userId: user.id } });
    expect(accounts).toBeGreaterThan(0);

    const res = await postDeletePasskey(cookie, pk.id);
    expect(res.status).toBe(200);
    expect(await prisma.passkey.findUnique({ where: { id: pk.id } })).toBeNull();
  });
});

describe("generate-authenticate-options", () => {
  it("is usernameless and requires user verification", async () => {
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/passkey/generate-authenticate-options`, {
        method: "GET",
        headers: { origin: BASE },
      }),
    );
    expect(res.status).toBe(200);
    const options = await res.json();
    expect(options.userVerification).toBe("required");
    expect(options.allowCredentials).toBeUndefined();
    expect(options.challenge).toBeTruthy();
  });
});
