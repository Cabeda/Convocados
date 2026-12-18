/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck -- component test type suppression for @testing-library/react screen exports
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

const mockSignInPasskey = vi.fn();
const mockSignInEmail = vi.fn().mockResolvedValue({ error: null });
const mockSignInSocial = vi.fn().mockResolvedValue({ data: null, error: null });

vi.mock("~/lib/auth.client", () => ({
  signIn: {
    email: (...a: unknown[]) => mockSignInEmail(...a),
    social: (...a: unknown[]) => mockSignInSocial(...a),
    passkey: (...a: unknown[]) => mockSignInPasskey(...a),
  },
}));

vi.mock("~/lib/useT", () => ({
  useT: () => (key: string) => key,
}));

import { SignInForm } from "~/components/SignInForm";

const originalPKC = (window as any).PublicKeyCredential;

function stubPasskeySupport(conditional: boolean) {
  (window as any).PublicKeyCredential = {
    isConditionalMediationAvailable: vi.fn().mockResolvedValue(conditional),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSignInPasskey.mockResolvedValue({ data: { session: {}, user: {} }, error: null });
  stubPasskeySupport(false);
});

afterEach(() => {
  cleanup();
  (window as any).PublicKeyCredential = originalPKC;
});

describe("SignInForm passkey (#2311)", () => {
  it("hides the passkey button when WebAuthn is unsupported — today's UI unchanged", async () => {
    delete (window as any).PublicKeyCredential;
    render(<SignInForm callbackURL="/dashboard" />);
    expect(screen.queryByRole("button", { name: /signInWithPasskey/ })).toBeNull();
    await waitFor(() => expect(mockSignInPasskey).not.toHaveBeenCalled());
  });

  it("shows the button when supported and signs in via signIn.passkey, honouring onSuccess", async () => {
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<SignInForm callbackURL="/dashboard" onSuccess={onSuccess} />);
    const btn = await screen.findByRole("button", { name: /signInWithPasskey/ });
    await user.click(btn);
    await waitFor(() => expect(mockSignInPasskey).toHaveBeenCalled());
    expect(mockSignInPasskey.mock.calls[0][0]?.autoFill).not.toBe(true);
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });

  it("starts conditional UI (autofill) on mount only when mediation is available", async () => {
    stubPasskeySupport(true);
    const onSuccess = vi.fn();
    render(<SignInForm callbackURL="/dashboard" onSuccess={onSuccess} />);
    await waitFor(() => expect(mockSignInPasskey).toHaveBeenCalledWith({ autoFill: true }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });

  it.each(["AUTH_CANCELLED", "ERROR_CEREMONY_ABORTED", "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY"])(
    "swallows %s (real SimpleWebAuthn cancel codes) without an error alert",
    async (code) => {
    mockSignInPasskey.mockResolvedValue({
      data: null,
      error: { code, message: "cancelled", status: 400 },
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<SignInForm callbackURL="/dashboard" onSuccess={onSuccess} />);
    await user.click(await screen.findByRole("button", { name: /signInWithPasskey/ }));
    await waitFor(() => expect(mockSignInPasskey).toHaveBeenCalled());
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([undefined, () => {}])(
    "a non-cancel passkey failure shows the passkey error, never the password error (onSuccess=%s)",
    async (onSuccess) => {
      mockSignInPasskey.mockResolvedValue({
        data: null,
        error: { code: "UNKNOWN_ERROR", message: "boom", status: 500 },
      });
      const user = userEvent.setup();
      render(<SignInForm callbackURL="/dashboard" onSuccess={onSuccess} />);
      await user.click(await screen.findByRole("button", { name: /signInWithPasskey/ }));
      await waitFor(() => expect(screen.getByText("passkeySignInError")).toBeInTheDocument());
      expect(screen.queryByText("authError")).toBeNull();
    },
  );

  it("appends the webauthn token to autocomplete on email and password inputs", async () => {
    render(<SignInForm callbackURL="/dashboard" />);
    const emailInput = document.querySelector('input[type="email"]');
    expect(emailInput?.getAttribute("autocomplete")).toBe("email webauthn");
    const passwordInput = document.querySelector('input[type="password"]');
    expect(passwordInput?.getAttribute("autocomplete")).toBe("current-password webauthn");
  });
});

describe("SignInForm — magic link removed (#2326)", () => {
  it("renders no tabs and no magic-link submit; the password form is always visible", () => {
    render(<SignInForm callbackURL="/dashboard" />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByText(/magicLink/)).toBeNull();
    expect(document.querySelectorAll("form")).toHaveLength(1);
    expect(document.querySelector('input[type="password"]')).toBeInTheDocument();
  });

  it("still signs in with email/password through the one remaining form", async () => {
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<SignInForm callbackURL="/dashboard" onSuccess={onSuccess} />);
    await user.type(screen.getByLabelText("email"), "a@b.com");
    await user.type(screen.getByLabelText("password"), "secret");
    await user.click(screen.getByRole("button", { name: /^signIn$/ }));
    await waitFor(() => expect(mockSignInEmail).toHaveBeenCalledWith({ email: "a@b.com", password: "secret" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  });
});
