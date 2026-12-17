import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { GET } from "~/pages/api/me/money";
import { getViewerMoneyOverview } from "~/lib/moneyOverview.server";

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthHelpersServer>();
  return { ...actual, getSession: vi.fn() };
});

const mockGetSession = vi.mocked(getSession);

function ctx() {
  return { request: new Request("http://localhost/api/me/money") } as never;
}

beforeEach(async () => {
  await prisma.gamePayment.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
});

afterEach(() => {
  vi.clearAllMocks();
});

async function seed() {
  await prisma.user.create({ data: { id: "u-money", name: "Me", email: "money@test.com", emailVerified: true } });
  await prisma.event.create({
    data: {
      id: "evt-money",
      title: "Tuesday Football",
      location: "Pitch",
      dateTime: new Date(Date.now() - 86_400_000),
      maxPlayers: 10,
      timezone: "UTC",
    },
  });
  await prisma.eventPlayer.createMany({
    data: [
      { id: "ep-me", eventId: "evt-money", name: "Me", userId: "u-money" },
      { id: "ep-other", eventId: "evt-money", name: "Other" },
    ],
  });
  const past = new Date(Date.now() - 86_400_000);
  await prisma.game.create({
    data: { id: "game-owe", eventId: "evt-money", dateTime: past, status: "played", costCurrency: "EUR", payerEventPlayerId: "ep-other" },
  });
  await prisma.game.create({
    data: { id: "game-owed", eventId: "evt-money", dateTime: past, status: "played", costCurrency: "EUR", payerEventPlayerId: "ep-me" },
  });
  await prisma.gamePayment.create({
    data: { gameId: "game-owe", eventPlayerId: "ep-me", playerName: "Me", amount: 5, status: "pending" },
  });
  await prisma.gamePayment.create({
    data: { gameId: "game-owed", eventPlayerId: "ep-other", playerName: "Other", amount: 7, status: "pending" },
  });
}

describe("GET /api/me/money", () => {
  it("returns 401 when signed out", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    expect((await GET(ctx())).status).toBe(401);
  });

  it("lists the viewer's owes and amounts owed across groups", async () => {
    await seed();
    mockGetSession.mockResolvedValue({ user: { id: "u-money" } } as never);
    const response = await GET(ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body.charges).toHaveLength(2);
    expect(body.charges).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "owe", name: "Other", amount: 5, gameId: "game-owe", eventPlayerId: "ep-me" }),
      expect.objectContaining({ kind: "owed", name: "Other", amount: 7, gameId: "game-owed", eventPlayerId: "ep-other" }),
    ]));
  });

  it("returns every open share beyond 200 rows with a stable total", async () => {
    await prisma.user.create({ data: { id: "u-bulk", name: "Bulk", email: "bulk@test.com", emailVerified: true } });
    await prisma.event.create({
      data: {
        id: "evt-bulk",
        title: "Bulk Football",
        location: "Pitch",
        dateTime: new Date(Date.now() - 86_400_000),
        maxPlayers: 500,
        timezone: "UTC",
      },
    });
    const viewerPlayers = Array.from({ length: 201 }, (_, index) => ({
      id: `ep-bulk-${index}`,
      eventId: "evt-bulk",
      name: `Bulk ${index}`,
      userId: "u-bulk",
    }));
    await prisma.eventPlayer.createMany({
      data: [
        ...viewerPlayers,
        { id: "ep-bulk-debtor", eventId: "evt-bulk", name: "Debtor" },
      ],
    });
    const past = new Date(Date.now() - 86_400_000);
    await prisma.game.create({
      data: { id: "game-bulk-owe", eventId: "evt-bulk", dateTime: past, status: "played", costCurrency: "EUR", payerExternalName: "Payer" },
    });
    await prisma.game.createMany({
      data: Array.from({ length: 201 }, (_, index) => ({
        id: `game-bulk-owed-${index}`,
        eventId: "evt-bulk",
        dateTime: past,
        status: "played",
        costCurrency: "EUR",
        payerEventPlayerId: "ep-bulk-0",
      })),
    });
    await prisma.gamePayment.createMany({
      data: [
        ...viewerPlayers.map((player) => ({
          gameId: "game-bulk-owe",
          eventPlayerId: player.id,
          playerName: player.name,
          amount: 1,
          status: "pending" as const,
        })),
        ...Array.from({ length: 201 }, (_, index) => ({
          gameId: `game-bulk-owed-${index}`,
          eventPlayerId: "ep-bulk-debtor",
          playerName: "Debtor",
          amount: 1,
          status: "pending" as const,
        })),
      ],
    });

    mockGetSession.mockResolvedValue({ user: { id: "u-bulk" } } as never);
    const first = await (await GET(ctx())).json();
    const second = await (await GET(ctx())).json();

    expect(first.charges).toHaveLength(402);
    expect(first.charges.filter((charge: { kind: string }) => charge.kind === "owe")).toHaveLength(201);
    expect(first.charges.filter((charge: { kind: string }) => charge.kind === "owed")).toHaveLength(201);
    expect(first.charges.reduce((sum: number, charge: { amount: number }) => sum + charge.amount, 0)).toBe(402);
    expect(first.charges.map((charge: { id: string }) => charge.id)).toEqual(second.charges.map((charge: { id: string }) => charge.id));
  });

  it("returns an empty list when the viewer has no roster rows", async () => {
    await prisma.user.create({ data: { id: "u-empty", name: "Empty", email: "empty@test.com", emailVerified: true } });
    await expect(getViewerMoneyOverview("u-empty")).resolves.toEqual({ charges: [] });
  });
});
