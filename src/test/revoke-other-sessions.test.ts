import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { auth } from "~/lib/auth.server";
import { hashPassword } from "better-auth/crypto";

// Passwordless accounts (e.g. Google-only) have no password to change, so
// "sign out other devices" is their only session-revocation path under the
// 30-day sliding session (#2312, reviewer finding 1 on PR #2313). Mint two
// real sessions via a temporary credential, then delete the credential so the
// user is passwordless at revocation time — the state the UI control serves.
const PASSWORD = "temp-password-1";

beforeEach(async () => {
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
});

async function signIn(email: string): Promise<Headers> {
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, asResponse: true });
  expect(res.status).toBe(200);
  const pair = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("better-auth.session_token="))
    ?.split(";")[0];
  expect(pair).toBeTruthy();
  return new Headers({ cookie: pair! });
}

describe("revokeOtherSessions", () => {
  it("deletes a passwordless user's other sessions and keeps the current one", async () => {
    const user = await prisma.user.create({
      data: { id: "u-google", name: "Gia", email: "gia@example.com", emailVerified: true },
    });
    await prisma.account.create({
      data: {
        id: "u-google-cred",
        accountId: user.id,
        providerId: "credential",
        userId: user.id,
        password: await hashPassword(PASSWORD),
      },
    });
    const device1 = await signIn(user.email);
    const device2 = await signIn(user.email);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);

    // The user is passwordless from here on (Google-only account).
    await prisma.account.deleteMany({ where: { userId: user.id } });

    const res = await auth.api.revokeOtherSessions({ headers: device1, asResponse: true });
    expect(res.status).toBe(200);

    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
    expect(await auth.api.getSession({ headers: device2 })).toBeNull();
    expect(await auth.api.getSession({ headers: device1 })).not.toBeNull();
  });
});
