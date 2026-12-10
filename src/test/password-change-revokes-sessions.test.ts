import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { auth } from "~/lib/auth.server";
import { hashPassword } from "better-auth/crypto";

// With 30-day sliding web sessions (#2312), a password change must evict the
// user's other sessions — otherwise a copied session cookie outlives the one
// remedy users are told to apply. Reviewer finding (a) on PR #2313.
const PASSWORD = "old-password-1";

beforeEach(async () => {
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
});

async function seedUser(id: string) {
  const user = await prisma.user.create({
    data: { id, name: "Revoker", email: `${id}@example.com`, emailVerified: true },
  });
  await prisma.account.create({
    data: {
      id: `${id}-acc`,
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: await hashPassword(PASSWORD),
    },
  });
  return user;
}

async function signIn(email: string): Promise<Headers> {
  const res = await auth.api.signInEmail({
    body: { email, password: PASSWORD },
    asResponse: true,
  });
  expect(res.status).toBe(200);
  const pair = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("better-auth.session_token="))
    ?.split(";")[0];
  expect(pair).toBeTruthy();
  return new Headers({ cookie: pair! });
}

describe("password change session revocation", () => {
  it("revokeOtherSessions:true deletes the user's other Session rows", async () => {
    const user = await seedUser("u-revoke");
    const device1 = await signIn(user.email);
    const device2 = await signIn(user.email);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);

    const res = await auth.api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "new-password-2", revokeOtherSessions: true },
      headers: device1,
      asResponse: true,
    });
    expect(res.status).toBe(200);

    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
    // The other device is evicted; the current session is rotated — the old
    // cookie dies and the fresh session rides the change-password response.
    expect(await auth.api.getSession({ headers: device2 })).toBeNull();
    expect(await auth.api.getSession({ headers: device1 })).toBeNull();
    const freshPair = res.headers
      .getSetCookie()
      .find((c) => c.startsWith("better-auth.session_token="))
      ?.split(";")[0];
    expect(freshPair).toBeTruthy();
    expect(await auth.api.getSession({ headers: new Headers({ cookie: freshPair! }) })).not.toBeNull();
  });

  it("revokeOtherSessions:false keeps the other sessions (why the flag matters)", async () => {
    const user = await seedUser("u-keep");
    const device1 = await signIn(user.email);
    await signIn(user.email);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);

    const res = await auth.api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "new-password-2", revokeOtherSessions: false },
      headers: device1,
      asResponse: true,
    });
    expect(res.status).toBe(200);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);
  });
});
