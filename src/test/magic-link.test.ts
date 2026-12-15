import { describe, it, expect } from "vitest";
import en from "~/lib/i18n/en";
import pt from "~/lib/i18n/pt";
import es from "~/lib/i18n/es";
import fr from "~/lib/i18n/fr";
import de from "~/lib/i18n/de";
import itLocale from "~/lib/i18n/it";

// Regression suite for #2326: magic-link sign-in is removed everywhere.
// Email/password (with verification emails), Google, and passkeys are the
// complete sign-in set; passkeys are the passwordless path. This file used
// to assert the magic-link surface existed — it now asserts it is gone, so
// re-adding the plugin, client method, email sender, or i18n keys fails.
// auth.server and email.server are imported for real (below) so the
// absence assertions check the shipped modules, not stubs.
describe("Magic-link sign-in removed (#2326)", () => {
  it("has no magic-link i18n keys in any locale", () => {
    const locales = { en, pt, es, fr, de, it: itLocale } as const;
    for (const [name, messages] of Object.entries(locales)) {
      const record = messages as unknown as Record<string, unknown>;
      for (const key of [
        "magicLinkTitle",
        "magicLinkDesc",
        "magicLinkBtn",
        "sendingMagicLink",
        "magicLinkSent",
        "magicLinkError",
        "signInWithEmail",
        "signInWithPassword",
      ]) {
        expect(record[key], `${name}.${key}`).toBeUndefined();
      }
    }
  });

  it("does not register the magicLink plugin on the auth server", async () => {
    const { auth } = await import("~/lib/auth.server");
    expect(auth).toBeDefined();
    expect((auth.api as unknown as Record<string, unknown>).signInMagicLink).toBeUndefined();
  });

  it("does not expose signIn.magicLink on the auth client", async () => {
    const { signIn } = await import("~/lib/auth.client");
    expect(signIn).toBeDefined();
    expect((signIn as unknown as Record<string, unknown>).magicLink).toBeUndefined();
    // The surviving methods stay: this is a removal, not a sign-in outage.
    expect(typeof signIn.email).toBe("function");
    expect(typeof signIn.passkey).toBe("function");
  });

  it("no longer exports sendMagicLinkEmail, while verification emails stay", async () => {
    const emailServer = await import("~/lib/email.server");
    expect((emailServer as unknown as Record<string, unknown>).sendMagicLinkEmail).toBeUndefined();
    expect(typeof emailServer.sendVerificationEmail).toBe("function");
    expect(typeof emailServer.sendChangeEmailVerification).toBe("function");
  });
});
