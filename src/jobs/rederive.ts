import { sql, migrate } from "../db/pg";
import { derive, repairContact, repairNeighborhood, repairRecordType, repairRestrictions } from "../derive";
import type { ExtractedListing } from "../schema";

/**
 * Recompute `derived` for every listing from the extraction already stored.
 *
 * `derive()` is a pure function of the model's output, but until now the only
 * thing that ran it was extraction — so changing an editorial rule (which
 * neighborhoods count as greater Copenhagen, how a title is composed, where the
 * plausibility band sits) meant bumping SCHEMA_VERSION and re-paying the model
 * for the whole corpus, to answer a question the model was never asked.
 *
 * This is that change, for free: no LLM call, no Apify call.
 */
await migrate();

/**
 * Optional: the listing_groups to re-derive, when you already know which ones
 * moved. `bun run golden` names them, and a rule changed for one post usually
 * moves one row — re-deriving 1807 to write 1 is the expensive way to ask.
 */
const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));

// The NEWEST copy in the cluster, not the canonical post — the text extraction
// actually read (see pendingExtractions), the text the visitor sees, and the
// one an edit or a bump updated. Against the canonical post, 86 of 808 rows
// re-derived from text nobody is looking at: a dwelling, a title, an
// open_ended verdict and now a set of Regler judged on a superseded copy.
//
// LEFT JOIN LATERAL, not inner: a listing whose posts have been re-clustered
// away must still re-derive (with empty text) rather than silently keep a
// stale `derived` forever. posts.text is the resolved text — store.ts runs
// resolveText before insert — so the bump/sharedPost trap is already handled.
const rows = (await sql`
  SELECT l.listing_group, l.data, p.text,
         -- The listing's own day, as text: derive's asap verdict compares it
         -- against available_from, and a Date would round-trip through the
         -- driver's timezone.
         to_char(COALESCE(p.listed_at, p.posted_at), 'YYYY-MM-DD') AS listed_on
  FROM listings l
  LEFT JOIN LATERAL (
    SELECT x.text, x.listed_at, x.posted_at FROM posts x
    WHERE x.listing_group = l.listing_group
    ORDER BY x.posted_at DESC, x.legacy_id DESC LIMIT 1
  ) p ON true
  -- Landlord rows are settled at create/edit time: rederive recomputes dwelling
  -- from text regexes and title from titleFor(), which would clobber the
  -- landlord's explicit boligtype and validated overskrift. Feed rows
  -- (src/landlord-feeds.ts) are rewritten from the landlord's list every hour.
  WHERE l.model NOT IN ('manual', 'feed')
`) as Array<{
  listing_group: string;
  data: ExtractedListing | string;
  text: string | null;
  listed_on: string | null;
}>;

// Narrowed here rather than in the WHERE: an interpolation inside sql`…` is a
// bind parameter, and Bun will not bind a JS array to `= ANY(…)`. The SELECT is
// one round trip whatever it returns; the 1807 UPDATEs were the expensive half.
const todo = only.length === 0 ? rows : rows.filter((r) => only.includes(r.listing_group));

console.log(`Re-deriving ${todo.length} listings`);
let changed = 0;

// Deliberately NOT one transaction. Each UPDATE is a separate round trip over
// the TCP proxy, so wrapping the loop held AccessShareLock on `listings` for
// six minutes — long enough that a container booting in the meantime queued its
// `ALTER TABLE … ADD COLUMN IF NOT EXISTS` behind it, and every site read then
// queued behind the ALTER. Atomicity buys nothing here: derive() is a pure
// recompute of what is already stored, so an interrupted run leaves rows that
// are merely not-yet-updated and finishes on the next invocation.
for (const row of todo) {
  const stored = (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as ExtractedListing;
  // Repairs that must reach the generated columns (they read `data`) are
  // applied here too, so a rule added after extraction still lands corpus-
  // wide without re-paying the model.
  const listing = repairRecordType(
    repairContact(repairRestrictions(repairNeighborhood(stored), row.text ?? "")),
    row.text ?? "",
  );
  const derived = derive(listing, row.text ?? "", row.listed_on);
  const result = await sql`
    UPDATE listings SET data = ${listing}::jsonb, derived = ${derived}::jsonb
    WHERE listing_group = ${row.listing_group}
      AND (data IS DISTINCT FROM ${listing}::jsonb OR derived IS DISTINCT FROM ${derived}::jsonb)
  `;
  if ((result as unknown as { count?: number }).count) changed++;
}

console.log(`${changed} rows updated, ${todo.length - changed} already current`);
process.exit(0);
