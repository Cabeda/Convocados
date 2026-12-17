import type { APIRoute } from "astro";
import { prisma } from "../../../lib/db.server";
import { auth, passkeySiteOrigin } from "../../../lib/auth.server";
import { rateLimitResponse } from "../../../lib/apiRateLimit.server";
import { verifyGoogleIdToken } from "../../../lib/googleToken.server";
import { captureDuring, noteAccountLookup } from "../../../lib/mergeCapture.server";
import crypto from "node:crypto";

// ponytail: single endpoint for all native mobile auth flows.
// Dispatches on `action` field: google-id-token, email-signin, email-signup,
// magic-link, refresh, google-link, passkey-signin-options, passkey-signin.
// Returns OAuth tokens directly (same format as mobile-callback POST).

const MOBILE_CLIENT_ID = "convocados-mobile-app";

/**
 * Issue OAuth tokens for a user. Shared by all auth methods. `sessionId` is
 * passed on refresh rotation so a token linked to a web session stays linked
 * (and can be preserved as the acting device's credential on revocation).
 */
async function issueTokens(userId: string, sessionId?: string | null) {
  const accessToken = crypto.randomBytes(32).toString("hex");
  const refreshToken = crypto.randomBytes(32).toString("hex");
  const expiresIn = 3600; // 1 hour

  const refreshRecord = await prisma.oauthRefreshToken.create({
    data: {
      id: crypto.randomUUID(),
      token: refreshToken,
      userId,
      clientId: MOBILE_CLIENT_ID,
      ...(sessionId ? { sessionId } : {}),
      scopes: "openid profile email offline_access read:events write:events manage:players read:ratings read:history manage:teams manage:push",
      expiresAt: new Date(Date.now() + 30 * 86400_000), // 30 days
    },
  });

  await prisma.oauthAccessToken.create({
    data: {
      id: crypto.randomUUID(),
      token: accessToken,
      expiresAt: new Date(Date.now() + expiresIn * 1000),
      userId,
      clientId: MOBILE_CLIENT_ID,
      refreshId: refreshRecord.id,
      ...(sessionId ? { sessionId } : {}),
      scopes: "openid profile email offline_access read:events write:events manage:players read:ratings read:history manage:teams manage:push",
    },
  });

  return Response.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: expiresIn,
  });
}

