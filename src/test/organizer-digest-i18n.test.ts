/**
 * ADR 0018 — the organizer daily summary tells each device in its own language.
 *
 * The digest is the only thing the switch produces, and the pilot group reads
 * Portuguese. This drives the real cron step through the real push sender, so a
 * `pt` device is proven to receive Portuguese copy end to end (title included),
 * not just a mocked argument.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

/** Exact host of a URL, so no branch matches a substring of a host. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

const mockFetch = vi.fn().mockImplementation(async (url: string) => {
  if (hostOf(url) === "oauth2.googleapis.com") {
    return { ok: true, json: async () => ({ access_token: "mock-fcm-token", expires_in: 3600 }) };
  }
  if (hostOf(url) === "fcm.googleapis.com") {
    return { ok: true, json: async () => ({ name: "projects/test/messages/123" }) };
  }
  return { ok: true, json: async () => ({}) };
});
vi.stubGlobal("fetch", mockFetch);

vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn().mockResolvedValue({}) },
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn().mockResolvedValue({}),
}));

import { generateKeyPairSync } from "crypto";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
  project_id: "test-project",
  client_email: "test@test.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
});

import { processOrganizerDigests } from "~/lib/organizerDigest.server";

function digestTimeNow() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

/** The FCM data payload of the single message sent to `token`. */
function sentTo(token: string): { title: string; body: string } {
  const call = mockFetch.mock.calls.find((c: any[]) => {
    if (typeof c[0] !== "string" || hostOf(c[0]) !== "fcm.googleapis.com") return false;
    return JSON.parse(c[1].body).message?.token === token;
  });
  expect(call).toBeDefined();
  return JSON.parse(call![1].body).message.data;
}

beforeEach(async () => {
  mockFetch.mockClear();
  await prisma.notificationPreferences.deleteMany();
  await prisma.appPushToken.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("processOrganizerDigests — per-device language", () => {
  it("tells a Portuguese device the summary in Portuguese", async () => {
    const user = await prisma.user.create({
      data: { id: "u-digest-pt", name: "Owner", email: "digest-pt@t.com", emailVerified: true },
    });
    await prisma.notificationPreferences.create({
      data: { userId: user.id, digestMode: true, digestTime: digestTimeNow() },
    });
    await prisma.event.create({
      data: {
        id: "e-digest-pt",
        title: "Friday Game",
        location: "Pitch",
        dateTime: new Date(Date.now() + 7 * 86400_000),
        maxPlayers: 10,
        ownerId: user.id,
      },
    });
    await prisma.appPushToken.create({
      data: { userId: user.id, token: "fcm-digest-pt", platform: "android", locale: "pt" },
    });

    const result = await processOrganizerDigests();
    expect(result.sent).toContain(user.id);

    const data = sentTo("fcm-digest-pt");
    expect(data.title).toBe("📋 Resumo diário (1 jogo)");
    expect(data.body).toBe("Friday Game: 0/10 (10 vagas)");
  });
});
