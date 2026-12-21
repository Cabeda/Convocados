
import { betterAuth } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { magicLink } from "better-auth/plugins/magic-link";
import { jwt } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { prisma } from "./db.server";
import { sendVerificationEmail, sendChangeEmailVerification, sendMagicLinkEmail } from "./email.server";
import { OAUTH_SCOPES } from "./scopes";
import { hashTrustedClientSecret } from "./trustedClient.server";
import { repairStaleJwks } from "./jwksRepair.server";

const baseUrl = process.env.BETTER_AUTH_URL ?? "http://localhost:4321";

// Passkey RP (#2311): derived from the canonical base URL so local dev keeps
// working (localhost is a valid RP ID). Production origin only — the legacy
// fly.dev alias in trustedOrigins can never satisfy RP ID
// convocados.cabeda.dev (RP ID must be a registrable suffix of the host).
export const passkeyRpName = "Convocados";
export function passkeyOrigin(url: string): string {
  return new URL(url).origin;
}
export function passkeyRpId(url: string): string {
  return new URL(url).hostname;
}

// Android app origin for passkey assertions (#2311 PR-2): Credential Manager
// reports `android:apk-key-hash:<base64url-unpadded SHA-256 of the signing
// certificate>`. Fingerprints mirror public/.well-known/assetlinks.json —
// keep the two in sync; passkey-auth.test.ts asserts they agree.
const ANDROID_CERT_FINGERPRINTS = [
  "E0:96:0B:6E:DC:E1:02:F0:BB:A5:A5:3B:F9:51:C1:D1:1D:8B:AF:D1:6F:90:55:4F:FE:74:A4:E7:C0:C7:96:A4",
];

export function androidApkKeyHashOrigin(fingerprint: string): string {
  const bytes = Buffer.from(fingerprint.replace(/:/g, ""), "hex");
  return `android:apk-key-hash:${bytes.toString("base64url")}`;
}

export const passkeyOrigins: string[] = [
  passkeyOrigin(baseUrl),
  ...ANDROID_CERT_FINGERPRINTS.map(androidApkKeyHashOrigin),
];

/** Canonical web origin — the Origin sent on internal bridge requests. */
export const passkeySiteOrigin: string = passkeyOrigin(baseUrl);

// Ensure the trusted client DB row exists on first request (lazy init)
let _trustedClientInitialized = false;
export async function ensureTrustedClientInDB() {
  if (_trustedClientInitialized) return;
  _trustedClientInitialized = true;

  const clientId = process.env.TRUSTED_OAUTH_CLIENT_ID;
  const rawSecret = process.env.TRUSTED_OAUTH_CLIENT_SECRET;
  if (!clientId) return;

  const hashedSecret = rawSecret ? hashTrustedClientSecret(rawSecret) : "";
  const redirectUrls = (process.env.TRUSTED_OAUTH_REDIRECT_URIS ?? "https://oauth.usebruno.com/callback")
    .split(",")
    .map((u) => u.trim());

  await prisma.oauthClient.upsert({
    where: { clientId },
    create: {
      id: clientId,
      clientId,
      clientSecret: hashedSecret,
      name: "Trusted App",
      type: "web",
      redirectUris: JSON.stringify(redirectUrls),
      skipConsent: true,
    },
    update: {
      clientSecret: hashedSecret,
      redirectUris: JSON.stringify(redirectUrls),
      skipConsent: true,
    },
  });
}

const MOBILE_CLIENT_ID = "convocados-mobile-app";

/**
 * Web session revocation must reach native tokens too (#2324). Better Auth
 * deletes Session rows on "sign out other devices" / password change, but the
 * phone's OAuth refresh token is minted outside Better Auth and would keep
 * rotating for 30 days on a lost device. Revoke both standing native token
 * rows in the same request that ended the web sessions.
 *
 * `keepSessionId` is the still-live acting session (revokeOtherSessions) or
 * the freshly rotated one (change-password). A token explicitly linked to it
 * survives; unlinked phone tokens and every other device's tokens die.
 */
async function revokeNativeTokens(userId: string, keepSessionId: string | null) {
  const where = {
    userId,
    clientId: MOBILE_CLIENT_ID,
    // One-time magic-link codes are short-lived auth codes, not standing
    // credentials — revoking one in flight would only strand a valid sign-in.
    scopes: { not: "_onetime_code" },
    ...(keepSessionId
      ? { OR: [{ sessionId: null }, { sessionId: { not: keepSessionId } }] }
      : {}),
  };
  const revoked = new Date();
  await prisma.oauthRefreshToken.updateMany({ where, data: { revoked } });
  await prisma.oauthAccessToken.updateMany({ where, data: { revoked } });
}

