import { expect, test } from "bun:test";
import { deployEvent, deployHealth } from "./deploy-health";

// src/deploy-health.ts decides when ops-watch opens a deploy issue for the fixer (fixer/README.md).
const NOW = Date.parse("2026-12-15T16:00:00Z");
const payload = (type: string, over: Record<string, unknown> = {}) => ({
  type,
  details: { status: "SUCCESS" },
  resource: { environment: { name: "production" }, service: { name: "worker" }, deployment: { id: "d1" } },
  timestamp: "2026-12-15T15:50:00.000Z",
  ...over,
});

test("a production deployment event gives its service, its type's suffix and its time", () => {
  expect(deployEvent(payload("Deployment.failed"), NOW)).toEqual({
    service: "worker",
    status: "failed",
    at: "2026-12-15T15:50:00.000Z",
  });
});

test("other events and other environments are ignored", () => {
  expect(deployEvent(payload("VolumeAlert.triggered"), NOW)).toBeNull();
  expect(deployEvent(payload("Deployment.failed", { resource: { environment: { name: "pr-1" }, service: { name: "web" } } }), NOW)).toBeNull();
  expect(deployEvent({ type: "Deployment.failed" }, NOW)).toBeNull();
  expect(deployEvent("not json", NOW)).toBeNull();
});

test("a payload without a usable timestamp is dated now", () => {
  expect(deployEvent(payload("Deployment.deployed", { timestamp: "soon" }), NOW)?.at).toBe("2026-12-15T16:00:00.000Z");
});

test("a service whose latest event failed is broken, and named", () => {
  const h = deployHealth([
    { service: "web", status: "deployed", at: "2026-12-15T15:00:00.000Z" },
    { service: "worker", status: "failed", at: "2026-12-15T15:50:00.000Z" },
  ]);
  expect(h.state).toBe("broken");
  expect(h.reason).toBe("the last deploy of worker failed (2026-12-15T15:50:00.000Z)");
});

test("only a failed or a finished deploy is kept: a crash, a build or a cron run of the old deployment must not clear a failure", () => {
  for (const type of ["Deployment.crashed", "Deployment.building", "Deployment.completed", "Deployment.removed"]) {
    expect(deployEvent(payload(type), NOW)).toBeNull();
  }
  expect(deployEvent(payload("Deployment.deployed"), NOW)?.status).toBe("deployed");
});

test("no events is healthy", () => {
  expect(deployHealth([])).toEqual({ state: "healthy", reason: "no deploy event yet" });
});
