import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { renderWithTheme } from "../render";
import { NotificationSettingsSection } from "~/components/NotificationSettingsSection";
import { stubPushBrowser } from "./pushBrowser";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubPrefsFetch() {
  return vi.fn(async () => new Response("{}", { status: 200 }));
}

describe("NotificationSettingsSection — device state", () => {
  it("shows this device's push state alongside the account settings", async () => {
    stubPushBrowser({ hasSubscription: false, permission: "default" });
    vi.stubGlobal("fetch", stubPrefsFetch());

    renderWithTheme(<NotificationSettingsSection />);

    expect(await screen.findByText("This device")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /enable on this device/i })).toBeInTheDocument();
  });

  it("refuses to claim the device is on when it is not subscribed", async () => {
    stubPushBrowser({ hasSubscription: false, permission: "default" });
    vi.stubGlobal("fetch", stubPrefsFetch());

    renderWithTheme(<NotificationSettingsSection />);

    expect(await screen.findByText(/notifications are off on this device/i)).toBeInTheDocument();
  });
});

describe("NotificationSettingsSection — organizer digest", () => {
  it("scopes the daily summary copy to the games a user organizes", async () => {
    // A player organizes nothing, so the switch is inert for them; the copy has
    // to say so instead of promising a delivery it cannot make.
    stubPushBrowser({ hasSubscription: false, permission: "default" });
    vi.stubGlobal("fetch", stubPrefsFetch());

    renderWithTheme(<NotificationSettingsSection />);

    expect(await screen.findByText(/for games I organize/i)).toBeInTheDocument();
    expect(screen.getByText(/applies only to games you organize/i)).toBeInTheDocument();
  });

  it("disables the daily summary controls while push is off", async () => {
    stubPushBrowser({ hasSubscription: false, permission: "default" });
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ pushEnabled: false, digestMode: true, digestTime: "09:00" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })));

    renderWithTheme(<NotificationSettingsSection />);

    const toggle = await screen.findByRole("switch", { name: /for games I organize/i });
    expect(toggle).toBeDisabled();
    expect(screen.getByLabelText("Summary time")).toBeDisabled();
  });

  it("persists a changed summary time with the browser zone on blur", async () => {
    stubPushBrowser({ hasSubscription: false, permission: "default" });
    const puts: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const put = String(input) === "/api/me/notification-preferences" && init?.method === "PUT";
      if (put) puts.push(JSON.parse(String(init.body)));
      const body = put ? {} : { digestMode: true, digestTime: "09:00" };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));

    renderWithTheme(<NotificationSettingsSection />);
    const time = await screen.findByLabelText("Summary time");
    fireEvent.change(time, { target: { value: "18:30" } });
    fireEvent.blur(time);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    await waitFor(() => expect(puts).toContainEqual({ digestTime: "18:30", digestTimezone: zone }));
  });

  it("captures the browser zone when the daily summary is switched on", async () => {
    stubPushBrowser({ hasSubscription: false, permission: "default" });
    const puts: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const put = String(input) === "/api/me/notification-preferences" && init?.method === "PUT";
      if (put) puts.push(JSON.parse(String(init.body)));
      const body = put ? {} : { pushEnabled: true, digestMode: false, digestTime: "09:00" };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));

    renderWithTheme(<NotificationSettingsSection />);
    fireEvent.click(await screen.findByRole("switch", { name: /for games I organize/i }));
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    await waitFor(() => expect(puts).toContainEqual({ digestMode: true, digestTimezone: zone }));
  });
});
