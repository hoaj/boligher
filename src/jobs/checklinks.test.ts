import { expect, test } from "bun:test";

// checklinks.ts pulls in the pool, which exits the process without a
// DATABASE_URL. verdictFrom touches neither the database nor Facebook.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { verdictFrom, shouldAbort } = await import("./checklinks");

/**
 * The titles are the real ones, captured on 2026-08-26 from four pages: a live
 * post with an excerpt, a live post that leads with a photo so Facebook prints
 * the group name alone, a deleted post, and the login bounce.
 *
 * This is the one piece of the checker that can be wrong without failing: a
 * mis-read title does not throw, it quietly hides a live home or keeps a dead
 * one on the front page. Everything else — the cadence, the batch size, the
 * gap — is a number that can only cost time.
 */

test("a live post's title carries its group name", () => {
  const html = "<title>Kollektiver i København - ukommerciel gruppe | Roomie søges</title>";
  expect(verdictFrom(200, html)).toBe("live");
});

test("a live photo post prints the group name alone and is still live", () => {
  expect(verdictFrom(200, "<title>Ledige Lejligheder KBH</title>")).toBe("live");
});

test("a deleted post falls back to the bare product name", () => {
  expect(verdictFrom(200, "<title>Facebook</title>")).toBe("deleted");
});

/**
 * The four ways to be wrong about our own request rather than about the post.
 * Every one of them must read "unknown": writing any of them down as "deleted"
 * is how a Facebook outage or an IP block empties the site in one cycle.
 */
test("a redirect to the login wall is not a verdict", () => {
  expect(verdictFrom(302, "")).toBe("unknown");
});

test("a rate limit is not a verdict", () => {
  expect(verdictFrom(429, "")).toBe("unknown");
});

test("the 400 Facebook answers a browser User-Agent is not a verdict", () => {
  expect(verdictFrom(400, "<title>Error</title>")).toBe("unknown");
});

test("a truncated body with no title at all is not a verdict", () => {
  expect(verdictFrom(200, "<!DOCTYPE html><html><head><meta charset=")).toBe("unknown");
});

/**
 * deleted_at is terminal, so a run that believes a block is a mass deletion
 * cannot be undone by the next healthy one. These four pin the only thing
 * standing in the way.
 */
test("a full batch with not one live post is a block, not a mass deletion", () => {
  expect(shouldAbort(0, 120)).toBe(true);
});

test("a single live reading is enough to trust the batch", () => {
  expect(shouldAbort(1, 120)).toBe(false);
});

test("a short queue of genuinely deleted posts is not an outage", () => {
  expect(shouldAbort(0, 3)).toBe(false);
});

test("an empty run has nothing to distrust", () => {
  expect(shouldAbort(0, 0)).toBe(false);
});
