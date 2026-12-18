/**
 * Magic-link sign-in was removed in #2326 (passkeys are the passwordless path).
 * These guards invert the old "magic link exists" assertions: every producer,
 * client, UI tab, bridge action, email sender and i18n key must stay gone.
 * Email verification / change-of-email emails and the mobile-callback endpoint
 * are deliberately kept — only the sign-in-by-link ceremony is gone.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../..");
const source = (path: string) => readFileSync(resolve(ROOT, path), "utf-8");
const LOCALES = ["en", "pt", "es", "fr", "de", "it"];

describe("magic-link removal — web producers", () => {
  it("registers no magic-link plugin or rate-limit rule in the auth server", () => {
    const authServer = source("src/lib/auth.server.ts");
    expect(authServer).not.toMatch(/magicLink|magic-link|sendMagicLinkEmail/i);
    // The methods that replace it are still configured.
    expect(authServer).toContain("emailAndPassword");
    expect(authServer).toContain("passkey(");
    expect(authServer).toContain("google:");
  });

  it("registers no magicLinkClient in the auth client", () => {
    const authClient = source("src/lib/auth.client.ts");
    expect(authClient).not.toMatch(/magicLink/i);
    expect(authClient).toContain("passkeyClient()");
  });

  it("has no magic-link email sender; verification emails remain", () => {
    const email = source("src/lib/email.server.ts");
    expect(email).not.toContain("sendMagicLinkEmail");
    expect(email).toContain("export async function sendVerificationEmail");
    expect(email).toContain("export async function sendChangeEmailVerification");
  });

  it("keeps the schema-generation config in sync with the auth server", () => {
    expect(source("scripts/auth-schema.config.ts")).not.toMatch(/magicLink/i);
  });

  it("exposes no magic-link bridge action and no magic-link endpoint call", () => {
    const bridge = source("src/pages/api/auth/mobile-native.ts");
    expect(bridge).not.toMatch(/magic-?link/i);
    for (const action of ["google-id-token", "email-signin", "email-signup", "refresh", "google-link", "passkey-signin-options", "passkey-signin"]) {
      expect(bridge).toContain(`"${action}"`);
    }
  });

  it("does not describe magic link as a credential in the credentials API or ADR 0040", () => {
    expect(source("src/pages/api/me/credentials.ts")).not.toMatch(/magic link/i);
    const adr = source("docs/adr/0040-account-credential-linking-and-merge.md");
    expect(adr).not.toMatch(/magic link is a sign-in mechanism/i);
    expect(adr).toMatch(/passkeys are the passwordless sign-in path/i);
  });
});

describe("magic-link removal — web UI and i18n", () => {
  it("renders one email/password form and no magic-link tab or call", () => {
    const form = source("src/components/SignInForm.tsx");
    expect(form).not.toMatch(/magicLink|magic-link/i);
    expect(form).not.toContain("<Tabs");
    expect(form).not.toContain("TabPanel");
    expect(form).toContain("signIn.email(");
    expect(form).toContain("signIn.passkey(");
    expect(form).toContain("signIn.social(");
    expect(form.match(/component="form"/g)).toHaveLength(1);
  });

  for (const locale of LOCALES) {
    it(`removes every magic-link key from the ${locale} locale`, () => {
      const keys = [...source(`src/lib/i18n/${locale}.ts`).matchAll(/^\s+(\w+):\s*"/gm)].map((m) => m[1]);
      expect(keys.filter((k) => /magicLink/i.test(k))).toEqual([]);
      expect(keys).not.toContain("sendingMagicLink");
      expect(keys).not.toContain("signInWithEmail");
      expect(keys).not.toContain("signInWithPassword");
      // The methods that remain must still be translatable in every locale.
      for (const kept of ["signInWithGoogle", "signInWithPasskey", "signIn", "email", "password"]) {
        expect(keys).toContain(kept);
      }
    });
  }
});

describe("magic-link removal — parity and docs", () => {
  it("no longer claims magic-link parity in the manifest or generated doc", () => {
    expect(source("feature-parity.yaml")).not.toContain("email-magic-link");
    expect(source("docs/feature-parity.md")).not.toMatch(/email magic link/i);
  });
});

describe("magic-link removal — Android", () => {
  it("has no MAGIC_LINK mode, sender or result type in the login screen/manager", () => {
    const login = source("android-app/app/src/main/java/dev/convocados/ui/screen/login/LoginScreen.kt");
    expect(login).not.toMatch(/MAGIC_LINK|sendMagicLink|onSendMagicLink|magic_link/i);
    const manager = source("android-app/app/src/main/java/dev/convocados/data/auth/AuthManager.kt");
    expect(manager).not.toMatch(/MagicLink|magic-link/i);
    // The mobile-callback receiver and its PKCE storage are kept (Wear E2E,
    // demo script and browser redirect still use them).
    expect(manager).toContain("handleCallback");
    expect(source("android-app/app/src/main/java/dev/convocados/data/auth/TokenStore.kt")).toContain("getPkceVerifier");
  });

  for (const locale of ["values", "values-pt", "values-es", "values-fr", "values-de", "values-it"]) {
    it(`removes magic-link strings from ${locale}`, () => {
      expect(source(`android-app/app/src/main/res/${locale}/strings.xml`)).not.toMatch(/magic_link/i);
    });
  }
});

describe("magic-link removal — runtime surfaces", () => {
  it("has no live magic-link endpoint, client method or email export", async () => {
    const { auth } = await import("~/lib/auth.server");
    const api = auth.api as unknown as Record<string, unknown>;
    expect(api.signInMagicLink).toBeUndefined();
    expect(typeof api.signInEmail).toBe("function");

    const email = (await import("~/lib/email.server")) as unknown as Record<string, unknown>;
    expect(email.sendMagicLinkEmail).toBeUndefined();
  });
});
