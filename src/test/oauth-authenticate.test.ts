import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { generateApiKey } from "~/lib/apiKey.server";
import { authenticateRequest, describeRejectedBearer, requireScope } from "~/lib/authenticate.server";
import type { AuthContext } from "~/lib/authenticate.server";

// The rejection log is what makes a broken connector diagnosable; pin the call
// site, not only the helper it formats with.
vi.mock("~/lib/logger.server", () => {
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
  return { logger, createLogger: () => logger };
});
import { logger } from "~/lib/logger.server";

beforeEach(async () => {
  await prisma.$executeRawUnsafe("DELETE FROM oauthAccessToken");
  await prisma.$executeRawUnsafe("DELETE FROM oauthRefreshToken");
  await prisma.$executeRawUnsafe("DELETE FROM oauthClient");
  await prisma.$executeRawUnsafe("DELETE FROM ApiKey");
  await prisma.$executeRawUnsafe("DELETE FROM User WHERE id LIKE 'auth-mw-test-%'");
  await prisma.user.create({
    data: {
      id: "auth-mw-test-user-1",
      name: "Auth MW Test User",
      email: "auth-mw-test@example.com",
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
});

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:4321/api/test", { headers });
}

describe("authenticateRequest", () => {
  describe("API key auth", () => {
    it("authenticates a valid API key", async () => {
      const { raw, hashed } = generateApiKey();
      await prisma.apiKey.create({
        data: {
          name: "Test Key",
          hashedKey: hashed,
          prefix: raw.slice(0, 8),
          userId: "auth-mw-test-user-1",
          scopes: JSON.stringify(["read:events", "write:events"]),
        },
      });

      const ctx = await authenticateRequest(
        makeRequest({ authorization: `Bearer ${raw}` }),
      );
      expect(ctx).not.toBeNull();
      expect(ctx!.authMethod).toBe("api_key");
      expect(ctx!.userId).toBe("auth-mw-test-user-1");
      expect(ctx!.scopes).toContain("read:events");
      expect(ctx!.keyId).toBeDefined();
    });

    it("returns null for invalid API key", async () => {
      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer cvk_invalid_key_here" }),
      );
      expect(ctx).toBeNull();
    });
  });

  describe("OAuth bearer token auth", () => {
    beforeEach(async () => {
      await prisma.oauthClient.create({
        data: {
          id: crypto.randomUUID(),
          name: "Test OAuth App",
          clientId: "auth-mw-oauth-client",
          redirectUris: "",
          type: "web",
          updatedAt: new Date(),
        },
      });
    });

    it("authenticates a valid OAuth token", async () => {
      const now = new Date();
      await prisma.oauthAccessToken.create({
        data: {
          id: crypto.randomUUID(),
          token: "valid_oauth_token",
          expiresAt: new Date(now.getTime() + 3600_000),
          clientId: "auth-mw-oauth-client",
          userId: "auth-mw-test-user-1",
          scopes: "openid read:events",
        },
      });

      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer valid_oauth_token" }),
      );
      expect(ctx).not.toBeNull();
      expect(ctx!.authMethod).toBe("oauth");
      expect(ctx!.userId).toBe("auth-mw-test-user-1");
      expect(ctx!.scopes).toContain("openid");
      expect(ctx!.scopes).toContain("read:events");
      expect(ctx!.clientId).toBe("auth-mw-oauth-client");
    });

    it("rejects an expired OAuth token", async () => {
      const past = new Date(Date.now() - 3600_000);
      await prisma.oauthAccessToken.create({
        data: {
          id: crypto.randomUUID(),
          token: "expired_oauth_token",
          expiresAt: past,
          clientId: "auth-mw-oauth-client",
          userId: "auth-mw-test-user-1",
          scopes: "openid",
        },
      });

      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer expired_oauth_token" }),
      );
      expect(ctx).toBeNull();
    });

    it("rejects a revoked OAuth token (#2324)", async () => {
      await prisma.oauthAccessToken.create({
        data: {
          id: crypto.randomUUID(),
          token: "revoked_oauth_token",
          expiresAt: new Date(Date.now() + 3600_000),
          clientId: "auth-mw-oauth-client",
          userId: "auth-mw-test-user-1",
          scopes: "openid",
          revoked: new Date(),
        },
      });

      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer revoked_oauth_token" }),
      );
      expect(ctx).toBeNull();
    });

    it("rejects an unknown bearer token", async () => {
      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer unknown_token_xyz" }),
      );
      expect(ctx).toBeNull();
    });

    it("summarises the claims of a rejected JWT for the auth log", () => {
      const b64 = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const token = [
        b64({ alg: "EdDSA", kid: "key-1" }),
        b64({
          iss: "https://elsewhere.example",
          aud: ["https://elsewhere.example/api/mcp"],
          exp: 1,
          scope: "read:events",
          sub: "u1",
          client_id: "c1",
        }),
        "signature",
      ].join(".");

      const summary = describeRejectedBearer(token);
      expect(summary).toMatchObject({
        segments: 3,
        alg: "EdDSA",
        kid: "key-1",
        iss: "https://elsewhere.example",
        aud: ["https://elsewhere.example/api/mcp"],
        scope: "read:events",
        hasSub: true,
        clientId: "c1",
      });
      // The token itself must never reach the log.
      expect(JSON.stringify(summary)).not.toContain("signature");
    });

    it("logs the claim summary when a bearer token is rejected on the MCP endpoint", async () => {
      vi.mocked(logger.warn).mockClear();
      const ctx = await authenticateRequest(
        new Request("http://localhost:4321/api/mcp", {
          method: "POST",
          headers: { authorization: "Bearer not.a.jwt" },
        }),
      );
      expect(ctx).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ segments: 3 }),
        "oauth bearer rejected",
      );
    });

    it("stays quiet for a rejected bearer on other routes", async () => {
      // ~47 routes call this; several are unlimited reads, so an unscoped warn
      // is a log-flood vector, not a diagnostic.
      vi.mocked(logger.warn).mockClear();
      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer not.a.jwt" }),
      );
      expect(ctx).toBeNull();
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe("no auth", () => {
    it("returns null when no authorization header is present", async () => {
      const ctx = await authenticateRequest(makeRequest());
      expect(ctx).toBeNull();
    });
  });

  describe("local test token bypass", () => {
    it("authenticates with local_test_token in non-production", async () => {
      const ctx = await authenticateRequest(
        makeRequest({ authorization: "Bearer local_test_token" }),
      );
      expect(ctx).not.toBeNull();
      expect(ctx!.authMethod).toBe("oauth");
      expect(ctx!.userId).toBe("demo-organizer-001");
      expect(ctx!.scopes).toContain("*");
      expect(ctx!.clientId).toBe("local-dev-client");
    });
  });
});

describe("requireScope", () => {
  it("returns true for session auth (wildcard)", () => {
    const ctx: AuthContext = {
      userId: "u1",
      scopes: ["*"],
      authMethod: "session",
    };
    expect(requireScope(ctx, "read:events")).toBe(true);
    expect(requireScope(ctx, "manage:payments")).toBe(true);
  });

  it("returns true when scope is present", () => {
    const ctx: AuthContext = {
      userId: "u1",
      scopes: ["openid", "read:events"],
      authMethod: "oauth",
    };
    expect(requireScope(ctx, "read:events")).toBe(true);
  });

  it("returns false when scope is missing", () => {
    const ctx: AuthContext = {
      userId: "u1",
      scopes: ["openid", "read:events"],
      authMethod: "oauth",
    };
    expect(requireScope(ctx, "write:events")).toBe(false);
  });

  it("returns false for API key without required scope", () => {
    const ctx: AuthContext = {
      userId: "u1",
      scopes: ["read:events"],
      authMethod: "api_key",
      keyId: "k1",
    };
    expect(requireScope(ctx, "manage:players")).toBe(false);
  });
});
