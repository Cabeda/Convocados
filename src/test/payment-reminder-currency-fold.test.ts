/**
 * #1767 round 4 — the daily payment email dedups on Event+user, so the
 * per-currency debt rows must fold into one mail. Pinned at the cron route:
 * removing the fold must turn this red.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("~/lib/email.server", () => ({
  sendPaymentReminder: vi.fn().mockResolvedValue(undefined),
  sendReminder: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/push.server", () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
  sendPushToEvent: vi.fn().mockResolvedValue(undefined),
  cleanupStalePushTokens: vi.fn().mockResolvedValue({ appTokens: 0, webSubs: 0 }),
}));

vi.mock("~/lib/notificationQueue.server", () => ({
  enqueueNotification: vi.fn().mockResolvedValue(undefined),
  drainNotificationQueue: vi.fn().mockResolvedValue(0),
}));

vi.mock("~/lib/reminders.server", () => ({
  getUpcomingReminders: vi.fn().mockResolvedValue([]),
  getPostGameReminders: vi.fn().mockResolvedValue([]),
  markReminderSent: vi.fn().mockResolvedValue(undefined),
  deliverReminder: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/rsvp.server", () => ({
  getEventsNeedingRsvpPing: vi.fn().mockResolvedValue([]),
  getEventsNeedingRsvpSummary: vi.fn().mockResolvedValue([]),
  getEventsNeedingRecruitment48h: vi.fn().mockResolvedValue([]),
  getEventsNeedingRecruitment24h: vi.fn().mockResolvedValue([]),
  getRsvpRecipients: vi.fn().mockResolvedValue([]),
  getRsvpSummary: vi.fn().mockResolvedValue(null),
  markRsvpCutoffSent: vi.fn().mockResolvedValue(undefined),
  markRsvpSummarySent: vi.fn().mockResolvedValue(undefined),
  markRecruitment48hSent: vi.fn().mockResolvedValue(undefined),
  markRecruitment24hSent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/priority.server", () => ({ expireUnconfirmed: vi.fn().mockResolvedValue(0) }));
vi.mock("~/lib/creditExpiry.server", () => ({ expireOldCredits: vi.fn().mockResolvedValue(0) }));
vi.mock("~/lib/apiRateLimit.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/apiRateLimit.server")>();
  return { ...actual, cleanupExpiredRateLimits: vi.fn().mockResolvedValue(0) };
});
vi.mock("~/lib/webhook.server", () => ({ fireWebhooks: vi.fn().mockResolvedValue(undefined) }));
vi.mock("~/lib/payerCheckIn.server", () => ({ processPayerCheckIns: vi.fn().mockResolvedValue({ asked: [] }) }));
vi.mock("~/lib/paymentNudgeEscalation.server", () => ({
  processPaymentEscalation: vi.fn().mockResolvedValue({ stage1Sent: [], stage2Sent: [], stage3Sent: [], organizerAlerts: [] }),
}));

const { sendPaymentReminder } = await import("~/lib/email.server");
const { POST } = await import("~/pages/api/cron/reminders");

const SECRET = "test-cron-secret";

function ctx() {
  return {
    request: new Request("http://localhost/api/cron/reminders", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}` },
    }),
  } as never;
}

async function seedDebt(currency: string, amount: number, hourOffset: number) {
  const user = await prisma.user.findFirstOrThrow({ where: { email: "payer@test.com" } });
  const event = await prisma.event.findFirstOrThrow({ where: { ownerId: user.id } });
  const dateTime = new Date(Date.now() - 30 * 3_600_000 + hourOffset * 3_600_000);
  const game = await prisma.game.create({
    data: { eventId: event.id, dateTime, status: "played", costCurrency: currency },
  });
  const eventPlayer = await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId: event.id, name: "Payer" } },
    create: { eventId: event.id, name: "Payer", userId: user.id },
    update: { userId: user.id },
  });
  await prisma.gamePayment.create({
    data: { gameId: game.id, eventPlayerId: eventPlayer.id, playerName: "Payer", amount, status: "pending" },
  });
}

beforeEach(async () => {
  process.env.CRON_SECRET = SECRET;
  vi.clearAllMocks();
  await resetRateLimitStore();
  await resetApiRateLimitStore();
  for (const model of [
    "paymentReminderLog", "notificationPreferences", "gamePayment", "gameParticipant",
    "game", "eventPlayer", "playerPayment", "eventCost", "event", "user",
  ] as const) {
    await (prisma[model] as { deleteMany: () => Promise<unknown> }).deleteMany();
  }

  const user = await prisma.user.create({
    data: { id: "u-payer", name: "Payer", email: "payer@test.com", emailVerified: true },
  });
  await prisma.notificationPreferences.create({
    data: { userId: user.id, emailEnabled: true, paymentReminderEmail: true },
  });
  await prisma.event.create({
    data: {
      title: "Two Currencies", location: "Pitch", ownerId: user.id,
      dateTime: new Date(Date.now() + 3 * 86_400_000), durationMinutes: 90,
    },
  });
});

describe("the daily payment email folds the per-currency debt", () => {
  it("sends exactly one mail carrying both currencies", async () => {
    await seedDebt("EUR", 5, 0);
    await seedDebt("USD", 6, 1);

    await POST(ctx());

    expect(sendPaymentReminder).toHaveBeenCalledTimes(1);
    const amount = vi.mocked(sendPaymentReminder).mock.calls[0][1].amount as string;
    expect(amount).toContain("5.00");
    expect(amount).toContain("6.00");
    expect(amount).toContain("+");
  });

  it("still sends one mail when the Event is owed in a single currency", async () => {
    await seedDebt("EUR", 5, 0);

    await POST(ctx());

    expect(sendPaymentReminder).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendPaymentReminder).mock.calls[0][1].amount).not.toContain("+");
  });
});
