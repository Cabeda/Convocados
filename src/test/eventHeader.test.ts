import { describe, it, expect } from "vitest";
import { menuGroups, repeatLabel, venueParts, mapsHref, foreignTimezoneLabel, canViewPrice, type MenuInput, type MenuItemId } from "~/lib/eventHeader";
import { createT } from "~/lib/i18n";

const base: MenuInput = {
  canEdit: false, isOwner: false, isOwnerless: false, isAuthenticated: false, ratingsOn: true,
  calendarOpen: true, showAttendance: true, canWatch: false, isCancelled: false, paymentsReachable: true,
};
const ids = (i: Partial<MenuInput>) => menuGroups({ ...base, ...i }).flatMap((g) => g.items);
const groups = (i: Partial<MenuInput>) => menuGroups({ ...base, ...i }).map((g) => g.id);

describe("menuGroups", () => {
  it("gives a signed-out player the calendar and the look-back pages, nothing personal or admin", () => {
    expect(ids({})).toEqual(["ics", "gcal", "history", "seasons", "attendance", "log", "payments"]);
    expect(groups({})).toEqual(["game", "back"]);
  });

  it("adds My notifications for a signed-in viewer", () => {
    expect(ids({ isAuthenticated: true })).toContain("notifications");
    expect(groups({ isAuthenticated: true })).toEqual(["game", "back", "you"]);
  });

  it("gives an admin Settings and, below it, Cancel game, in the Manage group", () => {
    const all = ids({ canEdit: true, isAuthenticated: true });
    expect(all).toEqual(expect.arrayContaining(["cancel", "ratings", "settings"] satisfies MenuItemId[]));
    const manage = menuGroups({ ...base, canEdit: true }).at(-1);
    expect(manage).toEqual({ id: "manage", items: ["edit", "lineup", "settings", "cancel"] });
  });

  it("leaves Payments out where the page would only say sign in or players only", () => {
    expect(ids({ paymentsReachable: false })).not.toContain("payments");
    expect(ids({ paymentsReachable: true })).toContain("payments");
  });

  it("puts Manage lineup in the Manage group for the organizer only, before Settings", () => {
    expect(menuGroups({ ...base, canEdit: true }).at(-1)).toEqual({ id: "manage", items: ["edit", "lineup", "settings", "cancel"] });
    expect(ids({ canEdit: false, isAuthenticated: true })).not.toContain("lineup");
  });

  it("hides Manage lineup once the game has ended: the result is corrected in the history editor", () => {
    expect(ids({ canEdit: true, lineupOpen: false })).not.toContain("lineup");
    expect(ids({ canEdit: true, lineupOpen: true })).toContain("lineup");
  });

  it("keeps Ratings off ownerless events and off events with ratings disabled", () => {
    expect(ids({ canEdit: true, isOwnerless: true })).not.toContain("ratings");
    expect(ids({ canEdit: true, ratingsOn: false })).not.toContain("ratings");
  });

  it("hides the calendar rows once the game is over", () => {
    expect(ids({ calendarOpen: false })).not.toContain("ics");
    expect(ids({ calendarOpen: false })).not.toContain("gcal");
  });

  it("hides Attendance when there is nothing to look back on", () => {
    expect(ids({ showAttendance: false })).not.toContain("attendance");
  });

  it("offers Watch score only when it can be used", () => {
    expect(ids({ canWatch: true })).toContain("watch");
    expect(ids({ canWatch: false })).not.toContain("watch");
  });

  it("does not offer Cancel game on a game that is already cancelled", () => {
    expect(ids({ canEdit: true, isCancelled: true })).not.toContain("cancel");
  });

  it("offers Hand over the game to the owner only, after Settings and before Cancel", () => {
    expect(menuGroups({ ...base, canEdit: true, isOwner: true }).at(-1)).toEqual({
      id: "manage", items: ["edit", "lineup", "settings", "transfer", "cancel"],
    });
    expect(ids({ canEdit: true, isOwner: false })).not.toContain("transfer");
    expect(ids({ canEdit: false, isOwner: false })).not.toContain("transfer");
  });

  it("drops a group instead of showing it empty", () => {
    expect(groups({ calendarOpen: false })).toEqual(["back"]);
  });
});

