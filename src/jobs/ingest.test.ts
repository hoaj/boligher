import { expect, test } from "bun:test";

// ingest.ts pulls in the pool, which exits the process without a DATABASE_URL.
// sinceFor touches neither the database nor Apify, so a dummy URL keeps this a
// unit test.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { sinceFor, inWindow, inDayWindow, backoffDecision } = await import("./ingest");

/**
 * Every minute this function moves the window back is money, and every minute
 * it moves it forward is a post lost for good, so all three branches are
 * pinned. FLOOR_MS is 0 since 2026-08-18, so the floor never binds and the
 * window opens at the watermark itself — these tests are what would catch it
 * being raised again by accident.
 */
const run = new Date("2026-08-15T12:00:00Z");

test("no watermark cold-starts instead of computing a floor", () => {
  expect(sinceFor({ lastPostAt: null, lastRunAt: run })).toBe("14 days");
});

test("a fresh watermark opens the window at itself, not before it", () => {
  // Busy group: the newest post is 5 minutes old. With FLOOR_MS = 0 the clock
  // leg is the run itself, so the watermark leg wins and nothing is re-bought.
  // Under the old 20-minute floor this was 11:40 — six minutes of paid overlap.
  const lastPostAt = new Date("2026-08-15T11:55:00Z");
  expect(sinceFor({ lastPostAt, lastRunAt: run })).toBe("2026-08-15T11:55:01.000Z");
});

test("a watermark older than the floor is used as-is, plus a second", () => {
  // Quiet group: nothing posted for two days, so the floor never binds and the
  // run re-buys nothing at all.
  const lastPostAt = new Date("2026-08-13T09:30:00Z");
  expect(sinceFor({ lastPostAt, lastRunAt: run })).toBe("2026-08-13T09:30:01.000Z");
});

test("a missing last run falls back to the watermark itself", () => {
  // Rows written before last_run_at existed must not produce an Invalid Date.
  // At FLOOR_MS = 0 the fallback floor IS the watermark, so the clock leg wins
  // by one second and this one path re-buys the watermark post — the +1s that
  // exists to avoid exactly that is defeated here. It costs one post per such
  // row per run, and only until that group's next run writes a last_run_at.
  const lastPostAt = new Date("2026-08-15T11:55:00Z");
  expect(sinceFor({ lastPostAt, lastRunAt: null })).toBe("2026-08-15T11:55:00.000Z");
});

/**
 * The CLI reads back to the window's start and says whether it got there
 * (reachedSince). The window is applied here, and a reading that stopped short
 * of the watermark is the one way posts go missing, so it must say so.
 */
const post = (legacyId: string, time: string) => ({ legacyId, time });
const reading = (reachedSince: boolean | null, ...posts: ReturnType<typeof post>[]) => ({ posts, reachedSince });

test("keeps the posts from the watermark on, and sees no gap when the reading reached --since", () => {
  const state = { lastPostAt: new Date("2026-08-15T11:00:00Z"), lastRunAt: run };
  const read = reading(true, post("3", "2026-08-15T11:50:00Z"), post("2", "2026-08-15T11:00:01Z"), post("1", "2026-08-15T11:00:00Z"));
  const { posts, gap } = inWindow(read, state, run);
  expect(posts.map((p) => p.legacyId)).toEqual(["3", "2"]);
  expect(gap).toBe(false);
});

test("a reading that stopped short of --since is a gap", () => {
  const state = { lastPostAt: new Date("2026-08-15T08:00:00Z"), lastRunAt: run };
  const { posts, gap } = inWindow(reading(false, post("2", "2026-08-15T11:50:00Z"), post("1", "2026-08-15T10:00:00Z")), state, run);
  expect(posts.length).toBe(2);
  expect(gap).toBe(true);
});

test("a cold start takes the last fourteen days and has no watermark to miss", () => {
  const state = { lastPostAt: null, lastRunAt: null };
  const { posts, gap } = inWindow(reading(false, post("2", "2026-08-10T12:00:00Z"), post("1", "2026-07-30T12:00:00Z")), state, run);
  expect(posts.map((p) => p.legacyId)).toEqual(["2"]);
  expect(gap).toBe(false);
});

test("a quiet group: nothing new, the reading reached --since, no gap", () => {
  const state = { lastPostAt: new Date("2026-08-15T08:00:00Z"), lastRunAt: run };
  expect(inWindow(reading(true), state, run)).toEqual({ posts: [], gap: false });
});

test("mail and link checks keep the 07-22 UTC day; the night only reads groups", () => {
  expect([6, 7, 22, 23, 0].map(inDayWindow)).toEqual([false, true, true, false, false]);
});

/** Hourly runs, newest first, `fetched` posts each, the newest one hour before `now`. */
const runs = (now: Date, ...fetched: number[]) =>
  fetched.map((n, i) => ({ runStartedAt: new Date(now.getTime() - (i + 1) * 3600_000), fetched: n, markers: 0 }));

test("a group read empty three times rests two hours, six times four", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  expect(backoffDecision(runs(now, 0, 0), now)).toEqual({ skip: false, streak: 2 });
  expect(backoffDecision(runs(now, 0, 0, 0), now)).toEqual({ skip: true, streak: 3 });
  expect(backoffDecision(runs(now, 0, 0, 0, 0, 0, 0), now)).toEqual({ skip: true, streak: 6 });
  // Two hours after the newest empty run the three-run rest is over, the six-run one is not.
  const later = new Date(now.getTime() + 3600_000);
  expect(backoffDecision(runs(now, 0, 0, 0), later).skip).toBe(false);
  expect(backoffDecision(runs(now, 0, 0, 0, 0, 0, 0), later).skip).toBe(true);
});

test("a run with a post ends the streak", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  expect(backoffDecision(runs(now, 0, 1, 0, 0, 0), now)).toEqual({ skip: false, streak: 1 });
});
