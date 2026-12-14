import { describe, it, expect } from "vitest";
import { buildEventShareText, buildResultShareText, whatsAppShareUrl } from "~/components/event/shareEvent";

describe("buildResultShareText", () => {
  it("carries the score and the viewer's season movement", () => {
    const text = buildResultShareText({
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      scoreOne: 3,
      scoreTwo: 2,
      seasonName: "Spring League",
      delta: 3,
      place: 2,
      tierName: "Gold",
    });
    expect(text).toContain("Ninjas 3–2 Gunas");
    expect(text).toContain("Spring League");
    expect(text).toContain("+3");
    expect(text).toContain("Gold");
    expect(text).toContain("#2");
  });

  it("is just the score when the game did not count for a season", () => {
    expect(buildResultShareText({ teamOneName: "A", teamTwoName: "B", scoreOne: 0, scoreTwo: 0 })).toBe("A 0–0 B");
  });

  it("never claims a payout for a scoreless game", () => {
    const text = buildResultShareText({ teamOneName: "A", teamTwoName: "B", scoreOne: null, scoreTwo: null, delta: 3 });
    expect(text).not.toContain("+3");
  });
});

describe("buildEventShareText", () => {
  const labels = { spotsLeft: (n: number) => `${n} spots left`, full: "Full" };

  it("keeps the spots-left line the ShareButton already sends", () => {
    const text = buildEventShareText(
      { title: "Tuesday Futsal", dateTime: new Date("2026-06-09T19:00:00Z"), timezone: "UTC", location: "Court 1", maxPlayers: 10, playerCount: 7, url: "https://x.dev/events/e1" },
      "en",
      labels,
    );
    expect(text).toContain("Tuesday Futsal");
    expect(text).toContain("Court 1");
    expect(text).toContain("3 spots left");
  });

  it("says full instead of a negative count", () => {
    const text = buildEventShareText(
      { title: "T", dateTime: new Date("2026-06-09T19:00:00Z"), timezone: "UTC", maxPlayers: 10, playerCount: 10, url: "https://x.dev/events/e1" },
      "en",
      labels,
    );
    expect(text).toContain("Full");
    expect(text).not.toContain("0 spots");
  });
});

describe("whatsAppShareUrl", () => {
  it("encodes text and url for wa.me", () => {
    const url = whatsAppShareUrl("A 3–2 B", "https://convocados.cabeda.dev/events/e1");
    expect(url.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(url)).toContain("A 3–2 B");
    expect(decodeURIComponent(url)).toContain("https://convocados.cabeda.dev/events/e1");
  });
});