/** Handle Google ID token sign-in (from Credential Manager). */
async function handleGoogleIdToken(body: Record<string, unknown>, request: Request) {
  const idToken = String(body.idToken ?? "").trim();
  if (!idToken) {
    return Response.json({ error: "idToken is required" }, { status: 400 });
  }

  const validAudiences = [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
    process.env.GOOGLE_WEB_CLIENT_ID,
  ].filter(Boolean) as string[];

  const payload = await verifyGoogleIdToken(idToken, validAudiences);
  if (!payload) {
    return Response.json({ error: "Invalid or expired Google ID token" }, { status: 401 });
  }

  // Find existing user by Google account link or email
  let user = await prisma.user.findFirst({
    where: {
      OR: [
        { accounts: { some: { providerId: "google", accountId: payload.sub } } },
        { email: payload.email },
      ],
    },
  });

  if (!user) {
    // New-account creation is the bot chokepoint — apply the stricter
    // per-IP signup limit before auto-creating the account.
    const limited = await rateLimitResponse(request, "auth_signup");
    if (limited) return limited;

    // Auto-create account for Google sign-in (email is verified by Google)
    user = await prisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: payload.email,
        name: payload.name ?? payload.email.split("@")[0],
        image: payload.picture ?? null,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }

  // Ensure the Google account link exists
  const existingAccount = await prisma.account.findFirst({
    where: { userId: user.id, providerId: "google" },
  });
  if (!existingAccount) {
    await prisma.account.create({
      data: {
        id: crypto.randomUUID(),
        userId: user.id,
        accountId: payload.sub,
        providerId: "google",
        issuer: "https://accounts.google.com",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }

  // Update profile picture if changed
  if (payload.picture && user.image !== payload.picture) {
    await prisma.user.update({ where: { id: user.id }, data: { image: payload.picture } });
  }

  return issueTokens(user.id);
}

/**
 * Link a Google credential to the *currently authenticated* user (ADR 0040).
 *
 * Android has no browser session for the web `linkSocial` redirect flow, so it
 * presents Google via Credential Manager and posts the idToken here instead.
 * On an Account(issuer, accountId) owned by another user we stash the pending
 * merge for the interstitial — same contract as the web OAuth link callback.
 */
async function handleGoogleLink(body: Record<string, unknown>, request: Request) {
  const idToken = String(body.idToken ?? "").trim();
  if (!idToken) {
    return Response.json({ error: "idToken is required" }, { status: 400 });
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  const session = await prisma.oauthAccessToken.findFirst({
    // A token revoked by a web sign-out/password change must not authorize a
    // Google link, even if it has not expired yet (#2324).
    where: { token: accessToken, expiresAt: { gt: new Date() }, revoked: null },
  });
  if (!session?.userId) {
    return Response.json({ error: "Not authenticated" }, { status: 401 });
  }

  const validAudiences = [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
    process.env.GOOGLE_WEB_CLIENT_ID,
  ].filter(Boolean) as string[];

  const payload = await verifyGoogleIdToken(idToken, validAudiences);
  if (!payload) {
    return Response.json({ error: "Invalid or expired Google ID token" }, { status: 401 });
  }

  const existing = await prisma.account.findFirst({
    where: { providerId: "google", accountId: payload.sub },
  });

  if (existing) {
    if (existing.userId === session.userId) {
      return Response.json({ ok: true, alreadyLinked: true });
    }
    // Owned by someone else — capture the pending merge for the interstitial.
    // The credential must NOT be attached to the survivor here; that only
    // happens when the user confirms POST /api/me/credentials/merge.
    await captureDuring(session.userId, async () => {
      noteAccountLookup(
        { providerId: "google", accountId: payload.sub, issuer: existing.issuer },
        existing,
      );
    });
    return Response.json(
      { error: "account_already_linked_to_different_user" },
      { status: 409 },
    );
  }

  await prisma.account.create({
    data: {
      id: crypto.randomUUID(),
      userId: session.userId,
      accountId: payload.sub,
      providerId: "google",
      issuer: "https://accounts.google.com",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return Response.json({ ok: true });
}

/** Handle email/password sign-in. */
async function handleEmailSignIn(body: Record<string, unknown>) {
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");

  if (!email || !password) {
    return Response.json({ error: "Email and password are required" }, { status: 400 });
  }

  // Use better-auth's internal sign-in by forwarding a request to it
  const internalReq = new Request("http://localhost/api/auth/sign-in/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  const res = await auth.handler(internalReq);
  if (!res.ok) {
    const errBody = await res.text();
    // Forward better-auth's error (invalid credentials, unverified email, etc.)
    return new Response(errBody, { status: res.status, headers: { "Content-Type": "application/json" } });
  }

  // better-auth returned success — find the user by email
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    return Response.json({ error: "User not found" }, { status: 404 });
  }

  return issueTokens(user.id);
}

/** Handle email/password sign-up. */
async function handleEmailSignUp(body: Record<string, unknown>) {
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const name = String(body.name ?? "").trim();

  if (!email || !password) {
    return Response.json({ error: "Email and password are required" }, { status: 400 });
  }
  if (!name) {
    return Response.json({ error: "Name is required" }, { status: 400 });
  }

  // Use better-auth's internal sign-up
  const internalReq = new Request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, name }),
  });

  const res = await auth.handler(internalReq);
  if (!res.ok) {
    const errBody = await res.text();
    return new Response(errBody, { status: res.status, headers: { "Content-Type": "application/json" } });
  }

  // Account created. Since email verification is required, don't issue tokens yet.
  return Response.json({
    success: true,
    message: "Account created. Please check your email to verify your address before signing in.",
    requires_verification: true,
  }, { status: 201 });
}

/** Handle magic link request. */
async function handleMagicLink(body: Record<string, unknown>) {
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email) {
    return Response.json({ error: "Email is required" }, { status: 400 });
  }

  // The magic link lands on mobile-callback, which now requires PKCE. The app
  // mints the verifier locally and sends only the S256 challenge here.
  const codeChallenge = String(body.code_challenge ?? "").trim();
  const codeChallengeMethod = String(body.code_challenge_method ?? "").trim();
  if (codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
    return Response.json(
      { error: "PKCE code_challenge with code_challenge_method=S256 is required" },
      { status: 400 },
    );
  }

  const callbackUrl =
    `/api/auth/mobile-callback?redirect_uri=convocados://auth` +
    `&code_challenge=${encodeURIComponent(codeChallenge)}` +
    `&code_challenge_method=S256`;

  // Use better-auth's magic link endpoint
  const internalReq = new Request("http://localhost/api/auth/magic-link/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      // The callback URL will go to our mobile-callback flow
      callbackURL: callbackUrl,
    }),
  });

  const res = await auth.handler(internalReq);
  if (!res.ok) {
    return Response.json({ error: "Could not send magic link" }, { status: 400 });
  }

  return Response.json({ success: true, message: "Magic link sent to your email" });
}

/**
 * Passkey sign-in options for Android Credential Manager (#2311 PR-2).
 *
 * The plugin's verify endpoint needs the signed challenge cookie the
 * options call sets, and the app has no cookie jar — so both ceremony
 * steps bridge through here: this action returns the options JSON plus
 * the challenge cookie pair for the app to echo back verbatim.
 */
