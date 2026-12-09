import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { playedGameOccurrences } from "~/lib/gameOccurrences.server";
import { GET as getAttendance } from "~/pages/api/events/[id]/attendance";
import { GET as getPriority } from "~/pages/api/events/[id]/priority/index";

async function seedDisagreement() {
  const user = await prisma.user.create({
    data: { id: "u-real-rita", name: "Real Rita", email: "rita@test.com", emailVerified: true },
  });
  const event = await prisma.event.create({
    data: {
      title: "Disagreement",
      location: "Pitch",
      dateTime: new Date(Date.now() - 2 * 86_400_000),
      maxPlayers: 10,
      ownerId: user.id,
      priorityEnabled: true,
      priorityThreshold: 1,
      priorityWindow: 1,
      priorityMinGames: 1,
      priorityMaxPercent: 100,
    },
  });
  const real = await prisma.eventPlayer.create({
    data: { eventId: event.id, name: "Real Rita", userId: user.id },
  });
  await prisma.priorityEnrollment.create({
    data: { eventId: event.id, userId: user.id, source: "auto", optedIn: true },
  });

  const dateTime = new Date(Date.now() - 86_400_000);
  const game = await prisma.game.create({
    data: {
      eventId: event.id,
      dateTime,
      status: "played",
      scoreOne: 2,
      scoreTwo: 1,
      teamOneName: "Reds",
      teamTwoName: "Blues",
    },
  });
  await prisma.gameParticipant.create({
    data: { gameId: game.id, eventPlayerId: real.id, order: 0, team: "Reds" },
  });
  // A frozen snapshot that names a player who is NOT on the durable roster.
  await prisma.gameHistory.create({
    data: {
      eventId: event.id,
      dateTime,
      status: "played",
      teamOneName: "Reds",
      teamTwoName: "Blues",
      teamsSnapshot: JSON.stringify([
        { team: "Reds", players: [{ name: "Ghost Gary", order: 0 }] },
        { team: "Blues", players: [] },
      ]),
    },
  });

  return { event };
}

function ctx(url: string, id: string) {
  return { request: new Request(url), params: { id } } as any;
}

beforeEach(async () => {
  await prisma.gameParticipant.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.priorityConfirmation.deleteMany();
  await prisma.priorityEnrollment.deleteMany();
  await prisma.playerRating.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
});

describe("Game-row readers when the frozen snapshot disagrees", () => {
  it("reads no occurrences when there are no Events", async () => {
    expect(await playedGameOccurrences([])).toEqual([]);
  });

  it("attendance reports the GameParticipant roster, never the snapshot", async () => {
    const { event } = await seedDisagreement();
    const res = await getAttendance(ctx(`http://localhost/api/events/${event.id}/attendance`, event.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.totalGames).toBe(1);
    expect(body.players.map((p: { name: string }) => p.name)).toEqual(["Real Rita"]);
    expect(JSON.stringify(body)).not.toContain("Ghost Gary");
  });

  it("priority eligibility replays the GameParticipant roster", async () => {
    const { event } = await seedDisagreement();
    const res = await getPriority(ctx(`http://localhost/api/events/${event.id}/priority`, event.id));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible.map((e: { name: string }) => e.name)).toEqual(["Real Rita"]);
    expect(JSON.stringify(body)).not.toContain("Ghost Gary");
  });

  it("ignores the frozen snapshot when the Game has no durable roster", async () => {
    // Before this Change the readers fell back to the snapshot: this Game has
    // no GameParticipant, so only the snapshot names "Ghost Gary".
    const user = await prisma.user.create({
      data: { id: "u-ghost", name: "Ghost Gary", email: "ghost@test.com", emailVerified: true },
    });
    const event = await prisma.event.create({
      data: {
        title: "Empty roster",
        location: "Pitch",
        dateTime: new Date(Date.now() - 2 * 86_400_000),
        maxPlayers: 10,
        ownerId: user.id,
        priorityEnabled: true,
        priorityThreshold: 1,
        priorityWindow: 1,
        priorityMinGames: 1,
        priorityMaxPercent: 100,
      },
    });
    await prisma.priorityEnrollment.create({
      data: { eventId: event.id, userId: user.id, source: "auto", optedIn: true },
    });
    const dateTime = new Date(Date.now() - 86_400_000);
    await prisma.game.create({
      data: { eventId: event.id, dateTime, status: "played", teamOneName: "Reds", teamTwoName: "Blues" },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        teamsSnapshot: JSON.stringify([{ team: "Reds", players: [{ name: "Ghost Gary", order: 0 }] }]),
      },
    });

    const attendance = await (await getAttendance(ctx(`http://localhost/api/events/${event.id}/attendance`, event.id))).json();
    expect(attendance.totalGames).toBe(0);
    expect(JSON.stringify(attendance)).not.toContain("Ghost Gary");

    const priority = await (await getPriority(ctx(`http://localhost/api/events/${event.id}/priority`, event.id))).json();
    // The enrollment still names the account, but it played 0 games: the
    // snapshot did not make it eligible.
    expect(priority.eligible).toEqual([]);
    expect(priority.ineligible[0].reason).toBe("needs 1 games (played 0)");
  });
});
