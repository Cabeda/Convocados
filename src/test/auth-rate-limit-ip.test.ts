/**
 * Regression coverage for #1692: production log audit showed Better Auth
 * warning "Rate limiting could not determine a client IP and is falling back
 * to a single shared per-path bucket".
 *
 * The app runs behind Fly's edge proxy, which sets `Fly-Client-IP` to the
 * verified client address. Better Auth must read that header (and only that
 * header) so unrelated clients do not contend for the same auth quota.
 *
 * The auth instance is loaded with NODE_ENV=production because that is the
 * only mode where our rate limiting is enabled and where Better Auth stops
 * falling back to localhost for a missing IP.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const BASE_URL = "http://localhost:4321";
const AUTH_PATH = "/api/auth/ok";
// Better Auth's default window/max for `/ok`: 30 requests per 60 seconds.
const WINDOW_MAX = 30;

type LoadedAuth = {
  handler: (request: Request) => Promise<Response>;
  options: {
    advanced?: {
      ipAddress?: {
        ipAddressHeaders?: string[];
        disableIpTracking?: boolean;
      };
    };
  };
};

function request(headers: Record<string, string>): Request {
  return new Request(`${BASE_URL}${AUTH_PATH}`, { method: "GET", headers });
}

async function consume(auth: LoadedAuth, headers: Record<string, string>, times: number) {
  let last: Response | undefined;
  for (let i = 0; i < times; i++) {
    last = await auth.handler(request(headers));
  }
  return last!;
}

let auth: LoadedAuth;

beforeAll(async () => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  const mod = await import("~/lib/auth.server");
  auth = mod.auth as unknown as LoadedAuth;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("Better Auth client IP resolution (#1692)", () => {
  it("reads the verified Fly client-IP header and not a spoofable forwarded header", () => {
    expect(auth.options.advanced?.ipAddress?.ipAddressHeaders).toEqual(["fly-client-ip"]);
    expect(auth.options.advanced?.ipAddress?.ipAddressHeaders).not.toContain("x-forwarded-for");
  });

  it("resolves real incoming Fly requests into per-client buckets instead of a shared fallback", async () => {
    // If the header were ignored, Better Auth would key every request to the
    // same fallback address and client B would inherit client A's exhausted
    // bucket.
    const clientA = { "fly-client-ip": "203.0.113.10" };
    const clientB = { "fly-client-ip": "203.0.113.11" };

    await consume(auth, clientA, WINDOW_MAX);
    expect((await auth.handler(request(clientA))).status).toBe(429);
    expect((await auth.handler(request(clientB))).status).not.toBe(429);
  });

  it("still throttles a single verified client IP", async () => {
    const client = { "fly-client-ip": "203.0.113.20" };

    for (let i = 0; i < WINDOW_MAX; i++) {
      const res = await auth.handler(request(client));
      expect(res.status).not.toBe(429);
    }

    expect((await auth.handler(request(client))).status).toBe(429);
  });

  it("does not let an untrusted forwarded header open a fresh bucket", async () => {
    // No Fly-Client-IP → no trustworthy client address, so every one of these
    // requests lands in the shared bucket. Varying x-forwarded-for must not
    // mint a new quota.
    for (let i = 0; i < WINDOW_MAX; i++) {
      await auth.handler(request({ "x-forwarded-for": `198.51.100.${i + 1}` }));
    }

    expect((await auth.handler(request({ "x-forwarded-for": "198.51.100.250" }))).status).toBe(429);
  });

  it("ignores an untrusted forwarded header when the trusted header is present", async () => {
    const client = { "fly-client-ip": "203.0.113.30" };

    await consume(auth, client, WINDOW_MAX);

    const spoofed = {
      "fly-client-ip": "203.0.113.30",
      "x-forwarded-for": "198.51.100.99",
    };
    expect((await auth.handler(request(spoofed))).status).toBe(429);
  });
});
