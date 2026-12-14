import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET } from "~/pages/api/og/events/[id]";

function ctx(id: string, lang?: string) {
  return {
    params: { id },
    request: new Request("http://localhost/api/og/events/x", lang ? { headers: { "Accept-Language": lang } } : undefined),
    url: new URL("http://localhost/api/og/events/x"),
  } as any;
}

function subLine(body: string): string {
  const texts = [...body.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  return texts.find((t) => t.includes("·")) ?? "";
}

beforeEach(async () => {
  await prisma.event.deleteMany();
});

describe("GET /api/og/events/[id]", () => {
  it("renders the event title and spots left as an SVG card", async () => {
    await prisma.event.create({
      data: {
        id: "og-1", title: "Tuesday <Futsal> & Friends", location: "Court 1",
        dateTime: new Date("2026-06-09T19:00:00Z"), maxPlayers: 10, balanced: true,
      },
    });

    const res = await GET(ctx("og-1"));
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    const body = await res.text();
    expect(body).toContain("Tuesday &lt;Futsal&gt; &amp; Friends");
    expect(body).toContain("10 spots left");
    expect(body).toContain("balanced teams");
    expect(body).not.toContain("<Futsal>");
  });

  it("keeps a long location from pushing the spots-left suffix off the canvas", async () => {
    await prisma.event.create({
      data: {
        id: "og-3", title: "Wednesday Night Futsal With The Whole Neighbourhood Crew",
        location: "Pavilhão Municipal de Desportos da Vila Nova de Gaia",
        dateTime: new Date("2026-06-10T18:00:00Z"), maxPlayers: 10, balanced: true,
      },
    });

    const body = await (await GET(ctx("og-3"))).text();
    // The conversion suffix always survives…
    expect(body).toContain("10 spots left");
    expect(body).toContain("balanced teams");
    // …and every rendered line fits its budget instead of clipping mid-word.
    const texts = [...body.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    const sub = texts.find((t) => t.includes("spots left"))!;
    expect(sub.length).toBeLessThanOrEqual(64);
    expect(sub.endsWith("balanced teams")).toBe(true); // suffix survives intact
    for (const line of texts.filter((t) => t.includes("Wednesday") || t.includes("Neighbourhood"))) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });

  it.each([
    ["pt-PT", "equipas equilibradas"],
    ["de-DE", "ausgeglichene Teams"],
    ["fr-FR", "équipes équilibrées"],
  ])("keeps the whole %s sub-line (when + spots + balanced) inside the canvas budget", async (lang, balancedTail) => {
    await prisma.event.create({
      data: {
        id: `og-${lang}`, title: "Jogo semanal", location: "Pavilhão Municipal de Desportos",
        dateTime: new Date("2026-06-09T18:00:00Z"), maxPlayers: 3, balanced: true,
      },
    });

    const body = await (await GET(ctx(`og-${lang}`, lang))).text();
    const sub = subLine(body);
    expect(sub.length).toBeLessThanOrEqual(64);
    expect(sub.endsWith(balancedTail)).toBe(true);
  });

  it("honours the client's preferred language over its English fallback", async () => {
    await prisma.event.create({
      data: {
        id: "og-pt-real", title: "Jogo semanal", location: "Court 1",
        dateTime: new Date("2026-06-09T18:00:00Z"), maxPlayers: 3, balanced: true,
      },
    });
    const body = await (await GET(ctx("og-pt-real", "pt-PT,pt;q=0.9,en;q=0.8"))).text();
    expect(body).toContain("equipas equilibradas");
    expect(body).toContain("3 lugares livres");
    expect(body).not.toContain("balanced teams");
  });

  it("uses singular spot wording when exactly one spot is left", async () => {
    await prisma.event.create({
      data: {
        id: "og-one", title: "Almost full", location: "Court 1",
        dateTime: new Date("2026-06-09T18:00:00Z"), maxPlayers: 1,
      },
    });
    const body = await (await GET(ctx("og-one"))).text();
    expect(body).toContain("1 spot left");
    expect(body).not.toContain("spot(s)");
  });

  it("counts spots from the current game's active roster, not legacy rows", async () => {
    await prisma.event.create({
      data: {
        id: "og-roster", title: "Roster Game", location: "Court 1",
        dateTime: new Date("2026-06-09T19:00:00Z"), maxPlayers: 10,
      },
    });
    const game = await prisma.game.create({
      data: { eventId: "og-roster", dateTime: new Date(), status: "upcoming" },
    });
    await prisma.event.update({ where: { id: "og-roster" }, data: { currentGameId: game.id } });
    for (let i = 0; i < 10; i++) {
      const ep = await prisma.eventPlayer.create({ data: { eventId: "og-roster", name: `P${i}` } });
      const status = i < 8 ? "active" : i === 8 ? "pending" : "active";
      await prisma.gameParticipant.create({
        data: {
          gameId: game.id, eventPlayerId: ep.id, order: i, status,
          archivedAt: i === 9 ? new Date() : null,
        },
      });
    }
    // Legacy rows must not move the count either way.
    for (let i = 0; i < 5; i++) {
      await prisma.player.create({ data: { eventId: "og-roster", name: `Legacy ${i}`, archivedAt: new Date() } });
    }

    const body = await (await GET(ctx("og-roster"))).text();
    expect(body).toContain("2 spots left");
    expect(body).not.toContain("10 spots left");
  });

  it("withholds a locked event's details behind the generic card", async () => {
    await prisma.event.create({
      data: {
        id: "og-2", title: "Secret Game", location: "Hidden court",
        dateTime: new Date("2026-06-09T19:00:00Z"), maxPlayers: 10, accessPassword: "$2b$10$hash",
      },
    });

    const body = await (await GET(ctx("og-2"))).text();
    expect(body).not.toContain("Secret Game");
    expect(body).not.toContain("Hidden court");
    expect(body).toContain("Convocados");
  });

  it("falls back to the generic card for an unknown id", async () => {
    const res = await GET(ctx("nope"));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Convocados");
  });
});