/**
 * Headers for internal better-auth bridge requests. Origin is load-bearing:
 * originCheckMiddleware 403s cookie-bearing non-GET requests with no Origin
 * in production (the test env skips the check, which hid this). The client
 * IP is forwarded so better-auth's per-IP rate limits bucket per device,
 * not into one shared bucket behind Fly's proxy (see #1692 in auth.server).
 */
function bridgeHeaders(request: Request, extra: Record<string, string> = {}): Record<string, string> {
  const ip = request.headers.get("fly-client-ip");
  return {
    "Content-Type": "application/json",
    Origin: passkeySiteOrigin,
    ...(ip ? { "fly-client-ip": ip } : {}),
    ...extra,
  };
}

async function handlePasskeySignInOptions(request: Request) {
  const internalReq = new Request("http://localhost/api/auth/passkey/generate-authenticate-options", {
    method: "GET",
    headers: bridgeHeaders(request),
  });

  const res = await auth.handler(internalReq);
  if (!res.ok) {
    const errBody = await res.text();
    return new Response(errBody, { status: res.status, headers: { "Content-Type": "application/json" } });
  }

  const options: unknown = await res.json();
  const cookies = res.headers.getSetCookie?.() ?? [];
  const challenge = cookies.find((c) => c.includes("better-auth-passkey="));
  const challengeCookie = challenge ? challenge.split(";")[0].trim() : "";
  if (!challengeCookie) {
    return Response.json({ error: "Passkey challenge cookie missing" }, { status: 502 });
  }
  return Response.json({ options, challengeCookie });
}

/**
 * Passkey sign-in for Android (#2311 PR-2): forwards the Credential Manager
 * assertion + echoed challenge cookie to the plugin's verify endpoint and,
 * on the verified user, issues the same OAuth tokens as every other action.
 * A garbage assertion gets 401 and no tokens are minted.
 */
async function handlePasskeySignIn(body: Record<string, unknown>, request: Request) {
  const assertion = body.assertion;
  if (!assertion || typeof assertion !== "object") {
    return Response.json({ error: "assertion is required" }, { status: 400 });
  }
  const challengeCookie = String(body.challengeCookie ?? "").trim();
  if (!challengeCookie) {
    return Response.json({ error: "challengeCookie is required" }, { status: 400 });
  }

  const internalReq = new Request("http://localhost/api/auth/passkey/verify-authentication", {
    method: "POST",
    headers: bridgeHeaders(request, { cookie: challengeCookie }),
    body: JSON.stringify({ response: assertion }),
  });

  const res = await auth.handler(internalReq);
  if (!res.ok) {
    return Response.json({ error: "Invalid passkey assertion" }, { status: 401 });
  }

  const verified = (await res.json().catch(() => null)) as { user?: { id?: string } } | null;
  const userId = verified?.user?.id;
  if (!userId) {
    return Response.json({ error: "Invalid passkey assertion" }, { status: 401 });
  }
  return issueTokens(userId);
}

/** Refresh tokens for a previously-issued mobile session. */
async function handleRefresh(body: Record<string, unknown>) {
  const refreshToken = String(body.refresh_token ?? "").trim();
  if (!refreshToken) {
    return Response.json({ error: "refresh_token is required" }, { status: 400 });
  }

  const record = await prisma.oauthRefreshToken.findFirst({
    where: { token: refreshToken, clientId: MOBILE_CLIENT_ID },
  });

  // `revoked` is set by the web revocation hook (#2324): the phone's token is
  // still otherwise valid and unexpired, so refusing it here is what actually
  // ends the session on a lost device.
  if (
    !record ||
    !record.userId ||
    record.revoked ||
    (record.expiresAt && record.expiresAt <= new Date())
  ) {
    return Response.json(
      { error: "Invalid or expired refresh token" },
      { status: 401 },
    );
  }

  // Rotate: invalidate the used refresh token so it can't be replayed.
  await prisma.oauthRefreshToken.delete({ where: { id: record.id } });

  return issueTokens(record.userId, record.sessionId);
}

export const POST: APIRoute = async ({ request }) => {
  // Per-IP rate limit for the whole endpoint before any processing.
  const limited = await rateLimitResponse(request, "auth");
  if (limited) return limited;

  try {
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "").trim();

    switch (action) {
      case "google-id-token":
        return handleGoogleIdToken(body, request);
      case "email-signin":
        return handleEmailSignIn(body);
      case "email-signup":
        return handleEmailSignUp(body);
      case "magic-link":
        return handleMagicLink(body);
      case "refresh":
        return handleRefresh(body);
      case "google-link":
        return handleGoogleLink(body, request);
      case "passkey-signin-options":
        return handlePasskeySignInOptions(request);
      case "passkey-signin":
        return handlePasskeySignIn(body, request);
      default:
        return Response.json(
          {
            error:
              "Invalid action. Use: google-id-token, email-signin, email-signup, magic-link, refresh, google-link, passkey-signin-options, passkey-signin",
          },
          { status: 400 },
        );
    }
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("[mobile-native auth error]", err);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
};
