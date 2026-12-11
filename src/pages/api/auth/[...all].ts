import type { APIRoute } from "astro";
import { auth, ensureTrustedClientInDB, ensureAuthKeysHealthy } from "../../../lib/auth.server";
import { oauthRateLimitResponse } from "../../../lib/oauthRateLimit.server";
import { verifyGoogleIdToken } from "../../../lib/googleToken.server";
import { backfillGoogleProfileImageFromLogin } from "../../../lib/syncGoogleImage.server";
import { installMergeCapture, captureDuring } from "../../../lib/mergeCapture.server";
import { prisma } from "../../../lib/db.server";

/**
 * Sole-method guard for passkey deletion (#2311, ADR 0040): the plugin's
 * delete endpoint has no such guard, so refuse here — before better-auth
 * runs — when the passkey is the user's only sign-in method across both
 * the Account and Passkey tables. Unknown session/passkey falls through
 * to the plugin, which answers 401/404 itself.
 */
async function passkeyDeleteGuard(request: Request): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  if (!pathname.endsWith("/passkey/delete-passkey") || request.method !== "POST") return null;
  let body: { id?: unknown };
  try {
    body = (await request.clone().json()) as { id?: unknown };
  } catch {
    return null;
  }
  const id = typeof body.id === "string" ? body.id : null;
  if (!id) return null;
  // Identity source must be the one the plugin acts on: the session cookie.
  // getSession() enters its Bearer branch for any non-cvk_ Authorization
  // header and returns null for an invalid token WITHOUT reaching the cookie
  // fallback — so a valid cookie plus a garbage Bearer header would fall
  // through this guard and delete via cookie (reviewer, #2323).
  await ensureAuthKeysHealthy();
  const cookieSession = await auth.api.getSession({ headers: request.headers }).catch(() => null);
  const userId = cookieSession?.user?.id;
  if (!userId) return null;
  const passkey = await prisma.passkey.findFirst({ where: { id, userId } });
  if (!passkey) return null;
  const [accounts, passkeys] = await Promise.all([
    prisma.account.count({ where: { userId } }),
    prisma.passkey.count({ where: { userId } }),
  ]);
  if (accounts === 0 && passkeys <= 1) {
    return Response.json(
      {
        code: "SOLE_SIGN_IN_METHOD",
        message: "Cannot remove your only sign-in method — keep at least one credential.",
      },
      { status: 403 },
    );
  }
  return null;
}

interface GoogleIdTokenBody {
  provider?: unknown;
  idToken?: { token?: unknown };
}

interface GoogleLoginDetection {
  isGoogleLogin: boolean;
  picture: string | null;
}

/**
 * If this is an OAuth callback carrying a `state` whose payload includes
 * `link.userId` (account-linking flow), return that survivor id so
 * findAccountByKey conflicts can be captured as a pending merge (ADR 0040).
 */
async function readLinkSurvivorId(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  if (!state) return null;
  try {
    const row = await prisma.verification.findFirst({ where: { identifier: state } });
    if (!row?.value) return null;
    const data = JSON.parse(row.value) as { link?: { userId?: string } };
    return data.link?.userId ?? null;
  } catch {
    return null;
  }
}

const handler: APIRoute = async ({ request }) => {
  // Ensure trusted OAuth client exists in DB (lazy, runs once)
  await ensureTrustedClientInDB();
  // Self-heal JWKS keys left over from a rotated auth secret (lazy, runs once)
  await ensureAuthKeysHealthy();
  // Wrap internalAdapter.findAccountByKey so link conflicts become pending merges
  await installMergeCapture(auth);
  // Apply OAuth-specific rate limits before passing to better-auth
  const limited = await oauthRateLimitResponse(request);
  if (limited) return limited;
  const passkeyGuard = await passkeyDeleteGuard(request);
  if (passkeyGuard) return passkeyGuard;

  // Capture the Google profile picture from an id-token body before the
  // handler consumes it (wear / iOS PWA sign-in).
  const { isGoogleLogin, picture } = await detectGoogleLogin(request);

  // Link-flow callbacks: scope merge capture to this request's survivor.
  const linkSurvivorId = await readLinkSurvivorId(request);

  let response: Response;
  try {
    const run = () => auth.handler(request);
    response = linkSurvivorId ? await captureDuring(linkSurvivorId, run) : await run();
  } catch (err: unknown) {
    // better-auth throws Response objects for redirects
    if (err instanceof Response) {
      response = err;
    } else {
      console.error("[auth handler error]", err);
      return Response.json(
        { error: "internal_server_error", error_description: "An unexpected error occurred" },
        { status: 500 },
      );
    }
  }

  // After a successful Google login, backfill a missing profile image.
  // Guarded so an avatar backfill can never break the sign-in itself.
  if (isGoogleLogin && response.status >= 200 && response.status < 400) {
    try {
      await backfillGoogleProfileImageFromLogin(response, picture);
    } catch (err) {
      console.error("[auth image sync]", err);
    }
  }

  return response;
};

/**
 * Detect a Google login request and extract its profile picture.
 * Covers the web OAuth callback (/callback/google) and the id-token sign-in
 * path (/sign-in/social with provider "google").
 */
async function detectGoogleLogin(request: Request): Promise<GoogleLoginDetection> {
  const pathname = new URL(request.url).pathname;

  if (pathname.endsWith("/callback/google")) {
    return { isGoogleLogin: true, picture: null };
  }
  if (!pathname.endsWith("/sign-in/social") || request.method !== "POST") {
    return { isGoogleLogin: false, picture: null };
  }

  let body: GoogleIdTokenBody;
  try {
    body = await request.clone().json();
  } catch {
    return { isGoogleLogin: false, picture: null };
  }
  if (body.provider !== "google") return { isGoogleLogin: false, picture: null };
  if (typeof body.idToken?.token !== "string") return { isGoogleLogin: true, picture: null };

  const validAudiences = [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
    process.env.GOOGLE_WEB_CLIENT_ID,
  ].filter(Boolean) as string[];

  const payload = await verifyGoogleIdToken(body.idToken.token, validAudiences);
  return { isGoogleLogin: true, picture: payload?.picture ?? null };
}

export const GET = handler;
export const POST = handler;