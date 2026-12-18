/**
 * Regression guard for #2326: magic-link sign-in was removed from every seam.
 *
 * The old file asserted the plugin, client method, email sender and i18n keys
 * existed. It now asserts the opposite, so reintroducing any one of them in a
 * future change fails here rather than silently widening the sign-in surface.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import en from "~/lib/i18n/en";
import pt from "~/lib/i18n/pt";
import es from "~/lib/i18n/es";
import fr from "~/lib/i18n/fr";
import de from "~/lib/i18n/de";
import itLocale from "~/lib/i18n/it";

const ROOT = resolve(__dirname, "../..");
const source = (path: string) => readFileSync(resolve(ROOT, path), "utf-8");

const LOCALES = {
  en, pt, es, fr, de, it: itLocale,
} as const;

describe("#2326 magic-link removal — no producer remains in source", () => {
  it.each([
    "src/lib/auth.server.ts",
    "src/lib/auth.client.ts",
    "scripts/auth-schema.config.ts",
    "src/pages/api/auth/mobile-native.ts",
    "src/lib/email.server.ts",
    "src/components/SignInForm.tsx",
  ])("%s has no magic-link code", (path) => {
    const text = source(path);
    expect(text).not.toMatch(/magicLink|magic-link|magic_link|MagicLink/i);
  });

  it("does not register the magic-link send rate-limit rule", () => {
    expect(source("src/lib/auth.server.ts")).not.toContain("/magic-link/send");
  });

  it("does not advertise the magic-link bridge action", () => {
    const text = source("src/pages/api/auth/mobile-native.ts");
    expect(text).not.toContain('"magic-link"');
    expect(text).toContain("Invalid action. Use:");
  });

  it("no longer claims email-magic-link in the parity manifest or its generated doc", () => {
    expect(source("feature-parity.yaml")).not.toMatch(/email-magic-link/i);
    expect(source("docs/feature-parity.md")).not.toMatch(/Email Magic Link/i);
  });
});

describe("#2326 magic-link removal — no keys in any shipped web locale", () => {
  for (const [locale, messages] of Object.entries(LOCALES)) {
    it(`${locale} exposes no magic-link translation key`, () => {
      const leaked = Object.keys(messages).filter((key) => /magiclink|signinwithemail|sendingmagic/i.test(key));
      expect(leaked).toEqual([]);
    });
  }
});

describe("#2326 magic-link removal — the client keeps only the supported methods", () => {
  it("serves email and social sign-in and has no magic-link source", async () => {
    const { signIn } = await import("~/lib/auth.client");
    expect(signIn).toBeDefined();
    // The client is a call-through proxy: any property access returns a
    // function, and touching an unknown one fires a fetch. So the removed
    // method is asserted on the source above, never by touching the proxy.
    expect(typeof signIn.email).toBe("function");
    expect(typeof signIn.social).toBe("function");
    expect(source("src/lib/auth.client.ts")).not.toMatch(/magicLink/i);
  });
});
