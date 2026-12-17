import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { computeHomeActions } from "~/lib/homeActions.server";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

beforeEach(async () => {
  await prisma.mvpVote.deleteMany();
  await prisma.gamePayment.deleteMany();
  await prisma.playerPayment.deleteMany();
  await prisma.eventCost.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

async function seedUser(id = "u1", name = "Alice") {
  return prisma.user.create({ data: { id, name, email: `${id}@test.com`, emailVerified: true } });
}

async function seedEvent(opts: {
  ownerId?: string;
  title?: string;
  dateTime: Date;
  maxPlayers?: number;
  durationMinutes?: number;
  mvpEnabled?: boolean;
}) {
  return prisma.event.create({
    data: {
      title: opts.title ?? "Game",
      location: "Pitch",
      dateTime: opts.dateTime,
      maxPlayers: opts.maxPlayers ?? 10,
      durationMinutes: opts.durationMinutes ?? 60,
      isPublic: true,
      ownerId: opts.ownerId ?? null,
      ...(opts.mvpEnabled !== undefined ? { mvpEnabled: opts.mvpEnabled } : {}),
    },
  });
}

describe("computeHomeActions", () => {
  it("returns fill_spots for an owned game with open spots within 72h", async () => {
    const user = await seedUser();
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() + 24 * HOUR) });
    await prisma.player.createMany({
      data: [0, 1, 2].map((order) => ({ eventId: event.id, name: `P${order}`, order })),
    });
    const actions = await computeHomeActions(user.id);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "fill_spots", eventId: event.id, spotsLeft: 7 });
  });

  it("does not return fill_spots outside the 72h window", async () => {
    const user = await seedUser();
    await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() + 5 * DAY) });
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("returns settle_score for an owned game that ended without a score", async () => {
    const user = await seedUser();
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() - 2 * HOUR) });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 1 * HOUR),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: null,
        scoreTwo: null,
      },
    });
    const actions = await computeHomeActions(user.id);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "settle_score", eventId: event.id });
  });

  it("does not return settle_score once a score exists", async () => {
    const user = await seedUser();
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() - 2 * HOUR) });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 1 * HOUR),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 3,
        scoreTwo: 1,
      },
    });
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("returns pay_share with the outstanding amount", async () => {
    const user = await seedUser();
    const event = await seedEvent({ dateTime: new Date(Date.now() - DAY) });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 30, currency: "EUR" } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - DAY), status: "played" },
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Alice", amount: 15, status: "pending" },
    });
    const actions = await computeHomeActions(user.id);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "pay_share", eventId: event.id, amount: 15, currency: "EUR" });
  });

  it("does not return pay_share once the share is paid", async () => {
    const user = await seedUser();
    const event = await seedEvent({ dateTime: new Date(Date.now() - DAY) });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - DAY), status: "played" },
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Alice", amount: 15, status: "paid" },
    });
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("does not return pay_share for a future game", async () => {
    const user = await seedUser();
    const event = await seedEvent({ dateTime: new Date(Date.now() + 2 * DAY) });
    await prisma.eventCost.create({ data: { eventId: event.id, totalAmount: 30, currency: "EUR" } });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() + 2 * DAY), status: "upcoming" },
    });
    await prisma.gamePayment.create({
      data: { gameId: game.id, eventPlayerId: ep.id, playerName: "Alice", amount: 15, status: "pending" },
    });
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("returns vote_mvp for a participant who hasn't voted, and clears after voting", async () => {
    const user = await seedUser();
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR) });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 1 * HOUR),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 2,
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
          { team: "Blues", players: [{ name: "Carol", order: 0 }] },
        ]),
      },
    });

    const before = await computeHomeActions(user.id);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ type: "vote_mvp", eventId: event.id });

    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: `name:Alice`,
        voterName: "Alice",
        votedForPlayerId: "name:Bob",
        votedForName: "Bob",
      },
    });
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("does not resurface vote_mvp after voting as name: once a linked Player row exists", async () => {
    const user = await seedUser();
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR) });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    // Alice voted before any linked Player row existed, so the vote is stored
    // under her name key; the linked row appearing must not resurrect the task.
    await prisma.player.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 1 * HOUR),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 2,
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Alice", order: 0 }, { name: "Bob", order: 1 }] },
          { team: "Blues", players: [{ name: "Carol", order: 0 }] },
        ]),
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: `name:Alice`,
        voterName: "Alice",
        votedForPlayerId: "name:Bob",
        votedForName: "Bob",
      },
    });
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("keys vote_mvp to the linked EventPlayer, not a renamed User.name", async () => {
    const linked = await seedUser("u-linked", "Bruno");
    const outsider = await seedUser("u-out", "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR) });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: linked.id } });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Zoe", userId: outsider.id } });
    const history = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 1 * HOUR),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 2,
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Alice", order: 0 }] },
          { team: "Blues", players: [{ name: "Bob", order: 0 }] },
        ]),
      },
    });
    await prisma.mvpVote.create({
      data: {
        gameHistoryId: history.id,
        voterPlayerId: "name:Alice",
        voterName: "Alice",
        votedForPlayerId: "name:Bob",
        votedForName: "Bob",
      },
    });

    // The linked player already voted under the EventPlayer name.
    expect(await computeHomeActions(linked.id)).toEqual([]);
    // The outsider renamed itself to "Alice"; its EventPlayer is not on the
    // roster, so it is not offered the vote the endpoint would reject.
    expect(await computeHomeActions(outsider.id)).toEqual([]);
  });

  it("returns vote_mvp for a linked player on the durable Game roster", async () => {
    const user = await seedUser("u-durable", "Alice");
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR) });
    const ep = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - 1 * HOUR), status: "played" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: ep.id, order: 0 } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 1,
      },
    });

    const actions = await computeHomeActions(user.id);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "vote_mvp", eventId: event.id });
  });

  it("does not offer vote_mvp from a stale snapshot when the Game has a durable roster", async () => {
    const user = await seedUser("u-stale", "Alice");
    await prisma.user.create({ data: { id: "u-bob-stale", name: "Bob", email: "bob-stale@test.com", emailVerified: true } });
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR) });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Alice", userId: user.id } });
    const bob = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Bob", userId: "u-bob-stale" } });
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - 1 * HOUR), status: "played" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameParticipant.create({ data: { gameId: game.id, eventPlayerId: bob.id, order: 0 } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 1,
        teamsSnapshot: JSON.stringify([{ team: "Reds", players: [{ name: "Alice", order: 0 }] }]),
      },
    });

    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("offers vote_mvp to the Game roster, not the frozen snapshot names", async () => {
    const rita = await seedUser("u-rita", "Rita");
    await seedUser("u-ghost", "Ghost");
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR), mvpEnabled: true });
    const ritaEp = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Real Rita", userId: rita.id },
    });
    await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Ghost Gary", userId: "u-ghost" },
    });
    const game = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - HOUR),
        status: "played",
        scoreOne: 2,
        scoreTwo: 1,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ritaEp.id, team: "one", order: 0 },
    });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 1,
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Ghost Gary", order: 0 }] },
        ]),
      },
    });

    const ritaActions = await computeHomeActions(rita.id);
    expect(ritaActions).toHaveLength(1);
    expect(ritaActions[0]).toMatchObject({ type: "vote_mvp", eventId: event.id });
    expect(await computeHomeActions("u-ghost")).toEqual([]);
  });

  it("suppresses settle_score when the resolved Game has a score and the history does not", async () => {
    const user = await seedUser();
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() - 2 * HOUR) });
    const game = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - HOUR),
        status: "played",
        scoreOne: 3,
        scoreTwo: 1,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: null,
        scoreTwo: null,
      },
    });

    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("reads settle timing from a re-timed Game, not the frozen history date", async () => {
    const user = await seedUser();
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() - 30 * MIN) });
    const gameTime = new Date(Date.now() - 3 * HOUR);
    const historyTime = new Date(Date.now() - 5 * HOUR);
    const game = await prisma.game.create({
      data: { eventId: event.id, dateTime: gameTime, status: "played" },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: historyTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: null,
        scoreTwo: null,
      },
    });

    const actions = await computeHomeActions(user.id);
    const settle = actions.find((a) => a.type === "settle_score");
    expect(settle).toMatchObject({ eventId: event.id, dateTime: gameTime.toISOString() });
  });

  it("does not offer settle_score for a Game re-timed into the future", async () => {
    const user = await seedUser();
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() + 2 * HOUR) });
    const game = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() + HOUR),
        status: "upcoming",
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - HOUR),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: null,
        scoreTwo: null,
      },
    });

    expect(await computeHomeActions(user.id).then((a) => a.some((x) => x.type === "settle_score"))).toBe(false);
  });

  it("does not return settle_score from a stale history when a recent Game has no history row", async () => {
    const user = await seedUser("u-stale-window-settle", "Alice");
    const event = await seedEvent({ ownerId: user.id, dateTime: new Date(Date.now() - 10 * DAY) });
    // A recent played Game with no history row admits the event through the
    // `games` arm of playedInWindow, but it is not an occurrence on its own.
    await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - DAY), status: "played" },
    });
    // The only occurrence is the 10-day-old, unscored history — outside the
    // 7-day post-game window. Its deadline would already be in the past.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 10 * DAY),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: null,
        scoreTwo: null,
      },
    });

    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("does not return vote_mvp from a stale history when a recent Game has no history row", async () => {
    const user = await seedUser("u-stale-window-vote", "Real Rita");
    const event = await seedEvent({ dateTime: new Date(Date.now() - 10 * DAY), mvpEnabled: true });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Real Rita", userId: user.id } });
    // Recent played Game, no history row — admits the event via the games arm.
    await prisma.game.create({
      data: { eventId: event.id, dateTime: new Date(Date.now() - DAY), status: "played" },
    });
    // The only occurrence is 10 days old; on the snapshot bridge Rita is the
    // eligible player, but the post-game window has long since closed.
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - 10 * DAY),
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 1,
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Real Rita", order: 0 }] },
        ]),
      },
    });

    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("does not resurface vote_mvp for a vote stored on a sibling history", async () => {
    const user = await seedUser("u-sibling", "Real Rita");
    const event = await seedEvent({ dateTime: new Date(Date.now() - 2 * HOUR), mvpEnabled: true });
    const ep = await prisma.eventPlayer.create({
      data: { eventId: event.id, name: "Real Rita", userId: user.id },
    });
    const game = await prisma.game.create({
      data: {
        eventId: event.id,
        dateTime: new Date(Date.now() - HOUR),
        status: "played",
        scoreOne: 2,
        scoreTwo: 1,
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { currentGameId: game.id } });
    await prisma.gameParticipant.create({
      data: { gameId: game.id, eventPlayerId: ep.id, team: "one", order: 0 },
    });
    const canonical = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 1,
        teamsSnapshot: JSON.stringify([
          { team: "Reds", players: [{ name: "Real Rita", order: 0 }] },
        ]),
      },
    });
    const sibling = await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: game.dateTime,
        status: "played",
        teamOneName: "Reds",
        teamTwoName: "Blues",
        scoreOne: 2,
        scoreTwo: 1,
      },
    });

    const before = await computeHomeActions(user.id);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ type: "vote_mvp", eventId: event.id });

    await prisma.mvpVote.create({
      data: {
        gameHistoryId: sibling.id,
        gameId: game.id,
        voterPlayerId: "name:Real Rita",
        voterName: "Real Rita",
        votedForPlayerId: "name:Bob",
        votedForName: "Bob",
      },
    });
    expect(canonical.id).not.toBe(sibling.id);
    expect(await computeHomeActions(user.id)).toEqual([]);
  });

  it("caps at 3 and orders by deadline ascending", async () => {
    const user = await seedUser();
    for (const [i, hours] of [4, 1, 3, 2].entries()) {
      const event = await seedEvent({
        ownerId: user.id,
        title: `E${i}`,
        dateTime: new Date(Date.now() + hours * HOUR),
      });
      await prisma.player.create({ data: { eventId: event.id, name: "P0", order: 0 } });
    }
    const actions = await computeHomeActions(user.id);
    expect(actions).toHaveLength(3);
    const deadlines = actions.map((a) => new Date(a.deadline).getTime());
    expect(deadlines).toEqual([...deadlines].sort((a, b) => a - b));
    expect(actions.map((a) => a.eventTitle)).toEqual(["E1", "E3", "E2"]);
  });
});
