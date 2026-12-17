import { describe, it, expect } from "vitest";
import { openApiSpec } from "../lib/openapi";
import pkg from "../../package.json";

describe("OpenAPI spec", () => {
  it("has valid openapi version 3.1.0", () => {
    expect(openApiSpec.openapi).toBe("3.1.0");
  });

  it("has info with title and version", () => {
    expect(openApiSpec.info.title).toBe("Convocados API");
    expect(openApiSpec.info.version).toBeDefined();
  });

  it("serves the package version so the contract tracks the app", () => {
    expect(openApiSpec.info.version).toBe(pkg.version);
  });

  it("has paths defined", () => {
    expect(Object.keys(openApiSpec.paths).length).toBeGreaterThan(0);
  });

  it("includes core event endpoints", () => {
    expect(openApiSpec.paths["/api/events"]).toBeDefined();
    expect(openApiSpec.paths["/api/events/{id}"]).toBeDefined();
    expect(openApiSpec.paths["/api/events/{id}/players"]).toBeDefined();
    expect(openApiSpec.paths["/api/events/{id}/teams"]).toBeDefined();
  });

  it("includes the per-event reminder timings endpoint", () => {
    expect(openApiSpec.paths["/api/events/{id}/reminder-timings"]?.get).toBeDefined();
    expect(openApiSpec.paths["/api/events/{id}/reminder-timings"]?.put).toBeDefined();
  });

  it("includes health endpoint", () => {
    expect(openApiSpec.paths["/api/health"]).toBeDefined();
  });

  it("includes public events endpoint", () => {
    expect(openApiSpec.paths["/api/events/public"]).toBeDefined();
  });

  it("includes user endpoints", () => {
    expect(openApiSpec.paths["/api/users/{id}"]).toBeDefined();
  });

  it("includes webhook endpoints", () => {
    expect(openApiSpec.paths["/api/events/{id}/webhooks"]).toBeDefined();
  });

  it("all paths have at least one method", () => {
    for (const [path, methods] of Object.entries(openApiSpec.paths)) {
      const methodKeys = Object.keys(methods as object).filter((k) =>
        ["get", "post", "put", "patch", "delete"].includes(k),
      );
      expect(methodKeys.length, `${path} should have at least one HTTP method`).toBeGreaterThan(0);
    }
  });

  it("all operations have summary and responses", () => {
    for (const [path, methods] of Object.entries(openApiSpec.paths)) {
      for (const [method, op] of Object.entries(methods as Record<string, any>)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
        expect(op.summary, `${method.toUpperCase()} ${path} missing summary`).toBeDefined();
        expect(op.responses, `${method.toUpperCase()} ${path} missing responses`).toBeDefined();
      }
    }
  });

  it("declares JSON response schemas for the first migrated operations", () => {
    const typed: Array<[string, "get" | "post"]> = [
      ["/api/events/{id}/seasons/{seasonId}/rank", "get"],
      ["/api/admin/check", "get"],
      ["/api/push/vapid-public-key", "get"],
      ["/api/push/test", "post"],
      ["/api/me/notifications", "get"],
      ["/api/me/notification-preferences", "get"],
      ["/api/events/{id}/notification-defaults", "get"],
    ];

    for (const [path, method] of typed) {
      const op = (openApiSpec.paths as Record<string, any>)[path]?.[method];
      expect(
        op?.responses?.["200"]?.content?.["application/json"]?.schema,
        `${method.toUpperCase()} ${path} must declare a JSON response schema`,
      ).toBeDefined();
    }
  });

  it("declares autoConfirmed on the event players payload", () => {
    const op = (openApiSpec.paths as Record<string, any>)["/api/events/{id}"]?.get;
    const schema = op?.responses?.["200"]?.content?.["application/json"]?.schema;
    const players = schema?.properties?.players;
    expect(players?.type).toBe("array");
    expect(players?.items?.properties?.autoConfirmed?.type).toBe("boolean");
  });

  it("marks the anonymous read operations with an empty security array", () => {
    const anonymousPaths = [
      "/api/health",
      "/api/openapi.json",
      "/api/events/public",
      "/api/events/{id}",
      "/api/events/{id}/status",
      "/api/events/{id}/calendar",
      "/api/events/{id}/calendar.ics",
      "/api/users/{id}",
      "/api/users/{id}/stats",
      "/api/users/{id}/calendar.ics",
      "/api/invite/{token}",
      "/api/push/vapid-public-key",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-authorization-server",
    ];

    for (const path of anonymousPaths) {
      const op = (openApiSpec.paths as Record<string, any>)[path]?.get;
      expect(op, `${path} GET missing`).toBeDefined();
      expect(op.security, `${path} GET must declare security: []`).toEqual([]);
    }
  });

  it("never marks a mutation as anonymous", () => {
    for (const [path, methods] of Object.entries(openApiSpec.paths)) {
      for (const [method, op] of Object.entries(methods as Record<string, any>)) {
        if (method === "get") continue;
        expect(op.security, `${method.toUpperCase()} ${path} must not be anonymous`).not.toEqual([]);
      }
    }
  });
});
