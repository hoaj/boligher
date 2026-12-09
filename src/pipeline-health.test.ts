import { expect, test } from "bun:test";
import { health, type Run } from "./pipeline-health";

// src/pipeline-health.ts decides when the fixer (fixer/README.md) is started.
const H = 3_600_000;
const NOW = Date.parse("2026-12-09T12:25:00Z");
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString();
const run = (hoursAgo: number, over: Partial<Run> = {}): Run => ({
  startedAt: at(hoursAgo),
  finishedAt: at(hoursAgo - 0.1),
  ok: true,
  groupsOk: 10,
  groupsFailed: 0,
  ...over,
});
const failed = { ok: false, error: "al udtrækning fejlede" };

test("a good last run is healthy, whatever came before", () => {
  expect(health([run(2.4, failed), run(1.4, failed), run(0.4)], NOW).state).toBe("healthy");
});

test("one failed run is not yet broken", () => {
  expect(health([run(1.4), run(0.4, failed)], NOW)).toEqual({
    state: "unsure",
    reason: `one run went wrong (${at(0.4)}): the run failed`,
  });
});

test("two failed runs in a row are broken: failed, killed, or every group down", () => {
  expect(health([run(1.4, failed), run(0.4, failed)], NOW).state).toBe("broken");
  expect(health([run(1.4, { finishedAt: null }), run(0.4, { groupsOk: 0, groupsFailed: 10 })], NOW)).toEqual({
    state: "broken",
    reason: `two runs in a row went wrong; the last (${at(0.4)}): every Facebook group failed`,
  });
});

test("a run still in flight is not judged; one unfinished after 50 minutes was killed", () => {
  // 0.4 h ago and unfinished: running; the two before it decide
  expect(health([run(2.4), run(1.4, failed), run(0.4, { finishedAt: null })], NOW).state).toBe("unsure");
  expect(health([run(1.9, failed), run(0.9, { finishedAt: null })], NOW).state).toBe("broken");
});

test("two hours without a run is broken; an empty log too", () => {
  expect(health([run(2.1)], NOW)).toEqual({ state: "broken", reason: `no ingest run has started since ${at(2.1)}` });
  expect(health([run(1.9)], NOW).state).toBe("healthy");
  expect(health([], NOW).state).toBe("broken");
});

test("the order of the log does not matter", () => {
  expect(health([run(0.4, failed), run(1.4, failed), run(2.4)], NOW).state).toBe("broken");
});
