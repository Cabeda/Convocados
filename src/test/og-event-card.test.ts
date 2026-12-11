import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET } from "~/pages/api/og/events/[id]";

function ctx(id: string) {
  return { params: { id }, request: new Request("http://localhost/api/og/events/x"), url: new URL("http://localhost/api/og/events/x") } as any;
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
    expect(body).toContain("10 spot(s) left");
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
    expect(body).toContain("10 spot(s) left");
    expect(body).toContain("balanced teams");
    // …and every rendered line fits its budget instead of clipping mid-word.
    const texts = [...body.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    const sub = texts.find((t) => t.includes("spot(s) left"))!;
    expect(sub.length).toBeLessThanOrEqual(54);
    expect(sub.endsWith("balanced teams")).toBe(true); // suffix survives intact
    for (const line of texts.filter((t) => t.includes("Wednesday") || t.includes("Neighbourhood"))) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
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
