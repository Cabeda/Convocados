import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useMemo } from "react";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const mockListPasskeys = vi.fn();
const mockAddPasskey = vi.fn().mockResolvedValue({ data: { id: "pk-new" }, error: null });
const mockDeletePasskey = vi.fn().mockResolvedValue({ data: { status: true }, error: null });
const mockUpdatePasskey = vi.fn().mockResolvedValue({ data: { status: true }, error: null });

vi.mock("~/lib/auth.client", () => ({
  authClient: {
    linkSocial: vi.fn().mockResolvedValue({ data: { redirect: true }, error: null }),
    signOut: vi.fn(),
    useListPasskeys: () => mockListPasskeys(),
    passkey: {
      addPasskey: (...a: unknown[]) => mockAddPasskey(...a),
      deletePasskey: (...a: unknown[]) => mockDeletePasskey(...a),
      updatePasskey: (...a: unknown[]) => mockUpdatePasskey(...a),
    },
  },
}));

vi.mock("~/lib/useT", () => ({
  useT: () => {
    const t = (key: string, params?: Record<string, string | number>) => {
      const dict: Record<string, string> = {
        linkedSignIns: "Sign-in methods",
        linkedSignInsDesc: "Password and social accounts you can use to sign in.",
        credentialPassword: "Password",
        credentialGoogle: "Google",
        linkGoogleBtn: "Link Google",
        unlinkCredentialBtn: "Remove",
        onlyCredentialHint: "This is your only sign-in method.",
        credentialUnlinked: "Sign-in method removed.",
        credentialUnlinkError: "Could not remove sign-in method.",
        credentialLoadError: "Could not load sign-in methods.",
        mergeConfirmTitle: "Merge accounts?",
        mergeConfirmDesc:
          "This Google sign-in belongs to another Convocados account ({email}, created {date}).",
        mergeConfirmBtn: "Merge accounts",
        mergeCancelBtn: "Cancel",
        mergeSuccess: "Accounts merged.",
        linkGoogleSuccess: "Google linked to your account.",
        linkGoogleError: "Could not link Google. Try again.",
        passkeysTitle: "Passkeys",
        passkeyFallback: "Passkey",
        addPasskeyBtn: "Add a passkey",
        deletePasskeyBtn: "Remove passkey",
        renamePasskeyBtn: "Rename",
        passkeyNameLabel: "New name",
        passkeyAdded: "Passkey added.",
        passkeyAddError: "Could not add a passkey. Try again.",
        passkeyLoadError: "Could not load passkeys.",
        passkeyDeleteError: "Could not remove passkey.",
        passkeyDeleted: "Passkey removed.",
        passkeyRenamed: "Passkey renamed.",
        passkeyRenameError: "Could not rename passkey.",
      };
      let s = dict[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
      }
      return s;
    };
    return useMemo(() => t, []);
  },
}));

import { LinkedCredentialsSection } from "~/components/LinkedCredentialsSection";
import { authClient } from "~/lib/auth.client";

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function credentialsResponse(credentials: unknown[]) {
  return json({ credentials });
}

function pendingMergeResponse(pending: unknown) {
  return json({ pendingMerge: pending });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAddPasskey.mockResolvedValue({ data: { id: "pk-new" }, error: null });
  mockDeletePasskey.mockResolvedValue({ data: { status: true }, error: null });
  mockUpdatePasskey.mockResolvedValue({ data: { status: true }, error: null });
  mockListPasskeys.mockReturnValue({ data: [], isPending: false });
  (window as any).PublicKeyCredential = {};
  window.history.replaceState({}, "", "/users/u1");
});

afterEach(() => {
  cleanup();
});

describe("LinkedCredentialsSection", () => {
  it("lists password and google credentials with remove buttons when more than one", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("pending-merge")) return Promise.resolve(pendingMergeResponse(null));
      return Promise.resolve(
        credentialsResponse([
          { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
          { id: "a2", providerId: "google", accountId: "sub1", issuer: "https://accounts.google.com", createdAt: "2026-01-02T00:00:00Z" },
        ]),
      );
    });

    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Password")).toBeInTheDocument());
    expect(screen.getByText("Google")).toBeInTheDocument();
    expect(screen.getAllByText("Remove")).toHaveLength(2);
    expect(screen.queryByText("Link Google")).not.toBeInTheDocument();
  });

  it("shows only-credential hint and hides remove when sole credential", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("pending-merge")) return Promise.resolve(pendingMergeResponse(null));
      return Promise.resolve(
        credentialsResponse([
          { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
        ]),
      );
    });

    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("This is your only sign-in method.")).toBeInTheDocument());
    expect(screen.queryByText("Remove")).not.toBeInTheDocument();
    expect(screen.getByText("Link Google")).toBeInTheDocument();
  });

  it("opens merge interstitial when a pending merge exists", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("pending-merge")) {
        return Promise.resolve(
          pendingMergeResponse({
            absorbedUserId: "u2",
            absorbedEmail: "absorbed@gmail.com",
            absorbedName: "Absorbed",
            absorbedCreatedAt: "2026-01-01T00:00:00Z",
            absorbedEventCount: 2,
            providerId: "google",
            accountId: "sub-conflict",
          }),
        );
      }
      return Promise.resolve(
        credentialsResponse([
          { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
        ]),
      );
    });

    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() =>
      expect(screen.getByText("Merge accounts?")).toBeInTheDocument(),
    );
    expect(screen.getByText(/absorbed@gmail\.com/)).toBeInTheDocument();
    expect(screen.getByText("Merge accounts")).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
  });

  it("calls linkSocial when Link Google is clicked", async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("pending-merge")) return Promise.resolve(pendingMergeResponse(null));
      return Promise.resolve(
        credentialsResponse([
          { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
        ]),
      );
    });

    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Link Google")).toBeInTheDocument());
    await user.click(screen.getByText("Link Google"));
    await waitFor(() =>
      expect(authClient.linkSocial).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "google" }),
      ),
    );
  });
});

