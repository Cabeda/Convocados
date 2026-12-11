import { describe, it, expect } from "vitest";
import path from "node:path";
import { ESLint } from "eslint";

/**
 * The request-origin guardrail: never mint an absolute URL from the request's
 * own origin.
 *
 * Behind Fly's reverse proxy `new URL(request.url).origin` is the app's internal
 * address. `POST /api/events/:id/know-player/reset` passed it into
 * `resetCandidate`, which baked `http://localhost:4321` into the stored
 * notification links, so the production "Re-rank Nuno Prucha Leite" push opened
 * the viewer's own machine.
 *
 * This test pins the ESLint rule that bans the shape. Its absence is the
 * failure mode: deleting or de-scoping the config block would let the same bug
 * back in with no test failing.
 */
const eslint = new ESLint();
const abs = (p: string) => path.join(process.cwd(), p);
const RULE = "no-restricted-syntax";

/** Rule ids the config reports for `code` as if it lived at `filePath`. */
async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: abs(filePath) });
  return result.messages.map((m) => m.ruleId ?? "");
}

describe("the request-origin guardrail rejects an origin taken from request.url", () => {
  it("rejects new URL(request.url).origin, the shape that shipped localhost into prod pushes", async () => {
    const ids = await ruleIds(
      `export const origin = new URL(request.url).origin;`,
      "src/pages/api/probe.ts",
    );
    expect(ids).toContain(RULE);
  });

  it("rejects .host and .hostname on the same expression", async () => {
    const hostIds = await ruleIds(
      `export const host = new URL(request.url).host;`,
      "src/pages/api/probe.ts",
    );
    const hostnameIds = await ruleIds(
      `export const host = new URL(request.url).hostname;`,
      "src/pages/api/probe.ts",
    );
    expect(hostIds).toContain(RULE);
    expect(hostnameIds).toContain(RULE);
  });

  it("rejects destructuring the request URL, the shape that bypasses the member rule", async () => {
    const ids = await ruleIds(
      `const { origin } = new URL(request.url);\nexport { origin };`,
      "src/pages/api/probe.ts",
    );
    expect(ids).toContain(RULE);
  });
});

describe("the request-origin guardrail leaves the honest shapes alone", () => {
  it("allows a relative notification link", async () => {
    const ids = await ruleIds(
      `export const link = (id: string) => \`/events/\${id}?knowPlayer=1\`;`,
      "src/lib/probe.server.ts",
    );
    expect(ids).not.toContain(RULE);
  });

  it("allows the canonical base URL from BETTER_AUTH_URL", async () => {
    const ids = await ruleIds(
      `export const base = import.meta.env.BETTER_AUTH_URL ?? "https://convocados.cabeda.dev";`,
      "src/lib/probe.server.ts",
    );
    expect(ids).not.toContain(RULE);
  });

  it("allows the public origin from the forwarded headers", async () => {
    const ids = await ruleIds(
      `export const origin = \`\${request.headers.get("x-forwarded-proto") ?? "https"}://\${request.headers.get("x-forwarded-host") ?? request.headers.get("host")}\`;`,
      "src/pages/api/probe.ts",
    );
    expect(ids).not.toContain(RULE);
  });

  it("allows reading the request path, which is relative by construction", async () => {
    const ids = await ruleIds(
      `export const path = new URL(request.url).pathname;`,
      "src/pages/api/probe.ts",
    );
    expect(ids).not.toContain(RULE);
  });
});
