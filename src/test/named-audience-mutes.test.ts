/**
 * A notification addressed to named people can still honour their mutes.
 *
 * `payer_collecting` goes to the roster, which is a list the caller computes, so it bypassed the mute layers a
 * follower-audience job gets: an Event default that mutes player activity, or a person who explicitly un-muted it,
 * were treated like everyone else. `applyMutes` runs the same resolution (ADR 0004 / 0017) over the named list.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { resolveJobAudience } from "~/lib/eventAudience.server";

async function seed(defaults?: object) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  for (const u of ["muted", "forced", "plain"]) {
    await prisma.user.create({ data: { id: `na-${u}-${stamp}`, name: u, email: `na-${u}-${stamp}@test.com` } });
  }
  const event = await prisma.event.create({
    data: {
      title: "Named",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86400_000),
      maxPlayers: 10,
      ...(defaults ? { notificationDefaults: JSON.stringify(defaults) } : {}),
    },
  });
  const id = (u: string) => `na-${u}-${stamp}`;
  await prisma.eventFollow.create({ data: { eventId: event.id, userId: id("muted"), mutePlayerActivity: true } });
  await prisma.eventFollow.create({ data: { eventId: event.id, userId: id("forced"), mutePlayerActivity: false } });
  return { event, id };
}

beforeEach(async () => {
  await prisma.eventFollow.deleteMany({ where: { userId: { startsWith: "na-" } } });
  await prisma.event.deleteMany({ where: { title: "Named" } });
  await prisma.user.deleteMany({ where: { id: { startsWith: "na-" } } });
});

describe("resolveJobAudience with named recipients", () => {
  it("keeps today's behaviour without applyMutes: everyone is open", async () => {
    const { event, id } = await seed();
    const audience = await resolveJobAudience(event.id, "payer_collecting", {
      onlyUserIds: [id("muted"), id("forced"), id("plain")],
    });
    expect([...audience.decisions.values()]).toEqual(["open", "open", "open"]);
  });

  it("applies a person's own mute, a forced un-mute, and no opinion", async () => {
    const { event, id } = await seed();
    const audience = await resolveJobAudience(event.id, "payer_collecting", {
      onlyUserIds: [id("muted"), id("forced"), id("plain")],
      applyMutes: true,
    });
    expect(audience.userIds).toEqual([id("muted"), id("forced"), id("plain")]);
    expect(audience.decisions.get(id("muted"))).toBe("vetoed");
    expect(audience.decisions.get(id("forced"))).toBe("forced");
    expect(audience.decisions.get(id("plain"))).toBe("open");
  });

  it("applies the Event's default mute to someone with no override of their own", async () => {
    const { event, id } = await seed({ mutePlayerActivity: true });
    const audience = await resolveJobAudience(event.id, "payer_collecting", {
      onlyUserIds: [id("plain"), id("forced")],
      applyMutes: true,
    });
    expect(audience.decisions.get(id("plain"))).toBe("vetoed");
    // An explicit un-mute still outranks the Event default.
    expect(audience.decisions.get(id("forced"))).toBe("forced");
  });
});
