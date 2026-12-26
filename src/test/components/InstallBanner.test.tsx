import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { InstallBanner } from "~/components/ResponsiveLayout";
import { stubPushBrowser } from "./pushBrowser";
import { INSTALL_BANNER_DISMISS_KEY } from "~/lib/pushPrompt";

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";

const originalInstall = Object.getOwnPropertyDescriptor(navigator, "install");

function stubWebInstall(impl: () => Promise<void> = async () => {}) {
  const install = vi.fn(impl);
  Object.defineProperty(navigator, "install", { configurable: true, value: install });
  return install;
}

function clearWebInstall() {
  if (originalInstall) {
    Object.defineProperty(navigator, "install", originalInstall);
  } else {
    delete (navigator as Navigator & { install?: unknown }).install;
  }
}

function fireBeforeInstallPrompt(outcome: "accepted" | "dismissed" = "accepted") {
  const prompt = vi.fn(async () => {});
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  });
  act(() => { window.dispatchEvent(event); });
  return { prompt, event };
}

function domError(name: string): Error {
  return Object.assign(new Error(name), { name });
}

const hiddenInstallButton = () =>
  waitFor(() => expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument());

beforeEach(() => {
  localStorage.clear();
  stubPushBrowser({ permission: "default", standalone: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearWebInstall();
});

describe("InstallBanner — Web Install API progressive enhancement", () => {
  it("shows the banner without beforeinstallprompt and installs via navigator.install()", async () => {
    const install = stubWebInstall();
    renderWithTheme(<InstallBanner />);

    const button = await screen.findByRole("button", { name: "Install" });
    expect(install).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(button); });

    expect(install).toHaveBeenCalledTimes(1);
    await hiddenInstallButton();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).toBeNull();
  });

  it("keeps the beforeinstallprompt fallback unchanged when the Web Install API is absent", async () => {
    clearWebInstall();
    renderWithTheme(<InstallBanner />);
    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();

    const { prompt, event } = fireBeforeInstallPrompt("accepted");
    expect(event.defaultPrevented).toBe(true);
    const button = await screen.findByRole("button", { name: "Install" });

    await act(async () => { fireEvent.click(button); });

    expect(prompt).toHaveBeenCalledTimes(1);
    await hiddenInstallButton();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).toBeNull();
  });

  it("keeps the banner after a dismissed beforeinstallprompt outcome", async () => {
    clearWebInstall();
    renderWithTheme(<InstallBanner />);
    const { prompt } = fireBeforeInstallPrompt("dismissed");
    const button = await screen.findByRole("button", { name: "Install" });

    await act(async () => { fireEvent.click(button); });

    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
  });

  it("falls back to a deferred beforeinstallprompt when navigator.install() is rejected", async () => {
    const install = stubWebInstall(async () => { throw domError("NotAllowedError"); });
    renderWithTheme(<InstallBanner />);
    const { prompt } = fireBeforeInstallPrompt("accepted");
    const button = await screen.findByRole("button", { name: "Install" });

    await act(async () => { fireEvent.click(button); });

    expect(install).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledTimes(1);
    await hiddenInstallButton();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).toBeNull();
  });

  it("retires the banner for the cooldown when navigator.install() fails with no fallback", async () => {
    stubWebInstall(async () => { throw domError("NotAllowedError"); });
    renderWithTheme(<InstallBanner />);
    const button = await screen.findByRole("button", { name: "Install" });

    await act(async () => { fireEvent.click(button); });

    await hiddenInstallButton();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).not.toBeNull();
  });

  it("retires the banner when the Web Install API and the deferred prompt both reject", async () => {
    stubWebInstall(async () => { throw domError("NotAllowedError"); });
    renderWithTheme(<InstallBanner />);
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: vi.fn(async () => { throw domError("NotAllowedError"); }),
      userChoice: Promise.resolve({ outcome: "accepted" as const }),
    });
    act(() => { window.dispatchEvent(event); });
    const button = await screen.findByRole("button", { name: "Install" });

    await act(async () => { fireEvent.click(button); });

    await hiddenInstallButton();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).not.toBeNull();
  });

  it("keeps the banner for a retry when the visitor aborts the install dialog", async () => {
    stubWebInstall(async () => { throw domError("AbortError"); });
    renderWithTheme(<InstallBanner />);
    const button = await screen.findByRole("button", { name: "Install" });

    await act(async () => { fireEvent.click(button); });

    expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).toBeNull();
  });

  it("hides the banner on appinstalled", async () => {
    stubWebInstall();
    renderWithTheme(<InstallBanner />);
    await screen.findByRole("button", { name: "Install" });

    act(() => { window.dispatchEvent(new Event("appinstalled")); });

    await hiddenInstallButton();
  });

  it("records the dismissal cooldown when the close button is clicked", async () => {
    stubWebInstall();
    renderWithTheme(<InstallBanner />);
    await screen.findByRole("button", { name: "Install" });

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    await hiddenInstallButton();
    expect(localStorage.getItem(INSTALL_BANNER_DISMISS_KEY)).not.toBeNull();
  });

  it("leaves the iOS share-sheet flow untouched even when the API exists", async () => {
    stubWebInstall();
    stubPushBrowser({ userAgent: IPHONE_UA, permission: "default", standalone: false });
    renderWithTheme(<InstallBanner />);

    expect(await screen.findByText(/Add to your home screen first/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  });

  it("stays quiet when already installed in standalone mode", () => {
    stubWebInstall();
    stubPushBrowser({ permission: "default", standalone: true });
    renderWithTheme(<InstallBanner />);

    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  });

  it("stays quiet during the dismissal cooldown", () => {
    stubWebInstall();
    localStorage.setItem(INSTALL_BANNER_DISMISS_KEY, String(Date.now()));
    renderWithTheme(<InstallBanner />);

    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  });

  it("stays quiet when push notifications are already granted", () => {
    stubWebInstall();
    stubPushBrowser({ permission: "granted", standalone: false });
    renderWithTheme(<InstallBanner />);

    expect(screen.queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
  });
});
