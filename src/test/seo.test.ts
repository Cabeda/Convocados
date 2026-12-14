import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildEventDescription,
  generateEventJsonLd,
  generateEventHead,
  generateEventMetaTags,
} from "../lib/seo";

describe("generateEventJsonLd", () => {
  const event = {
    id: "evt-1",
    title: "Tuesday 5-a-side",
    location: "Riverside Astro, Pitch 2",
    dateTime: new Date("2026-03-24T19:00:00Z"),
    sport: "football-5v5",
    maxPlayers: 10,
    playerCount: 6,
    url: "https://convocados.fly.dev/events/evt-1",
  };

  it("produces valid Schema.org SportsEvent JSON-LD", () => {
    const jsonLd = generateEventJsonLd(event);
    const parsed = JSON.parse(jsonLd);
    expect(parsed["@context"]).toBe("https://schema.org");
    expect(parsed["@type"]).toBe("SportsEvent");
    expect(parsed.name).toBe("Tuesday 5-a-side");
    expect(parsed.location.name).toBe("Riverside Astro, Pitch 2");
    expect(parsed.startDate).toBe("2026-03-24T19:00:00.000Z");
    expect(parsed.url).toBe("https://convocados.fly.dev/events/evt-1");
    expect(parsed.maximumAttendeeCapacity).toBe(10);
    expect(parsed.remainingAttendeeCapacity).toBe(4);
  });

  it("includes organizer as Convocados", () => {
    const parsed = JSON.parse(generateEventJsonLd(event));
    expect(parsed.organizer.name).toBe("Convocados");
  });

  it("sets eventStatus to EventScheduled", () => {
    const parsed = JSON.parse(generateEventJsonLd(event));
    expect(parsed.eventStatus).toBe("https://schema.org/EventScheduled");
  });

  it("uses TBD when location is empty", () => {
    const parsed = JSON.parse(generateEventJsonLd({ ...event, location: "" }));
    expect(parsed.location.name).toBe("TBD");
  });

  it("caps remainingAttendeeCapacity at 0", () => {
    const parsed = JSON.parse(generateEventJsonLd({ ...event, playerCount: 15 }));
    expect(parsed.remainingAttendeeCapacity).toBe(0);
  });

  it("escapes script-breaking characters so a title cannot leave the script tag", () => {
    const title = '</script><img src=x onerror=alert(1)> & "x"';
    const jsonLd = generateEventJsonLd({ ...event, title });

    expect(jsonLd).not.toContain("</script");
    expect(jsonLd).not.toContain("<img");
    expect(jsonLd).toContain("\\u003c/script\\u003e");
    expect(jsonLd).toContain("\\u0026");
    // JSON-level escaping must still round-trip for structured-data consumers.
    expect(JSON.parse(jsonLd).name).toBe(title);
  });

  it("escapes the location field too", () => {
    const location = "</script><script>alert(1)</script>";
    const jsonLd = generateEventJsonLd({ ...event, location });
    expect(jsonLd).not.toContain("</script");
    expect(JSON.parse(jsonLd).location.name).toBe(location);
  });
});

const baseEvent = {
  id: "evt-1",
  title: "Tuesday 5-a-side",
  location: "Riverside Astro, Pitch 2",
  dateTime: new Date("2026-03-24T19:00:00Z"),
  sport: "football-5v5",
  maxPlayers: 10,
  playerCount: 6,
  url: "https://convocados.fly.dev/events/evt-1",
};

describe("generateEventHead", () => {
  it("emits JSON-LD for a link-accessible event without a password", () => {
    const head = generateEventHead(baseEvent);
    expect(head.jsonLd).not.toBeNull();
    expect(JSON.parse(head.jsonLd!).name).toBe("Tuesday 5-a-side");
  });

  it("withholds JSON-LD when the event is password-locked", () => {
    const head = generateEventHead({ ...baseEvent, accessPassword: "$2b$10$hash" });
    expect(head.jsonLd).toBeNull();
  });

  it("always advertises the JSON representation of the same resource", () => {
    expect(generateEventHead(baseEvent).alternateJson).toBe("/api/events/evt-1");
    expect(generateEventHead({ ...baseEvent, accessPassword: "x" }).alternateJson).toBe(
      "/api/events/evt-1",
    );
  });
});

describe("generateEventMetaTags", () => {
  const event = {
    title: "Tuesday 5-a-side",
    description: "Join this game on Convocados",
    url: "https://convocados.fly.dev/events/evt-1",
    dateTime: new Date("2026-03-24T19:00:00Z"),
    location: "Riverside Astro",
    playerCount: 6,
    maxPlayers: 10,
  };

  it("generates og: meta tags", () => {
    const tags = generateEventMetaTags(event);
    expect(tags).toContainEqual({ property: "og:title", content: "Tuesday 5-a-side" });
    expect(tags).toContainEqual({ property: "og:type", content: "website" });
    expect(tags).toContainEqual({ property: "og:url", content: "https://convocados.fly.dev/events/evt-1" });
    expect(tags.find((t) => t.property === "og:description")?.content).toContain("Join this game");
  });

  it("generates twitter: meta tags", () => {
    const tags = generateEventMetaTags(event);
    expect(tags).toContainEqual({ property: "twitter:card", content: "summary" });
    expect(tags).toContainEqual({ property: "twitter:title", content: "Tuesday 5-a-side" });
  });

  it("points scrapers at the per-event preview image when the id is known", () => {
    const tags = generateEventMetaTags({ ...event, id: "evt-1" });
    expect(tags).toContainEqual({ property: "og:image", content: "https://convocados.fly.dev/api/og/events/evt-1" });
    expect(tags).toContainEqual({ property: "twitter:card", content: "summary_large_image" });
    expect(tags).toContainEqual({ property: "twitter:image", content: "https://convocados.fly.dev/api/og/events/evt-1" });
  });

  it("omits og:image without an id rather than guessing an event", () => {
    expect(generateEventMetaTags(event).some((t) => t.property === "og:image")).toBe(false);
  });
});

describe("buildEventDescription", () => {
  const base = {
    location: "Rua da Praia 12, Lisboa",
    playerCount: 8,
    maxPlayers: 10,
    locked: false,
  };

  it("renders location, capacity and spots left for a public event", () => {
    expect(buildEventDescription(base)).toBe(
      "Rua da Praia 12, Lisboa · 8/10 players · 2 spot(s) left",
    );
  });

  it("falls back to Game when a public event has no location", () => {
    expect(buildEventDescription({ ...base, location: "" })).toBe(
      "Game · 8/10 players · 2 spot(s) left",
    );
  });

  it("caps spots left at 0 when a public event is over capacity", () => {
    expect(buildEventDescription({ ...base, playerCount: 15 })).toBe(
      "Rua da Praia 12, Lisboa · 15/10 players · 0 spot(s) left",
    );
  });

  it("withholds the location and headcount when the event is password-locked", () => {
    const description = buildEventDescription({ ...base, locked: true });

    expect(description).toMatch(/password/i);
    expect(description).not.toContain("Rua da Praia 12, Lisboa");
    expect(description).not.toContain("8/10");
    expect(description).not.toContain("2 spot");
  });
});

describe("event page head", () => {
  const page = fs.readFileSync(
    path.join(process.cwd(), "src/pages/events/[id].astro"),
    "utf8",
  );

  it("builds the page description through the lock-aware helper", () => {
    expect(page).toMatch(/description = buildEventDescription\(\{[\s\S]*?locked,/);
  });

  it("no longer builds the description inline before the lock check", () => {
    expect(page).not.toContain("spot(s) left`");
  });
});