export const auth = betterAuth({
  baseURL: baseUrl,
  database: prismaAdapter(prisma, { provider: "sqlite" }),
  // 30-day sliding session (Better Auth default is 7 days): weekly users kept
  // landing past the expiry on iOS Safari and had to sign in again. Renewal is
  // capped to once a day; the cookie Max-Age follows expiresIn. Existing
  // sessions keep their old expiry and slide to 30 days on their next renewal.
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          // Auto-enable email for Google users — their email is verified by Google
          // and stored in User.email, so we can send them invite emails directly.
          try {
            const googleAccount = await prisma.account.findFirst({
              where: { userId: user.id, providerId: "google" },
              select: { id: true },
            });
            if (googleAccount && (user as any).emailVerified) {
              await prisma.notificationPreferences.upsert({
                where: { userId: user.id },
                create: {
                  userId: user.id,
                  emailEnabled: true,
                  gameInviteEmail: true,
                },
                update: {
                  emailEnabled: true,
                  gameInviteEmail: true,
                },
              });
            }
          } catch {
            // ignore — prefs will be created lazily with defaults on first fetch
          }
        },
      },
    },
    // better-auth 1.7.3 no longer writes `Account.issuer` (upstream treats it
    // as an optional, plugin-owned column; the prisma adapter drops it from
    // create payloads). We re-stamp it right after insert for the well-known
    // identity providers so rows keep the same issuer scoping the unique
    // (issuer, accountId) key has had since the 1.7.1 upgrade.
    account: {
      create: {
        after: async (account) => {
          if ((account as { issuer?: string | null }).issuer) return;
          const issuer =
            account.providerId === "google"
              ? "https://accounts.google.com"
              : account.providerId === "credential"
                ? "local:credential"
                : null;
          if (issuer) {
            await prisma.account.update({
              where: { id: account.id },
              data: { issuer },
            });
          }
        },
      },
    },
  },
  // One seam for every web revocation path: delete the sessions with Better
  // Auth, then revoke the account's other-device native tokens in the same
  // request. Success- and flag-gated so a wrong password, an unauthenticated
  // call or a plain password change cannot revoke a still-valid phone.
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      const { path } = ctx;
      if (
        path !== "/revoke-other-sessions" &&
        path !== "/revoke-sessions" &&
        path !== "/change-password"
      ) return;
      const returned = ctx.context.returned;
      if (!returned || isAPIError(returned)) return;
      if (
        path === "/change-password" &&
        (ctx.body as { revokeOtherSessions?: unknown })?.revokeOtherSessions !== true
      ) return;

      const session = ctx.context.newSession ?? ctx.context.session;
      const userId = session?.user?.id;
      if (!userId) return;
      // Sign-out-everywhere leaves no acting device. The other two keep the
      // device that made the request, identified by its web session link.
      const keepSessionId = path === "/revoke-sessions" ? null : (session.session?.id ?? null);
      await revokeNativeTokens(userId, keepSessionId);
    }),
  },
  // Better Auth keys rate limits (and session IP tracking) on the client IP.
  // Behind Fly's edge proxy the verified address arrives in `Fly-Client-IP`,
  // which the platform sets on every request. Read only that header: Fly's
  // proxy may also pass `X-Forwarded-For`, but a client can send it, and
  // Better Auth trusts a forwarded header only when the whole chain is
  // covered by `trustedProxies`. Without this, production logged
  // "Rate limiting could not determine a client IP and is falling back to a
  // single shared per-path bucket", so unrelated users contended for the same
  // auth quota (#1692).
  advanced: {
    ipAddress: {
      ipAddressHeaders: ["fly-client-ip"],
    },
  },
  // Per-IP auth rate limiting (better-auth built-in). Enabled only in
  // production to avoid throttling the test suite. customRules tighten the
  // bot-farm choke points: account creation and magic-link sending.
  rateLimit: {
    enabled: process.env.NODE_ENV === "production",
    window: 60,
    max: 30,
    customRules: {
      "/sign-up/email": { window: 3600, max: 5 },
      "/magic-link/send": { window: 3600, max: 5 },
      "/sign-in/social": { window: 60, max: 10 },
      "/callback/google": { window: 60, max: 20 },
      // Passkey ceremony (#2311): options generation is the cheap probe,
      // verify is the sign-in/registration act — both at the sign-in tier.
      "/passkey/generate-authenticate-options": { window: 60, max: 10 },
      "/passkey/generate-register-options": { window: 60, max: 10 },
      "/passkey/verify-authentication": { window: 60, max: 10 },
      "/passkey/verify-registration": { window: 60, max: 10 },
    },
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
  },
  // ADR 0040: multi-credential linking. Google may attach to a User whose
  // Primary email is non-Google (e.g. Proton); match/merge is by Account
  // (issuer, accountId), never by email string. Same-email sign-in still
  // auto-links via better-auth's implicit linking (Q13).
  account: {
    accountLinking: {
      allowDifferentEmails: true,
      trustedProviders: ["google"],
      // Unlink last credential is blocked by our /api/me/credentials DELETE
      // and better-auth's default (allowUnlinkingAll unset → false).
      allowUnlinkingAll: false,
    },
  },
  socialProviders: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        },
      }
    : {},
  plugins: [
    magicLink({
      sendMagicLink: async ({ email, url }) => {
        await sendMagicLinkEmail(email, url);
      },
    }),
    // Passkeys (#2311): registration requires the current session (plugin
    // default), so a passkey only ever attaches to its signed-in owner —
    // never linked by email/name (ADR 0040). userVerification "required"
    // makes sign-in mean Face ID/fingerprint/PIN, not mere possession.
    // Attestation stays the plugin's hardcoded "none" (no allowlist here).
    passkey({
      rpID: passkeyRpId(baseUrl),
      rpName: passkeyRpName,
      origin: passkeyOrigins,
      authenticatorSelection: { userVerification: "required" },
    }),
    // One issuer everywhere (#1501). The oauth-provider plugin derives the
    // issuer from this plugin's option, else from its own baseURL, which ends
    // in `/api/auth`. That path-suffixed issuer disagreed with the metadata we
    // publish at `/.well-known/oauth-authorization-server` (no path), and
    // Claude.ai refused the connector on the mismatch.
    jwt({ jwt: { issuer: baseUrl } }),
    oauthProvider({
      loginPage: "/auth/signin",
      consentPage: "/oauth/consent",
      allowDynamicClientRegistration: true,
      // MCP connector backends (Claude.ai, ChatGPT) register server-side, with
      // no session and no token — requiring one killed the whole OAuth flow
      // ("Authentication failed") before the user reached the login page.
      allowUnauthenticatedClientRegistration: true,
      accessTokenExpiresIn: 3600, // 1 hour
      refreshTokenExpiresIn: 15552000, // 180 days
      codeExpiresIn: 600, // 10 minutes
      scopes: OAUTH_SCOPES,
      clientRegistrationDefaultScopes: ["openid"],
      // A registered client may only request scopes from this set, and the
      // client's registered scopes bound what it can ask for at /authorize.
      // Left unset, registration accepted `openid` only — so an MCP client
      // asking for `read:events`/`create:events` was rejected with
      // invalid_scope, and one that registered with the default could never
      // authorize anything else.
      clientRegistrationAllowedScopes: OAUTH_SCOPES,
      // RFC 8707: Claude sends `resource=<MCP URL>` on /authorize. The provider
      // only accepts a resource that has its own row, and rejects the request
      // with `invalid_target` before consent otherwise — so registration
      // succeeded, no consent or token was ever created, and the connector
      // reported a bare auth failure.
      resources: [`${baseUrl}/api/mcp`],
      // New clients are linked to every resource they may request; with the
      // per-client check on by default, an unlinked client is refused.
      clientRegistrationDefaultResources: [`${baseUrl}/api/mcp`],
      storeClientSecret: "hashed",
      cachedTrustedClients: new Set(
        process.env.TRUSTED_OAUTH_CLIENT_ID ? [process.env.TRUSTED_OAUTH_CLIENT_ID] : [],
      ),
    }),
  ],
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendVerificationEmail(user.email, url);
    },
  },
  user: {
    changeEmail: {
      enabled: true,
      sendChangeEmailVerification: async ({ newEmail, url }: { newEmail: string; url: string }) => {
        await sendChangeEmailVerification(newEmail, url);
      },
    },
  },
  trustedOrigins: [
    baseUrl,
    // Keep old fly.dev domain as trusted for backwards compatibility
    "https://convocados.fly.dev",
    // Allow local network access for mobile app development
    ...(process.env.TRUSTED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? []),
  ],
});

