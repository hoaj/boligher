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
import { listingById, listingLink, ownerListingById, parseFilters, queryListings } from "../src/web/query";

if (!process.env.DATABASE_URL?.includes("localhost")) {
  throw new Error("copies.ts refuses to run against anything but a localhost DATABASE_URL");
}

await migrate();
await sql`TRUNCATE posts CASCADE`;

const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

/** cluster, id, days ago, deleted on Facebook, source */
const POSTS: Array<[string, string, number, boolean, "facebook" | "manual"]> = [
  ["A", "A1", 1, false, "facebook"], // one live copy
  ["B", "B1", 5, false, "facebook"], // canonical, live — names the cluster
  ["B", "B2", 3, false, "facebook"], // live, and the newest one that still opens
  ["B", "B3", 1, true, "facebook"], // the NEWEST copy, deleted
  ["C", "C1", 4, true, "facebook"], // every copy deleted
  ["C", "C2", 2, true, "facebook"],
  ["D", "D1", 2, true, "facebook"], // a single deleted copy
  // A landlord's own listing, far past any freshness window. It must still be
  // shown: isFresh() exempts manual, and ul.status is the whole of its life.
  ["E", "E1", 90, false, "manual"],
  // A scraped cluster stale on every copy — the freshness rule, still working.
  ["F", "F1", 30, false, "facebook"],
  // A live landlord listing an admin hid after a report. Out of the list, and
  // out of its own URL too — that link is what somebody sharing a fupopslag
  // sends, and it is the one gate the detail page must not skip.
  ["G", "G1", 1, false, "manual"],
];

for (const [cluster, id, ago, deleted, source] of POSTS) {
  await sql`
    INSERT INTO posts (legacy_id, url, content_hash, raw, posted_at, text,
                       listing_group, source, deleted_at)
    VALUES (${id}, ${`https://www.facebook.com/groups/g/permalink/${id}/`},
            ${`hash-${id}`}, ${{}}::jsonb, ${day(ago)}, ${`tekst for ${id}`},
            ${`${cluster}1`}, ${source}, ${deleted ? new Date().toISOString() : null})`;
}

const data = { record_type: "room_offer", in_scope: true, rent_dkk: 5000 };
// in_scope is generated as (derived->>'in_scope')::int::boolean, so it is 1/0.
const derived = { in_scope: 1, title: "Test", neighborhood: "Nørrebro" };
for (const cluster of ["A", "B", "C", "D", "E", "F", "G"]) {
  const manual = cluster === "E" || cluster === "G";
  await sql`
    INSERT INTO listings (listing_group, model, schema_version, text_hash, data, derived, source)
    VALUES (${`${cluster}1`}, ${manual ? "manual" : "test"}, 1, ${`h${cluster}`},
            ${data}::jsonb, ${derived}::jsonb, ${manual ? "manual" : "facebook"})`;
  if (manual) {
    // PUBLIC_GATE only shows a manual listing while moderation says 'live'.
    await sql`INSERT INTO users (id, email) VALUES ('u-test', 'landlord@example.test')
              ON CONFLICT (id) DO NOTHING`;
    await sql`
      INSERT INTO user_listings (listing_group, user_id, status)
      VALUES (${`${cluster}1`}, 'u-test', 'live')`;
  }
}

// The skjul an admin presses on /admin/rapporter. G is live and fresh by every
// other rule, so this row is the only thing standing between it and a reader.
await sql`
  INSERT INTO listing_reports (id, listing_group, reason, status)
  VALUES ('lr-test', 'G1', 'other', 'hidden')`;

// Photo rows for the two listings whose photos must survive or die on opposite
// rules: E is a 90-day-old landlord listing (keep — the upload is the only
// copy there has ever been) and F a 30-day-old scraped one (delete). The prune
// itself needs S3, so this asserts the SELECT that chooses the victims rather
// than running it — that query is the whole decision, and it is the half of
// this change that cannot be undone.
for (const [id, key] of [["E1", "e-key"], ["F1", "f-key"]] as const) {
  await sql`
    INSERT INTO images (hash, legacy_id, position, key, content_type, bytes)
    VALUES (${`hash-${id}`}, ${id}, 0, ${key}, 'image/jpeg', 1000)`;
}
const doomed = (await sql`
  SELECT i.legacy_id FROM images i
  JOIN posts p ON p.legacy_id = i.legacy_id
  WHERE p.source = 'facebook'
    AND p.posted_at < current_date - 7
    AND NOT EXISTS (SELECT 1 FROM posts fp
                    WHERE fp.listing_group = p.listing_group
                      AND fp.posted_at >= current_date - 7)`) as Array<{ legacy_id: string }>;
const prunes = doomed.map((r) => r.legacy_id);

// The detail page's two channels: the public one and the owner's preview. A
// skjul has to separate them — the reader gets nothing, the landlord still
// sees their own listing.
const hiddenPublic = await listingById("G1");
const hiddenOwner = await ownerListingById("G1");
const livePublic = await listingById("A1");

const res = await queryListings(parseFilters(new URL("https://x/api/listings?limit=50")));
const got = res.listings as Array<{ id: string; url?: string }>;
const ids = got.map((g) => g.id);
// The address rides the login-gated redirect and nothing else, so it is read
// the way that route reads it.
const linkB = await listingLink("B1");

const checks: Array<[string, boolean]> = [
  ["a listing with one live copy is shown", ids.includes("A1")],
  ["a deleted newest copy does NOT take its live siblings down", ids.includes("B1")],
  ["and the outbound link is the newest LIVE copy, not the deleted one", linkB !== null && linkB.endsWith("/B2/")],
  ["and the public list never carries the address", got.every((l) => !("url" in l))],
  ["a listing whose every copy is deleted is hidden", !ids.includes("C1")],
  ["a listing whose only copy is deleted is hidden", !ids.includes("D1")],
  ["a landlord's listing is shown however old it is", ids.includes("E1")],
  ["a scraped listing past the freshness window is hidden", !ids.includes("F1")],
  ["matchCount counts only what the list shows", res.matchCount === 3],
  ["a hidden listing is out of the list", !ids.includes("G1")],
  ["a hidden listing is out of its own URL too", hiddenPublic === null],
  ["and its owner still sees it on the preview channel", hiddenOwner !== null],
  ["an ordinary listing still opens on its own URL", livePublic !== null],
  ["the prune keeps a landlord's photos however old the listing", !prunes.includes("E1")],
  ["the prune still takes a stale scraped listing's photos", prunes.includes("F1")],
];

let failed = 0;
for (const [label, ok] of checks) {
  console.log(`${ok ? "  ok  " : "FAIL  "}${label}`);
  if (!ok) failed++;
}
console.log(failed === 0 ? "\nall invariants hold" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
