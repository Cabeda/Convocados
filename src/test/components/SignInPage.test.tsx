/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

// Mock auth.client BEFORE importing the component
const mockSignInEmail = vi.fn();
const mockSignInSocial = vi.fn();
const mockUseSession = vi.fn();

vi.mock("~/lib/auth.client", () => ({
  signIn: {
    email: (...args: unknown[]) => mockSignInEmail(...args),
    social: (...args: unknown[]) => mockSignInSocial(...args),
  },
  useSession: () => mockUseSession(),
}));

vi.mock("~/lib/i18n", () => ({
  detectLocale: () => "en",
}));

vi.mock("~/lib/useT", () => ({
  useT: () => (key: string) => key,
  useLocale: () => ({ locale: "en", setLocale: () => {}, t: (key: string) => key }),
}));

import SignInPage from "~/components/SignInPage";

function renderAtUrl(path: string) {
  window.history.replaceState(null, "", path);
  return render(<SignInPage />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  // Default: not signed in, no pending state
  mockUseSession.mockReturnValue({ data: null, isPending: false });
  mockSignInEmail.mockResolvedValue({ error: null });
  mockSignInSocial.mockResolvedValue({ redirect: true, url: "https://google.test" });
});

describe("SignInPage — magic-link sign-in removed (#2326)", () => {
  it("renders email/password directly with no tabs and no magic-link affordance", () => {
    renderAtUrl("/auth/signin?callbackURL=/events/abc");
    // Password form is present on first render — no tab click needed.
    expect(document.querySelector('input[type="password"]')).toBeInTheDocument();
    expect(document.querySelector('input[type="email"]')).toBeInTheDocument();
    // No tab strip and no magic-link button anywhere in the form.
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByText(/magicLinkBtn/)).toBeNull();
    expect(screen.queryByText(/sendingMagicLink/)).toBeNull();
    // Surviving methods stay on screen.
    expect(screen.getByTestId("google-signin")).toBeInTheDocument();
  });
});

describe("SignInPage — form guard against pre-hydration GET submit", () => {
  it("renders a <form> with explicit method='post' (not the default 'get')", () => {
    renderAtUrl("/auth/signin?callbackURL=/events/abc");
    const form = document.querySelector("form");
    expect(form).toBeInTheDocument();
    expect(form?.getAttribute("method")?.toLowerCase()).toBe("post");
  });

  it("does not leak the current URL as the form action (password would otherwise be appended to the signin URL on native submit)", () => {
    renderAtUrl("/auth/signin?callbackURL=/events/abc");
    const form = document.querySelector("form");
    const action = form?.getAttribute("action") ?? "";
    // action must not be the current page URL (which would put ?email=...&password=... in the query string)
    expect(action).not.toContain("/auth/signin");
    expect(action).not.toContain("callbackURL=");
  });
});

describe("SignInPage — postLoginURL computation", () => {
  it("uses the callbackURL when present (not the /dashboard default)", () => {
    renderAtUrl("/auth/signin?callbackURL=/events/abc");
    // The form's no-op action should resolve back to itself or a no-op, never to /dashboard
    // The actual postLoginURL is computed inside the component; we can inspect the rendered
    // <a href="/auth/signup?callbackURL=..."> to confirm the callbackURL is propagated
    const signupLink = screen.getByRole("link", { name: /signUp/ });
    expect(signupLink.getAttribute("href")).toContain("callbackURL=%2Fevents%2Fabc");
  });

  it("falls back to a /-derived dashboard default when callbackURL is missing", () => {
    renderAtUrl("/auth/signin");
    const signupLink = screen.getByRole("link", { name: /signUp/ });
    // /auth/signin without callbackURL → default is "/" → propagated as-is
    expect(signupLink.getAttribute("href")).toContain("callbackURL=%2F");
  });
});

describe("SignInPage — warn log when callbackURL is missing", () => {
  it("logs a warn when the user lands on /auth/signin without a callbackURL", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderAtUrl("/auth/signin");
    expect(warnSpy).toHaveBeenCalled();
    const warnCall = warnSpy.mock.calls.find((c) =>
      String(c[0] ?? "").includes("callbackURL"),
    );
    expect(warnCall).toBeDefined();
    warnSpy.mockRestore();
  });

  it("does not log a warn when the callbackURL is present", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderAtUrl("/auth/signin?callbackURL=/events/abc");
    const warnCall = warnSpy.mock.calls.find((c) =>
      String(c[0] ?? "").includes("callbackURL"),
    );
    expect(warnCall).toBeUndefined();
    warnSpy.mockRestore();
  });
});

describe("SignInPage — an OAuth authorization request is resumed, not dropped", () => {
  // better-auth sends the user here with the signed authorization request.
  // Falling through to the dashboard loses it: no code is ever issued and the
  // client (Claude.ai, ChatGPT) reports "Authentication failed".
  const OAUTH_QUERY =
    "response_type=code&client_id=abc&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&scope=openid&sig=deadbeef";

  it("returns to the authorization endpoint after sign-in", () => {
    renderAtUrl(`/auth/signin?${OAUTH_QUERY}`);
    const href = screen.getByRole("link", { name: /signUp/ }).getAttribute("href") ?? "";
    expect(href).toContain(encodeURIComponent("/api/auth/oauth2/authorize?"));
    expect(href).toContain("client_id%3Dabc");
    expect(href).not.toContain("callbackURL=%2Fdashboard");
  });

  it("does not offer the destination fallback during an OAuth request", () => {
    renderAtUrl(`/auth/signin?${OAUTH_QUERY}`);
    expect(screen.queryByTestId("post-login-fallback")).toBeNull();
  });
});

describe("SignInPage — Google sign-in forwards callbackURL", () => {
  it("calls signIn.social with the callbackURL from the URL", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    renderAtUrl("/auth/signin?callbackURL=/events/abc");

    const googleButton = screen.getByRole("button", { name: /signInWithGoogle/ });
    await user.click(googleButton);

    expect(mockSignInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/events/abc",
    });
  });
});

// Regression: the old guard (startsWith("/") && !startsWith("//")) allowed
// backslash-normalized protocol-relative URLs, so a crafted sign-in link could
// bounce an authenticated user to another origin. Every rejected payload must
// reach the sign-in callers as the safe /dashboard default.
describe("SignInPage — callbackURL open-redirect hardening", () => {
  it.each([
    ["protocol-relative", "//evil.com"],
    ["backslash", "/\\evil.com"],
    ["mixed backslash", "/\\/evil.com"],
    ["absolute", "https://evil.com/steal"],
    ["javascript", "javascript:alert(1)"],
  ])("sanitizes a %s callbackURL before it reaches sign-in", async (_label, payload) => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    renderAtUrl(`/auth/signin?callbackURL=${encodeURIComponent(payload)}`);

    await user.click(screen.getByRole("button", { name: /signInWithGoogle/ }));

    expect(mockSignInSocial).toHaveBeenCalledWith({
      provider: "google",
      callbackURL: "/dashboard",
    });
  });

  it("does not leak the rejected payload into the sign-up link", () => {
    renderAtUrl(`/auth/signin?callbackURL=${encodeURIComponent("/\\evil.com")}`);
    const href = screen.getByRole("link", { name: /signUp/ }).getAttribute("href") ?? "";
    expect(href).not.toContain("evil.com");
  });
});