describe("LinkedCredentialsSection — passkeys (#2311)", () => {
  function mockCredentialsFetch(credentials: unknown[]) {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes("pending-merge")) return Promise.resolve(pendingMergeResponse(null));
      return Promise.resolve(json({ credentials, passkeyCount: 0 }));
    });
  }

  it("lists a passkey by stored name, falling back to the authenticator name then 'Passkey'", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockListPasskeys.mockReturnValue({
      data: [
        { id: "pk1", name: "My iPhone", aaguid: "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4" },
        { id: "pk2", name: null, aaguid: "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4" },
        { id: "pk3", name: null, aaguid: "00000000-0000-0000-0000-000000000000" },
      ],
      isPending: false,
    });
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("My iPhone")).toBeInTheDocument());
    expect(screen.getByText("Google Password Manager")).toBeInTheDocument();
    expect(screen.getByText("Passkey")).toBeInTheDocument();
  });

  it("adds a passkey via addPasskey when the button is clicked", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await user.click(await screen.findByText("Add a passkey"));
    await waitFor(() => expect(mockAddPasskey).toHaveBeenCalled());
  });

  it("renames a passkey via updatePasskey", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockListPasskeys.mockReturnValue({
      data: [{ id: "pk1", name: "Old name", aaguid: null }],
      isPending: false,
    });
    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Old name")).toBeInTheDocument());
    await user.click(screen.getByText("Rename"));
    const input = await screen.findByLabelText("New name");
    await user.clear(input);
    await user.type(input, "New name");
    await user.click(screen.getByText("Rename"));
    await waitFor(() =>
      expect(mockUpdatePasskey).toHaveBeenCalledWith({ id: "pk1", name: "New name" }),
    );
  });

  it("deletes a passkey via deletePasskey when another method remains", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockListPasskeys.mockReturnValue({
      data: [{ id: "pk1", name: "My iPhone", aaguid: null }],
      isPending: false,
    });
    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await user.click(await screen.findByText("Remove passkey"));
    await waitFor(() => expect(mockDeletePasskey).toHaveBeenCalledWith({ id: "pk1" }));
  });

  it("passkey as sole method: delete hidden with hint, credential remove shown nowhere when no credentials", async () => {
    mockCredentialsFetch([]);
    mockListPasskeys.mockReturnValue({
      data: [{ id: "pk1", name: "Only key", aaguid: null }],
      isPending: false,
    });
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Only key")).toBeInTheDocument());
    expect(screen.queryByText("Remove passkey")).toBeNull();
    expect(screen.getByText("This is your only sign-in method.")).toBeInTheDocument();
  });

  it("a failed rename reports the rename error, not the delete error", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockListPasskeys.mockReturnValue({
      data: [{ id: "pk1", name: "Old name", aaguid: null }],
      isPending: false,
    });
    mockUpdatePasskey.mockResolvedValue({ data: null, error: { code: "FAILED_TO_UPDATE_PASSKEY", message: "nope", status: 400 } });
    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Old name")).toBeInTheDocument());
    await user.click(screen.getByText("Rename"));
    const input = await screen.findByLabelText("New name");
    await user.clear(input);
    await user.type(input, "New name");
    await user.click(screen.getByText("Rename"));
    await waitFor(() => expect(screen.getByText("Could not rename passkey.")).toBeInTheDocument());
  });

  it("Cancel exits rename edit mode without calling updatePasskey", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockListPasskeys.mockReturnValue({
      data: [{ id: "pk1", name: "Old name", aaguid: null }],
      isPending: false,
    });
    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Old name")).toBeInTheDocument());
    await user.click(screen.getByText("Rename"));
    expect(await screen.findByLabelText("New name")).toBeInTheDocument();
    await user.click(screen.getByText("Cancel"));
    await waitFor(() => expect(screen.queryByLabelText("New name")).toBeNull());
    expect(mockUpdatePasskey).not.toHaveBeenCalled();
  });

  it("a cancelled add-passkey sheet is silent (real cancel code)", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockAddPasskey.mockResolvedValue({
      data: null,
      error: { code: "ERROR_CEREMONY_ABORTED", message: "cancelled", status: 400 },
    });
    const user = userEvent.setup();
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await user.click(await screen.findByText("Add a passkey"));
    await waitFor(() => expect(mockAddPasskey).toHaveBeenCalled());
    expect(screen.queryByText("Could not add a passkey. Try again.")).toBeNull();
  });

  it("credential + passkey = two methods: credential Remove is shown (not sole)", async () => {
    mockCredentialsFetch([
      { id: "a1", providerId: "credential", accountId: "u1", issuer: "local:credential", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    mockListPasskeys.mockReturnValue({
      data: [{ id: "pk1", name: "My iPhone", aaguid: null }],
      isPending: false,
    });
    render(<LinkedCredentialsSection profilePath="/users/u1" />);
    await waitFor(() => expect(screen.getByText("Password")).toBeInTheDocument());
    expect(screen.getByText("Remove")).toBeInTheDocument();
    expect(screen.queryByText("This is your only sign-in method.")).toBeNull();
  });
});
