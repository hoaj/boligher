/**
 * Pins what a deleted Facebook post may and may not take down with it.
 *
 * 41% of listings carry more than one post, so "hide the deleted ones" has a
 * sharp edge: an author who deletes one cross-post while leaving the other up
 * still has a home to let, and the newest copy is exactly the one the card
 * links to. Get it wrong in either direction and it is invisible — the listing
 * silently vanishes, or the card keeps sending readers to a dead link.
 *
 * The invariants are SQL, spread across hasLiveCopy() and the LATERAL that
 * picks the displayed copy in query.ts, so no unit test can reach them. This
 * builds the four clusters that matter in a throwaway local database and
 * asserts what comes back out of queryListings().
 *
 *   createdb boligher_copies
 *   DATABASE_URL=postgresql://$USER@localhost:5432/boligher_copies \
 *     bun run scripts/copies.ts
 */
import { migrate, sql } from "../src/db/pg";
import { parseFilters, queryListings } from "../src/web/query";

if (!process.env.DATABASE_URL?.includes("localhost")) {
  throw new Error("copies.ts refuses to run against anything but a localhost DATABASE_URL");
}

await migrate();
await sql`TRUNCATE posts CASCADE`;

const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

/** cluster, id, days ago, deleted on Facebook */
const POSTS: Array<[string, string, number, boolean]> = [
  ["A", "A1", 1, false], // one live copy
  ["B", "B1", 5, false], // canonical, live — names the cluster
  ["B", "B2", 3, false], // live, and the newest one that still opens
  ["B", "B3", 1, true], // the NEWEST copy, deleted
  ["C", "C1", 4, true], // every copy deleted
  ["C", "C2", 2, true],
  ["D", "D1", 2, true], // a single deleted copy
];

for (const [cluster, id, ago, deleted] of POSTS) {
  await sql`
    INSERT INTO posts (legacy_id, url, content_hash, raw, posted_at, text,
                       listing_group, source, deleted_at)
    VALUES (${id}, ${`https://www.facebook.com/groups/g/permalink/${id}/`},
            ${`hash-${id}`}, ${{}}::jsonb, ${day(ago)}, ${`tekst for ${id}`},
            ${`${cluster}1`}, 'facebook', ${deleted ? new Date().toISOString() : null})`;
}

const data = { record_type: "room_offer", in_scope: true, rent_dkk: 5000 };
// in_scope is generated as (derived->>'in_scope')::int::boolean, so it is 1/0.
const derived = { in_scope: 1, title: "Test", neighborhood: "Nørrebro" };
for (const cluster of ["A", "B", "C", "D"]) {
  await sql`
    INSERT INTO listings (listing_group, model, schema_version, text_hash, data, derived)
    VALUES (${`${cluster}1`}, 'test', 1, ${`h${cluster}`}, ${data}::jsonb, ${derived}::jsonb)`;
}

const res = await queryListings(parseFilters(new URL("https://x/api/listings?limit=50")));
const got = (res.listings as Array<{ id: string; url: string }>).map((l) => ({ id: l.id, url: l.url }));
const ids = got.map((g) => g.id);
const shownB = got.find((g) => g.id === "B1");

const checks: Array<[string, boolean]> = [
  ["a listing with one live copy is shown", ids.includes("A1")],
  ["a deleted newest copy does NOT take its live siblings down", ids.includes("B1")],
  ["and the card links to the newest LIVE copy, not the deleted one", !!shownB && shownB.url.endsWith("/B2/")],
  ["a listing whose every copy is deleted is hidden", !ids.includes("C1")],
  ["a listing whose only copy is deleted is hidden", !ids.includes("D1")],
  ["matchCount counts only what the list shows", res.matchCount === 2],
];

let failed = 0;
for (const [label, ok] of checks) {
  console.log(`${ok ? "  ok  " : "FAIL  "}${label}`);
  if (!ok) failed++;
}
console.log(failed === 0 ? "\nall invariants hold" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