describe("repeatLabel", () => {
  const label = (rule: Parameters<typeof repeatLabel>[0], locale: "en" | "pt" | "de" = "en") => repeatLabel(rule, createT(locale));

  it("is nothing for a one-off, so no pill is drawn", () => {
    expect(label(null)).toBeNull();
  });

  it("names a weekly game and every other repeat in the viewer's language", () => {
    expect(label({ freq: "weekly", interval: 1, byDay: "FR" })).toBe("Weekly");
    expect(label({ freq: "weekly", interval: 2, byDay: "FR" })).toBe("Every 2 weeks");
    expect(label({ freq: "daily", interval: 1 })).toBe("Every day");
    expect(label({ freq: "monthly", interval: 1 })).toBe("Every month");
    expect(label({ freq: "yearly", interval: 1 })).toBe("Every year");
    expect(label({ freq: "weekly", interval: 1 }, "pt")).toBe("Semanal");
  });
});

describe("venueParts", () => {
  it("takes the first comma part as the venue and keeps the rest as the address", () => {
    expect(venueParts("Campo da Luz, Lisboa")).toEqual({ venue: "Campo da Luz", address: "Lisboa" });
    expect(venueParts("Pitch 7, Rua A 1, 1200 Lisboa")).toEqual({ venue: "Pitch 7", address: "Rua A 1, 1200 Lisboa" });
  });

  it("has no address line when there is no comma, or nothing after it", () => {
    expect(venueParts("Campo")).toEqual({ venue: "Campo", address: null });
    expect(venueParts("Campo,")).toEqual({ venue: "Campo", address: null });
  });

  it("does not split a leading comma: the text is the venue as written", () => {
    expect(venueParts(", Lisboa")).toEqual({ venue: ", Lisboa", address: null });
  });

  it("says a link as its host", () => {
    expect(venueParts("https://www.example.com/pitch/7")).toEqual({ venue: "example.com", address: null });
  });
});

describe("mapsHref", () => {
  it("opens a link as itself and searches a place by its whole text", () => {
    expect(mapsHref("https://maps.app.goo.gl/x")).toBe("https://maps.app.goo.gl/x");
    expect(mapsHref("Campo, Lisboa")).toBe("https://www.google.com/maps/search/?api=1&query=Campo%2C%20Lisboa");
  });
});

describe("foreignTimezoneLabel", () => {
  it("is nothing when the viewer is in the game's zone, or the game has none", () => {
    expect(foreignTimezoneLabel("Europe/Lisbon", "Europe/Lisbon")).toBeNull();
    expect(foreignTimezoneLabel("UTC", "Europe/Lisbon")).toBeNull();
    expect(foreignTimezoneLabel(null, "Europe/Lisbon")).toBeNull();
  });

  it("names the game's zone for a viewer somewhere else", () => {
    expect(foreignTimezoneLabel("Asia/Tokyo", "Europe/Lisbon")).toMatch(/Tokyo|JST|Japan/);
  });
});

describe("canViewPrice", () => {
  it("is for the organiser, a linked player, and the link-is-the-key game nobody owns", () => {
    expect(canViewPrice({ canEdit: true, isParticipant: false, isOwnerless: false, isPublic: false })).toBe(true);
    expect(canViewPrice({ canEdit: false, isParticipant: true, isOwnerless: false, isPublic: false })).toBe(true);
    expect(canViewPrice({ canEdit: false, isParticipant: false, isOwnerless: true, isPublic: false })).toBe(true);
  });

  it("is not for a bystander, whom the server would refuse with a 403 on every load", () => {
    expect(canViewPrice({ canEdit: false, isParticipant: false, isOwnerless: false, isPublic: false })).toBe(false);
    expect(canViewPrice({ canEdit: false, isParticipant: false, isOwnerless: true, isPublic: true })).toBe(false);
  });

  it("offers Follow first in You while the game can still be followed, signed in or not", () => {
    const you = (o: object) => menuGroups({ ...base, ...o }).find((g) => g.id === "you")?.items;
    expect(you({ canFollow: true, isAuthenticated: false })).toEqual(["follow"]);
    expect(you({ canFollow: true, isAuthenticated: true })).toEqual(["follow", "notifications"]);
    expect(you({ canFollow: false, isAuthenticated: true })).toEqual(["notifications"]);
  });

  it("repeats Edit details in Manage, so a phone user finds it without the pencil", () => {
    expect(menuGroups({ ...base, canEdit: true }).find((g) => g.id === "manage")?.items[0]).toBe("edit");
    expect(menuGroups({ ...base, canEdit: false }).find((g) => g.id === "manage")).toBeUndefined();
  });
});
