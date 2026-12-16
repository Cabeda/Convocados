import { prisma } from "./db.server";
import { resolvePaymentDetails } from "./paymentDetailsResolve.server";
import type { PaymentMethod } from "./paymentMethods";

export interface MoneyCharge {
  id: string;
  kind: "owe" | "owed";
  name: string;
  amount: number;
  currency: string;
  eventId: string;
  eventTitle: string;
  eventTimezone: string;
  gameId: string;
  eventPlayerId: string;
  status: "pending" | "sent";
  dateTime: string;
  methods: PaymentMethod[];
}

const gameSelect = {
  eventId: true,
  dateTime: true,
  costCurrency: true,
  payerStoodDownAt: true,
  payerExternalName: true,
  payerEventPlayer: { select: { name: true } },
  event: {
    select: {
      title: true,
      timezone: true,
      eventCost: { select: { currency: true } },
    },
  },
} as const;

export async function getViewerMoneyOverview(
  userId: string,
  now: Date = new Date(),
): Promise<{ charges: MoneyCharge[] }> {
  const viewerPlayers = await prisma.eventPlayer.findMany({
    where: { userId },
    select: { id: true },
  });
  const viewerPlayerIds = viewerPlayers.map((player) => player.id);
  if (viewerPlayerIds.length === 0) return { charges: [] };

  const baseGame = {
    status: { not: "cancelled" },
    dateTime: { lte: now },
  };

  const [oweRows, owedRows] = await Promise.all([
    prisma.gamePayment.findMany({
      where: {
        eventPlayerId: { in: viewerPlayerIds },
        archivedAt: null,
        status: { in: ["pending", "sent"] },
        game: baseGame,
      },
      select: {
        id: true,
        gameId: true,
        eventPlayerId: true,
        amount: true,
        status: true,
        game: { select: gameSelect },
      },
      orderBy: { id: "asc" },
    }),
    prisma.gamePayment.findMany({
      where: {
        eventPlayerId: { notIn: viewerPlayerIds },
        archivedAt: null,
        status: { in: ["pending", "sent"] },
        game: {
          ...baseGame,
          payerStoodDownAt: null,
          payerEventPlayerId: { in: viewerPlayerIds },
        },
      },
      select: {
        id: true,
        gameId: true,
        eventPlayerId: true,
        amount: true,
        status: true,
        eventPlayer: { select: { name: true } },
        game: { select: gameSelect },
      },
      orderBy: { id: "asc" },
    }),
  ]);

  const pendingMethods = new Map<string, { eventId: string; gameId: string }>();
  const collectMethods = (eventId: string, gameId: string) => {
    const key = `${eventId}:${gameId}`;
    if (!pendingMethods.has(key)) pendingMethods.set(key, { eventId, gameId });
  };
  for (const row of [...oweRows, ...owedRows]) collectMethods(row.game.eventId, row.gameId);

  const methodsByGame = new Map<string, PaymentMethod[]>();
  await Promise.all([...pendingMethods.entries()].map(async ([key, ids]) => {
    const resolved = await resolvePaymentDetails(ids.eventId, ids.gameId).catch(() => ({ methods: [] }));
    methodsByGame.set(key, resolved.methods);
  }));

  const mapCharge = (
    row: (typeof oweRows)[number] | (typeof owedRows)[number],
    kind: MoneyCharge["kind"],
    name: string,
  ): MoneyCharge => {
    const eventId = row.game.eventId;
    return {
      id: `${kind}:${row.id}`,
      kind,
      name,
      amount: row.amount,
      currency: row.game.costCurrency ?? row.game.event.eventCost?.currency ?? "EUR",
      eventId,
      eventTitle: row.game.event.title,
      eventTimezone: row.game.event.timezone,
      gameId: row.gameId,
      eventPlayerId: row.eventPlayerId,
      status: row.status as "pending" | "sent",
      dateTime: row.game.dateTime.toISOString(),
      methods: methodsByGame.get(`${eventId}:${row.gameId}`) ?? [],
    };
  };

  const charges: MoneyCharge[] = [
    ...oweRows.map((row) => {
      const payer = row.game.payerStoodDownAt
        ? null
        : row.game.payerEventPlayer?.name ?? row.game.payerExternalName ?? null;
      return mapCharge(row, "owe", payer ?? row.game.event.title);
    }),
    ...owedRows.map((row) => mapCharge(row, "owed", (row as (typeof owedRows)[number]).eventPlayer.name)),
  ].sort((a, b) => new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime());

  return { charges };
}
