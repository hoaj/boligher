import { expect, test } from "bun:test";

// images.ts pulls in the pool, which exits the process without a DATABASE_URL.
// The predicate under test touches neither, so a dummy URL keeps this a unit test.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { isOrphanObject } = await import("./images");

/**
 * The sweep deletes bucket objects irrecoverably, so both halves of its guard
 * are pinned: a key some row still points at is never swept, and an
 * unreferenced key young enough to be a write in flight is not either.
 */
const cutoff = Date.parse("2026-08-01T00:00:00Z");
const referenced = new Set(["img/kept.jpg"]);

test("a referenced object is never swept, however old", () => {
  expect(isOrphanObject({ key: "img/kept.jpg", lastModified: "2020-01-01T00:00:00Z" }, referenced, cutoff)).toBe(false);
});

test("an unreferenced object younger than the cutoff may be a write in flight", () => {
  expect(isOrphanObject({ key: "img/new.jpg", lastModified: "2026-08-02T00:00:00Z" }, referenced, cutoff)).toBe(false);
});

test("an unreferenced object older than the cutoff is swept", () => {
  expect(isOrphanObject({ key: "img/leak.jpg", lastModified: "2026-07-31T00:00:00Z" }, referenced, cutoff)).toBe(true);
});

test("an object with no timestamp is left alone", () => {
  expect(isOrphanObject({ key: "img/undated.jpg" }, referenced, cutoff)).toBe(false);
});
