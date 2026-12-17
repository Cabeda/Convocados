import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openApiSpec } from "../lib/openapi";
import { apiErrorMessage, apiFetch, apiRequest } from "../lib/api/client";
import { checkApiClient, renderApiClient } from "../lib/api/generate";

const METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("generated API client", () => {
  it("emits an operation for every method and path in the description", () => {
    const output = renderApiClient(openApiSpec);
    for (const [path, item] of Object.entries(openApiSpec.paths)) {
      for (const method of Object.keys(item)) {
        if (!METHODS.has(method)) continue;
        expect(output, `${method} ${path}`).toContain(`"${method.toUpperCase()} ${path}":`);
      }
    }
  });

  it("types path params and the request body from the description", () => {
    const output = renderApiClient(openApiSpec);
    expect(output).toContain('"PUT /api/events/{id}/title": {');
    expect(output).toContain("title?: string;");
  });

  it("changes the emitted body type when the description drifts", () => {
    const output = renderApiClient({
      paths: {
        "/api/things/{id}": {
          put: {
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            requestBody: {
              content: {
                "application/json": {
                  schema: { type: "object", properties: { count: { type: "integer" } } },
                },
              },
            },
          },
        },
      },
    });
    expect(output).toContain("count?: number;");
    expect(output).not.toContain("count?: string;");
  });

  it("types a nullable field as a union with null", () => {
    const output = renderApiClient({
      paths: {
        "/api/things/{id}": {
          patch: {
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            requestBody: {
              content: {
                "application/json": {
                  schema: { type: "object", properties: { position: { type: ["string", "null"] } } },
                },
              },
            },
          },
        },
      },
    });
    expect(output).toContain("position?: string | null;");
  });

  it("types the response from a declared JSON schema", () => {
    const output = renderApiClient({
      paths: {
        "/api/things/{id}": {
          get: {
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: {
              "200": {
                description: "A thing",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["id"],
                      properties: { id: { type: "string" }, count: { type: "integer" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(output).toContain("response: {");
    expect(output).toContain("id: string;");
    expect(output).toContain("count?: number;");
  });

  it("keeps a nullable response a union with null", () => {
    const output = renderApiClient({
      paths: {
        "/api/things/{id}": {
          get: {
            responses: {
              "200": {
                description: "A thing, or null",
                content: {
                  "application/json": {
                    schema: {
                      type: ["object", "null"],
                      properties: { id: { type: "string" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(output).toContain("response: { id?: string } | null;");
  });

  it("selects the lowest declared 2xx JSON response and ignores non-JSON content", () => {
    const output = renderApiClient({
      paths: {
        "/api/things": {
          get: {
            responses: {
              "500": {
                description: "Boom",
                content: { "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } } },
              },
              "201": {
                description: "Created",
                content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } },
              },
              "202": {
                description: "Accepted",
                content: { "text/plain": { schema: { type: "string" } } },
              },
            },
          },
        },
      },
    });
    expect(output).toContain("response: {");
    expect(output).toContain("id?: string;");
    expect(output).not.toContain("error?: string;");
  });

  it("leaves the response out when no JSON schema is declared", () => {
    const output = renderApiClient({
      paths: {
        "/api/things": {
          get: { responses: { "204": { description: "No content" } } },
        },
      },
    });
    expect(output).not.toContain("response:");
  });

  it("fails the check mode when the committed output is stale", () => {
    const fresh = renderApiClient(openApiSpec);
    expect(checkApiClient(fresh, openApiSpec)).toBeNull();
    expect(checkApiClient(`${fresh}\n// stale\n`, openApiSpec)).toContain("out of date");
  });

  it("the committed operation map is current with the description on disk", () => {
    const committed = readFileSync(path.join(repoRoot, "src/lib/api/generated.ts"), "utf-8");
    expect(checkApiClient(committed, openApiSpec)).toBeNull();
  });

  it("the event read's generated response carries the autoConfirmed marker", () => {
    const committed = readFileSync(path.join(repoRoot, "src/lib/api/generated.ts"), "utf-8");
    expect(committed).toContain('"GET /api/events/{id}"');
    expect(committed).toMatch(/"GET \/api\/events\/\{id\}":[\s\S]*?autoConfirmed\?: boolean/);
  });

  it("rejects a request body that drifts from the description at compile time", () => {
    const call = () =>
      // @ts-expect-error `title` is a string in the description
      apiRequest("PUT /api/events/{id}/title", { params: { id: "e1" }, body: { title: 42 } });
    expect(typeof call).toBe("function");
  });
});

describe("apiRequest", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("substitutes path params, sends JSON and returns the parsed body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ title: "Cup" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const data = await apiRequest("PUT /api/events/{id}/title", {
      params: { id: "abc def" },
      body: { title: "Cup" },
    });

    expect(data).toEqual({ title: "Cup" });
    expect(fetchMock).toHaveBeenCalledWith("/api/events/abc%20def/title", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Cup" }),
    });
  });

  it("appends query params and sends no body when none is given", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await apiRequest("GET /api/events/public", { query: { sport: "football", hasSpots: true } });

    expect(fetchMock).toHaveBeenCalledWith("/api/events/public?sport=football&hasSpots=true", {
      method: "GET",
    });
  });

  it("passes an abort signal and cookie credentials through to fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    await apiRequest("GET /api/events/public", {
      init: { signal: controller.signal, credentials: "include" },
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/events/public", {
      method: "GET",
      signal: controller.signal,
      credentials: "include",
    });
  });

  it("merges caller headers into the JSON request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await apiRequest("POST /api/events/{id}/players", {
      params: { id: "e1" },
      body: { name: "Ana" },
      init: { headers: { "Idempotency-Key": "k1" } },
    });

    expect(fetchMock).toHaveBeenCalledWith("/api/events/e1/players", {
      method: "POST",
      headers: { "Idempotency-Key": "k1", "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ana" }),
    });
  });

  it("returns the raw response for a caller that needs the bytes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } }),
      ),
    );

    const response = await apiFetch("GET /api/me/export");

    expect(await response.text()).toBe('{"ok":true}');
  });

  it("throws the server message and status on a failed response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Only the event owner can do this." }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      apiRequest("PUT /api/events/{id}/sport", { params: { id: "e1" }, body: { sport: "tennis" } }),
    ).rejects.toMatchObject({
      status: 403,
      message: "Only the event owner can do this.",
      payload: { error: "Only the event owner can do this." },
    });
  });
});

describe("apiErrorMessage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function failureFrom(body: string, status: number, contentType?: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(body, { status, headers: contentType ? { "Content-Type": contentType } : {} }),
      ),
    );
    return apiRequest("GET /api/events/public").catch((reason: unknown) => reason);
  }

  it("shows the localized fallback when the body carried no message", async () => {
    const reason = await failureFrom("Bad gateway", 502);

    expect(apiErrorMessage(reason, "Algo salió mal")).toBe("Algo salió mal");
  });

  it("shows the server's message when the body carried one", async () => {
    const reason = await failureFrom(
      JSON.stringify({ error: "Solo el dueño puede hacer esto." }),
      403,
      "application/json",
    );

    expect(apiErrorMessage(reason, "Algo salió mal")).toBe("Solo el dueño puede hacer esto.");
  });
});
