import { expect, test } from "bun:test";

// ingest.ts pulls in the pool, which exits the process without a DATABASE_URL.
// sinceFor touches neither the database nor Apify, so a dummy URL keeps this a
// unit test.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { sinceFor, limitFor } = await import("./ingest");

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
 * The cap is the whole cost story of adding a group: uncapped, a busy group's
 * first run is 300 posts at $1.50 before anyone has read one.
 */
test("a cold start buys ten posts, a watermarked group the full limit", () => {
  expect(limitFor({ lastPostAt: null, lastRunAt: run })).toBe(10);
  expect(limitFor({ lastPostAt: null, lastRunAt: null })).toBe(10);
  expect(limitFor({ lastPostAt: new Date("2026-08-15T11:55:00Z"), lastRunAt: run })).toBe(300);
});