/**
 * Remove JWKS signing keys that were encrypted with a previous (now-rotated)
 * auth secret. Without this, rotating BETTER_AUTH_SECRET leaves undecryptable
 * keys in the `jwks` table and every session lookup throws
 * "Failed to decrypt private key" — the app looks like sign-in is broken.
 *
 * Runs lazily once per server process; subsequent calls share the same promise.
 * Safe to call on every auth request.
 */
let _authKeysHealthy: Promise<void> | null = null;
export function ensureAuthKeysHealthy(): Promise<void> {
  if (!_authKeysHealthy) {
    _authKeysHealthy = (async () => {
      const ctx = await auth.$context;
      const removed = await repairStaleJwks(ctx.secretConfig);
      if (removed > 0) {
        console.warn(
          `[auth] removed ${removed} JWKS key(s) that could not be decrypted with the current secret — a new signing key will be minted`,
        );
      }
    })().catch((err) => {
      console.error("[auth] JWKS self-heal failed (non-fatal)", err);
      // Allow a later request to retry.
      _authKeysHealthy = null;
    });
  }
  return _authKeysHealthy;
}

// Kick the self-heal off as soon as the module loads so page SSR (which reads
// sessions through auth.api.getSession) recovers without waiting for a request.
void ensureAuthKeysHealthy();
