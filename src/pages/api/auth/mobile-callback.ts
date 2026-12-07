import type { APIRoute } from "astro";
import { auth } from "../../../lib/auth.server";
import { prisma } from "../../../lib/db.server";
import crypto from "node:crypto";

const MOBILE_CLIENT_ID = "convocados-mobile-app";
const APP_BASE_URL = process.env.BETTER_AUTH_URL ?? "http://localhost:4321";
// ponytail: allowlist of valid redirect URI schemes for mobile callback.
// Only the registered app deep link is allowed — prevents open redirect + code leak.
const ALLOWED_REDIRECT_PREFIXES = ["convocados://"];

// RFC 7636: S256 challenge is the base64url-encoded SHA-256 digest (43 chars);
// the verifier is 43-128 chars from the unreserved set.
const S256_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

function verifierMatchesChallenge(verifier: string, challenge: string): boolean {
  const expected = Buffer.from(pkceChallenge(verifier));
  const stored = Buffer.from(challenge);
  return expected.length === stored.length && crypto.timingSafeEqual(expected, stored);
}

/** Ensure the mobile OAuth application exists in the DB */
let _mobileClientInitialized = false;
async function ensureMobileClient() {
  if (_mobileClientInitialized) return;
  _mobileClientInitialized = true;

  await prisma.oauthClient.upsert({
    where: { clientId: MOBILE_CLIENT_ID },
    create: {
      id: MOBILE_CLIENT_ID,
      clientId: MOBILE_CLIENT_ID,
      clientSecret: "",
      name: "Convocados Mobile App",
      type: "native",
      redirectUris: "convocados://auth",
      public: true,
    },
    update: {},
  });
}

/**
 * GET /api/auth/mobile-callback
 *
 * After a user signs in in the browser, this endpoint generates a one-time
 * code and redirects to the app's deep link scheme so the mobile app can
 * exchange it for tokens.
 *
 * Query params:
 *   redirect_uri          — the app's deep link (default: convocados://auth)
 *   code_challenge        — PKCE S256 challenge (required)
 *   code_challenge_method — must be S256 (required)
 */
export const GET: APIRoute = async ({ request }) => {
  const url = new URL(request.url);
  const redirectUri = url.searchParams.get("redirect_uri") ?? "convocados://auth";
  const codeChallenge = url.searchParams.get("code_challenge")?.trim() ?? "";
  const codeChallengeMethod = url.searchParams.get("code_challenge_method") ?? "";

  // Security: validate redirect_uri against allowlist to prevent open redirect + code leak
  if (!ALLOWED_REDIRECT_PREFIXES.some((prefix) => redirectUri.startsWith(prefix))) {
    return Response.json({ error: "Invalid redirect_uri" }, { status: 400 });
  }

  // RFC 8252: a native app is a public client, so the one-time code is bound to
  // the device with PKCE. A code minted without a challenge could be replayed
  // by any app that claims the custom scheme.
  if (
    codeChallengeMethod !== "S256" ||
    !S256_CHALLENGE_RE.test(codeChallenge)
  ) {
    return Response.json(
      { error: "PKCE code_challenge with code_challenge_method=S256 is required" },
      { status: 400 },
    );
  }

  try {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user) {
      // Not logged in — redirect to sign-in page with return URL. Preserve the
      // PKCE parameters so the code request still carries the challenge after
      // the user authenticates.
      const params = new URLSearchParams({
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
      });
      const returnUrl = `/api/auth/mobile-callback?${params.toString()}`;
      return Response.redirect(
        new URL(`/auth/signin?callbackURL=${encodeURIComponent(returnUrl)}`, APP_BASE_URL).toString(),
        302,
      );
    }

    await ensureMobileClient();

    // Generate a one-time code
    const code = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60_000); // 5 minutes

    // Store as a temporary token entry. Only the challenge is persisted — the
    // verifier never leaves the device.
    await prisma.oauthAccessToken.create({
      data: {
        id: `mcode_${code}`,
        token: `mcode_${code}`,
        expiresAt,
        userId: session.user.id,
        clientId: MOBILE_CLIENT_ID,
        scopes: "_onetime_code",
        codeChallenge,
      },
    });

    // Redirect to the app with the code
    // NOTE: Don't use `new URL(redirectUri)` because the URL constructor
    // normalizes "convocados://auth" to "convocados:///auth" (triple slash),
    // which breaks Android deep link matching.
    const separator = redirectUri.includes("?") ? "&" : "?";
    const appUrl = `${redirectUri}${separator}code=${encodeURIComponent(code)}`;
    return Response.redirect(appUrl, 302);
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("[mobile-callback error]", err);
    return Response.json({ error: "Internal error" }, { status: 500 });
  }
};

/**
 * POST /api/auth/mobile-callback
 *
 * Exchange a one-time code for real OAuth tokens.
 * Called by the mobile app after receiving the code via deep link.
 */
export const POST: APIRoute = async ({ request }) => {
  const body = await request.json();
  const code = String(body.code ?? "").trim();
  const codeVerifier = String(body.code_verifier ?? "").trim();

  if (!code) {
    return Response.json({ error: "Code is required" }, { status: 400 });
  }

  if (!CODE_VERIFIER_RE.test(codeVerifier)) {
    return Response.json({ error: "A valid code_verifier is required" }, { status: 400 });
  }

  await ensureMobileClient();

  // Find and validate the one-time code
  const record = await prisma.oauthAccessToken.findFirst({
    where: {
      token: `mcode_${code}`,
      clientId: MOBILE_CLIENT_ID,
      scopes: "_onetime_code",
    },
  });

  if (!record || (record.expiresAt && record.expiresAt < new Date())) {
    if (record) {
      await prisma.oauthAccessToken.delete({ where: { id: record.id } }).catch(() => {});
    }
    return Response.json({ error: "Invalid or expired code" }, { status: 400 });
  }

  // A wrong verifier must not consume the code: the legitimate device may still
  // present the right one before the 5-minute window closes.
  if (!record.codeChallenge || !verifierMatchesChallenge(codeVerifier, record.codeChallenge)) {
    return Response.json({ error: "Invalid code_verifier" }, { status: 400 });
  }

  // Bind verified: deleting the one-time code is the redemption.
  await prisma.oauthAccessToken.delete({ where: { id: record.id } });

  // Create real tokens for the mobile app
  const accessToken = crypto.randomBytes(32).toString("hex");
  const refreshToken = crypto.randomBytes(32).toString("hex");
  const expiresIn = 3600; // 1 hour

  const refreshRecord = await prisma.oauthRefreshToken.create({
    data: {
      id: crypto.randomUUID(),
      token: refreshToken,
      userId: record.userId!,
      clientId: MOBILE_CLIENT_ID,
      scopes: "openid profile email offline_access read:events write:events manage:players read:ratings read:history manage:teams manage:push",
      expiresAt: new Date(Date.now() + 30 * 86400_000), // 30 days
    },
  });

  await prisma.oauthAccessToken.create({
    data: {
      id: crypto.randomUUID(),
      token: accessToken,
      expiresAt: new Date(Date.now() + expiresIn * 1000),
      userId: record.userId,
      clientId: MOBILE_CLIENT_ID,
      refreshId: refreshRecord.id,
      scopes: "openid profile email offline_access read:events write:events manage:players read:ratings read:history manage:teams manage:push",
    },
  });

  return Response.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: expiresIn,
  });
};
