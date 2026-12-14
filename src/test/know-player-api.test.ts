import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkOwnership: vi.fn(),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
}));

import { checkOwnership } from "~/lib/auth.helpers.server";
const mockCheckOwnership = vi.mocked(checkOwnership);

import { GET, POST } from "~/pages/api/events/[id]/know-player/index";
import { POST as dismiss } from "~/pages/api/events/[id]/know-player/dismiss";
import { POST as resetSeed } from "~/pages/api/events/[id]/know-player/reset";
import { notifyKnowPlayer } from "~/lib/playerSeeding.server";

function ctx(params: Record<string, string>, body?: unknown) {
  const request = new Request("http://localhost/api/test", {
    method: body !== undefined ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { request, params } as any;
}

function asUser(id: string, name: string, isAdmin = false) {
  mockCheckOwnership.mockResolvedValue({
    isOwner: false,
    isAdmin,
    session: { user: { id, name } },
  } as any);
}

function asAnonymous() {
  mockCheckOwnership.mockResolvedValue({ isOwner: false, isAdmin: false, session: null } as any);
}

async function seedUser(id: string, name: string) {
  await prisma.user.upsert({
    where: { id },
    create: { id, name, email: `${id}@test.com`, emailVerified: true },
    update: {},
  });
}

/**
 * One event, a 6-rung established ladder, a linked participant voter ("Vera"),
 * and one unseeded newcomer ("Jay") with no games and no rating row.
 */
async function seedEvent(opts: { eloEnabled?: boolean; jayGames?: number } = {}) {
  await seedUser("voter1", "Vera");
  await seedUser("owner1", "Owner");
  const event = await prisma.event.create({
    data: {
      title: "Thursday Kickabout",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
      ownerId: "owner1",
      eloEnabled: opts.eloEnabled ?? true,
    },
  });

  const ladder = [
    { name: "A850", rating: 850 },
    { name: "B925", rating: 925 },
    { name: "C1000", rating: 1000 },
    { name: "D1075", rating: 1075 },
    { name: "E1150", rating: 1150 },
    { name: "F1225", rating: 1225 },
  ];
  for (const rung of ladder) {
    await prisma.playerRating.create({
      data: { eventId: event.id, name: rung.name, rating: rung.rating, ratingMu: 25 + (rung.rating - 1000) / 22.07, ratingSigma: 3, gamesPlayed: 5 },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: rung.name } });
  }
  await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Vera", userId: "voter1" } });
  await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Jay" } });
  if (opts.jayGames) {
    await prisma.playerRating.create({
      data: { eventId: event.id, name: "Jay", rating: 1010, gamesPlayed: opts.jayGames },
    });
  }
  return event;
}

describe("Know this player — seeding API", () => {
  beforeEach(async () => {
    await prisma.knowPlayerVote.deleteMany();
    await prisma.notificationJob.deleteMany();
    await prisma.playerRating.deleteMany();
    await prisma.eventPlayer.deleteMany();
    await prisma.player.deleteMany();
    await prisma.eventAdmin.deleteMany();
    await prisma.event.deleteMany();
    await prisma.user.deleteMany();
    await resetApiRateLimitStore();
    vi.clearAllMocks();
  });

  it("offers a participant the next pair without exposing any rating number", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");

    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.candidateName).toBe("Jay");
    expect(body.anchorName).toBeTruthy();
    expect(body.anchorName).not.toBe("Jay");
    expect(body.informativeVotes).toBe(0);
    expect(body.votesNeeded).toBeGreaterThan(0);
    // The ladder stays hidden from non-admins: names and progress only.
    expect(JSON.stringify(body)).not.toContain("rating");
  });

  it("answers locked:true to a linked participant with no unlock on a password-locked event", async () => {
    const event = await seedEvent();
    await prisma.event.update({ where: { id: event.id }, data: { accessPassword: "stored-hash" } });
    asUser("voter1", "Vera");

    const lockedRes = await GET(ctx({ id: event.id }));
    expect(lockedRes.status).toBe(403);
    expect((await lockedRes.json()).locked).toBe(true);

    const vote = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "C1000", choice: "candidate" }));
    expect(vote.status).toBe(403);
    expect((await vote.json()).locked).toBe(true);
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(0);

    // The owner is exempt from the gate.
    mockCheckOwnership.mockResolvedValue({
      isOwner: true, isAdmin: false, session: { user: { id: "owner1", name: "Owner" } },
    } as any);
    expect((await GET(ctx({ id: event.id }))).status).toBe(200);
  });

  it("revokes an archived legacy player's voting rights on both routes", async () => {
    const event = await seedEvent();
    await prisma.eventPlayer.deleteMany({ where: { eventId: event.id, name: "Vera" } });
    await prisma.player.create({
      data: { eventId: event.id, name: "Vera", userId: "voter1", archivedAt: new Date() },
    });
    asUser("voter1", "Vera");

    expect((await GET(ctx({ id: event.id }))).status).toBe(403);
    const vote = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "C1000", choice: "candidate" }));
    expect(vote.status).toBe(403);
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("carries profile image urls for linked players (and null for anonymous ones)", async () => {
    const event = await seedEvent();
    await seedUser("carol1", "Carol");
    await prisma.user.update({ where: { id: "carol1" }, data: { image: "https://img.example/carol.png" } });
    await prisma.eventPlayer.updateMany({
      where: { eventId: event.id, name: "C1000" },
      data: { userId: "carol1" },
    });
    asUser("voter1", "Vera");

    const body = await (await GET(ctx({ id: event.id }))).json();
    expect(body.anchorName).toBe("C1000");
    expect(body.anchorImageUrl).toBe("https://img.example/carol.png");
    expect(body.candidateImageUrl).toBeNull();
  });

  it("rejects anonymous callers", async () => {
    const event = await seedEvent();
    asAnonymous();
    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(401);
  });

  it("rejects a signed-in user who is not a participant, owner or admin", async () => {
    const event = await seedEvent();
    await seedUser("stranger1", "Stranger");
    asUser("stranger1", "Stranger");
    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(403);
  });

  it("is disabled when the event turned ELO off", async () => {
    const event = await seedEvent({ eloEnabled: false });
    asUser("voter1", "Vera");
    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(403);
  });

  it("five 'candidate stronger' answers seed Jay above the ladder midpoint and leave anchors untouched", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");

    // Answers may seed Jay before 5 reads once his bracket narrows (≥3 reads,
    // ≤80 wide) — stop as soon as the server says done.
    for (let i = 0; i < 5; i++) {
      const next = await (await GET(ctx({ id: event.id }))).json();
      if (next.done) break;
      expect(next.candidateName).toBe("Jay");
      const res = await POST(ctx({ id: event.id }, {
        candidateName: next.candidateName,
        anchorName: next.anchorName,
        choice: "candidate",
      }));
      expect(res.status).toBe(200);
    }
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id, candidateName: "Jay" } })).toBeGreaterThanOrEqual(3);

    const jay = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Jay" } },
    });
    expect(jay).not.toBeNull();
    expect(jay!.gamesPlayed).toBe(0);
    expect(jay!.initialRating).toBeGreaterThan(1050);
    expect(jay!.initialRating).toBeLessThanOrEqual(1300);
    expect(Math.round(jay!.rating)).toBe(jay!.initialRating);

    const anchor = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "C1000" } },
    });
    expect(anchor!.rating).toBe(1000);

    const done = await (await GET(ctx({ id: event.id }))).json();
    expect(done.done).toBe(true);
  });

  it("records 'don't know' without moving the estimate, and stops asking that voter about Jay after two skips", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");

    for (let i = 0; i < 2; i++) {
      const next = await (await GET(ctx({ id: event.id }))).json();
      expect(next.candidateName).toBe("Jay");
      const res = await POST(ctx({ id: event.id }, {
        candidateName: next.candidateName,
        anchorName: next.anchorName,
        choice: "skip",
      }));
      expect(res.status).toBe(200);
    }

    const votes = await prisma.knowPlayerVote.findMany({ where: { eventId: event.id } });
    expect(votes).toHaveLength(2);
    expect(votes.every((v) => v.choice === "skip")).toBe(true);

    const jay = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Jay" } },
    });
    expect(jay).toBeNull();

    // Vera has said "don't know Jay" twice — she is no longer asked about Jay,
    // and with no other candidate the queue reports done for her.
    const next = await (await GET(ctx({ id: event.id }))).json();
    expect(next.done).toBe(true);
  });

  it("refuses the same pair twice from the same voter", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");

    const first = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "C1000", choice: "candidate" }));
    expect(first.status).toBe(200);
    const second = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "C1000", choice: "anchor" }));
    expect(second.status).toBe(409);
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(1);
  });

  it("forbids rating yourself", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");
    const res = await POST(ctx({ id: event.id }, { candidateName: "Vera", anchorName: "C1000", choice: "candidate" }));
    expect(res.status).toBe(403);
  });

  it("a tie against a stronger anchor pulls the seed up toward them", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");
    const res = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "F1225", choice: "tie" }));
    expect(res.status).toBe(200);
    const jay = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Jay" } },
    });
    expect(jay!.rating).toBeGreaterThan(1000);
    expect(jay!.rating).toBeLessThan(1225);
  });

  it("never seeds a player who already has real games", async () => {
    const event = await seedEvent({ jayGames: 2 });
    asUser("voter1", "Vera");
    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    expect((await res.json()).done).toBe(true);
  });

  it("pings the group once when a newcomer joins, addressed to participants and the owner", async () => {
    const event = await seedEvent();
    const lite = { id: event.id, title: event.title, ownerId: "owner1", eloEnabled: true };
    await notifyKnowPlayer(lite, "Jay", `http://localhost/events/${event.id}`);
    await notifyKnowPlayer(lite, "Jay", `http://localhost/events/${event.id}`); // deduped

    const jobs = await prisma.notificationJob.findMany({ where: { eventId: event.id, type: "know_player" } });
    expect(jobs).toHaveLength(1);
    const payload = JSON.parse(jobs[0].payload) as { key: string; params: { name: string }; recipientUserIds: string[] };
    expect(payload.key).toBe("notifyKnowPlayer");
    expect(payload.params.name).toBe("Jay");
    expect(payload.recipientUserIds).toContain("voter1");
    expect(payload.recipientUserIds).toContain("owner1");
  });

  it("does not ping for a player who already has real games", async () => {
    const event = await seedEvent({ jayGames: 3 });
    await notifyKnowPlayer(
      { id: event.id, title: event.title, ownerId: "owner1", eloEnabled: true },
      "Jay",
      `http://localhost/events/${event.id}`,
    );
    expect(await prisma.notificationJob.count({ where: { eventId: event.id, type: "know_player" } })).toBe(0);
  });

  it("finishes a started candidate before starting a fresh one (creator rapid mode)", async () => {
    const event = await seedEvent();
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Marco" } });
    asUser("voter1", "Vera");

    // One read on Marco (not the first name on the roster) — the deck now
    // keeps serving Marco until he is placed, instead of round-robining.
    const res = await POST(ctx({ id: event.id }, { candidateName: "Marco", anchorName: "C1000", choice: "candidate" }));
    expect(res.status).toBe(200);

    const next = await (await GET(ctx({ id: event.id }))).json();
    expect(next.candidateName).toBe("Marco");
  });

  it("one-tap 'don't know him' from a notification excludes the candidate and marks the ping read", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");
    const notif = await prisma.inAppNotification.create({
      data: {
        userId: "voter1",
        eventId: event.id,
        type: "know_player",
        title: event.title,
        body: `notifyKnowPlayer:${JSON.stringify({ name: "Jay" })}`,
        url: `/events/${event.id}?knowPlayer=1`,
      },
    });

    const res = await dismiss(ctx({ id: event.id }, { candidateName: "Jay" }));
    expect(res.status).toBe(200);

    const vote = await prisma.knowPlayerVote.findFirst({ where: { eventId: event.id, candidateName: "Jay" } });
    expect(vote?.choice).toBe("skip");
    expect(vote?.anchorName).toBe("");

    const next = await (await GET(ctx({ id: event.id }))).json();
    expect(next.done).toBe(true);

    const updated = await prisma.inAppNotification.findUnique({ where: { id: notif.id } });
    expect(updated?.readAt).not.toBeNull();

    // Idempotent: tapping again is fine.
    const again = await dismiss(ctx({ id: event.id }, { candidateName: "Jay" }));
    expect(again.status).toBe(200);
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id, candidateName: "Jay" } })).toBe(1);
  });

  it("serves the just-added player first when the deck asks for them by name", async () => {
    const event = await seedEvent();
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Marco" } });
    asUser("voter1", "Vera");

    const request = new Request("http://localhost/api/test?candidate=Marco");
    const res = await GET({ request, params: { id: event.id } } as any);
    expect(res.status).toBe(200);
    expect((await res.json()).candidateName).toBe("Marco");
  });

  it("admin reset clears a pre-debut seed so the group can rank the player again", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");
    const vote = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "F1225", choice: "tie" }));
    expect(vote.status).toBe(200);
    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(1);

    mockCheckOwnership.mockResolvedValue({
      isOwner: true, isAdmin: false, session: { user: { id: "owner1", name: "Owner" } },
    } as any);
    const res = await resetSeed(ctx({ id: event.id }, { candidateName: "Jay" }));
    expect(res.status).toBe(200);

    expect(await prisma.knowPlayerVote.count({ where: { eventId: event.id } })).toBe(0);
    const jay = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Jay" } },
    });
    expect(jay?.rating).toBe(1000);
    expect(jay?.initialRating).toBeNull();

    // And the deck offers Jay again.
    asUser("voter1", "Vera");
    const next = await (await GET(ctx({ id: event.id }))).json();
    expect(next.candidateName).toBe("Jay");
    expect(next.informativeVotes).toBe(0);
  });

  it("reset refuses a player with many games, and refuses non-managers", async () => {
    const event = await seedEvent({ jayGames: 5 });
    mockCheckOwnership.mockResolvedValue({
      isOwner: true, isAdmin: false, session: { user: { id: "owner1", name: "Owner" } },
    } as any);
    const veteran = await resetSeed(ctx({ id: event.id }, { candidateName: "Jay" }));
    expect(veteran.status).toBe(400);

    asUser("voter1", "Vera");
    const participant = await resetSeed(ctx({ id: event.id }, { candidateName: "Jay" }));
    expect(participant.status).toBe(403);
  });

  it("coalesces join pings: two different newcomers within the hour produce one ping", async () => {
    const event = await seedEvent();
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Marco" } });
    const lite = { id: event.id, title: event.title, ownerId: "owner1", eloEnabled: true };
    await notifyKnowPlayer(lite, "Jay", `http://localhost/events/${event.id}`);
    await notifyKnowPlayer(lite, "Marco", `http://localhost/events/${event.id}`);

    const jobs = await prisma.notificationJob.findMany({ where: { eventId: event.id, type: "know_player" } });
    expect(jobs).toHaveLength(1);
    expect(JSON.parse(jobs[0].payload).params.name).toBe("Jay");
  });

  it("does not ping about a newcomer already seeded by three consistent reads (bracket rule)", async () => {
    const event = await seedEvent();
    asUser("voter1", "Vera");
    // Beat 1000, beat 1075, lose to 1150 → bracket [1075, 1150], seeded at 3 reads.
    for (const [anchorName, choice] of [
      ["C1000", "candidate"],
      ["D1075", "candidate"],
      ["E1150", "anchor"],
    ] as const) {
      const res = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName, choice }));
      expect(res.status).toBe(200);
    }

    await notifyKnowPlayer(
      { id: event.id, title: event.title, ownerId: "owner1", eloEnabled: true },
      "Jay",
      `http://localhost/events/${event.id}`,
    );
    expect(await prisma.notificationJob.count({ where: { eventId: event.id, type: "know_player" } })).toBe(0);
  });

  it("re-rank: organizer opens a 1-game player; only co-players can vote", async () => {
    const event = await seedEvent({ jayGames: 1 });
    const jayEp = await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Jay" } });
    const veraEp = await prisma.eventPlayer.findFirst({ where: { eventId: event.id, name: "Vera" } });
    const game = await prisma.game.create({ data: { eventId: event.id, dateTime: new Date() } });
    await prisma.gameParticipant.createMany({
      data: [
        { gameId: game.id, eventPlayerId: jayEp!.id },
        { gameId: game.id, eventPlayerId: veraEp!.id },
      ],
    });
    // Not open yet: a played player is not rankable by default.
    asUser("voter1", "Vera");
    expect((await (await GET(ctx({ id: event.id }))).json()).done).toBe(true);

    await seedUser("nils1", "Nils");
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Nils", userId: "nils1" } });

    // The organizer requests the re-rank from the event page.
    mockCheckOwnership.mockResolvedValue({
      isOwner: true, isAdmin: false, session: { user: { id: "owner1", name: "Owner" } },
    } as any);
    const res = await resetSeed(ctx({ id: event.id }, { candidateName: "Jay" }));
    expect(res.status).toBe(200);

    const opened = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Jay" } },
    });
    expect(opened?.needsRerank).toBe(true);
    expect(opened?.rating).toBe(1010); // current rating stays the prior
    expect(opened?.ratingSigma).toBeCloseTo(25 / 3, 5); // widened back out
    expect(opened?.initialRating).toBe(1010);

    // Co-players got the ping (not the whole group).
    const jobs = await prisma.notificationJob.findMany({ where: { eventId: event.id, type: "know_player" } });
    expect(jobs).toHaveLength(1);
    const payload = JSON.parse(jobs[0].payload) as { key: string; url: string; recipientUserIds: string[] };
    expect(payload.key).toBe("notifyKnowPlayerRerank");
    expect(payload.recipientUserIds).toContain("voter1");
    expect(payload.recipientUserIds).not.toContain("nils1");
    // Root-relative so the client resolves it: an absolute URL baked the
    // requesting server's origin into prod pushes, and "Rank" opened localhost.
    expect(payload.url).toBe(`/events/${event.id}?knowPlayer=1`);

    // Nils never shared a game with Jay: Jay is not offered to him (Vera, an
    // unseeded name to Nils, may be), and a direct vote on Jay is refused.
    asUser("nils1", "Nils");
    expect((await (await GET(ctx({ id: event.id }))).json()).candidateName).not.toBe("Jay");
    const nilsVote = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "F1225", choice: "tie" }));
    expect(nilsVote.status).toBe(403);

    // Vera shared the game: offered Jay, and her tie vs the top anchor pulls him up from 1010.
    asUser("voter1", "Vera");
    const next = await (await GET(ctx({ id: event.id }))).json();
    expect(next.candidateName).toBe("Jay");
    const vote = await POST(ctx({ id: event.id }, { candidateName: "Jay", anchorName: "F1225", choice: "tie" }));
    expect(vote.status).toBe(200);
    const after = await prisma.playerRating.findUnique({
      where: { eventId_name: { eventId: event.id, name: "Jay" } },
    });
    expect(after!.rating).toBeGreaterThan(1010);
    expect(after!.needsRerank).toBe(true); // one read does not close the window
  });

  it("offers a legacy Player-only candidate (no EventPlayer row) to the deck", async () => {
    const event = await seedEvent();
    await prisma.eventPlayer.deleteMany({ where: { eventId: event.id, name: "Jay" } });
    await prisma.player.create({ data: { eventId: event.id, name: "Jay" } });
    asUser("voter1", "Vera");

    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    expect((await res.json()).candidateName).toBe("Jay");
  });

  it("lets the owner seed even without a linked player row", async () => {
    const event = await seedEvent();
    asUser("owner1", "Owner");
    mockCheckOwnership.mockResolvedValue({
      isOwner: true,
      isAdmin: false,
      session: { user: { id: "owner1", name: "Owner" } },
    } as any);
    const res = await GET(ctx({ id: event.id }));
    expect(res.status).toBe(200);
    expect((await res.json()).candidateName).toBe("Jay");
  });
});
