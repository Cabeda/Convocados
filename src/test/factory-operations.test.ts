import { describe, expect, it, vi } from "vitest";
import { deploymentInProgress, inspectHealth, runRecovery } from "../../scripts/factory/operations.ts";
const config = { url: "https://example.test/health", apps: ["convocados"], recovery: "restart-once" };
describe("production recovery", () => {
  it("waits for deployment jobs while allowing recovery during store publication", () => {
    expect(deploymentInProgress([{ name: "Deploy", status: "in_progress" }])).toBe(true);
    expect(deploymentInProgress([{ name: "Deploy Scheduler Worker", status: "in_progress" }])).toBe(true);
    expect(deploymentInProgress([{ name: "Deploy", status: "completed" }, { name: "Publish to Play Store", status: "in_progress" }])).toBe(false);
    expect(deploymentInProgress([{ name: "Deploy", status: "queued" }])).toBe(false);
  });
  it("treats a successful HTTP response carrying an application error as unhealthy", async () => {
    expect(await inspectHealth(config.url, async () => new Response('{"status":"error"}'))).toBe(false);
    expect(await inspectHealth(config.url, async () => new Response('{"status":"ok"}'))).toBe(true);
    expect(await inspectHealth(config.url, async () => new Response('{"status":"ok","degraded":true}'))).toBe(false);
    expect(await inspectHealth(config.url, async () => { throw new Error("offline"); })).toBe(false);
  });
  it("restarts each configured service once and verifies recovery", async () => {
    const restart = vi.fn();
    const health = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await runRecovery(config, { health, restart, attempted: false, paused: false, deploying: false })).toBe("recovered");
    expect(restart).toHaveBeenCalledExactlyOnceWith("convocados");
  });
  it.each([{ attempted: true }, { paused: true }, { deploying: true }])("preserves the recovery boundary %j", async (override) => {
    const restart = vi.fn();
    expect(await runRecovery(config, { health: async () => false, restart, attempted: false, paused: false, deploying: false, ...override })).toBe("blocked");
    expect(restart).not.toHaveBeenCalled();
  });
});
