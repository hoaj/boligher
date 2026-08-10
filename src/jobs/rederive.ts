import { sql, migrate } from "../db/pg";
import { derive } from "../derive";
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

// LEFT JOIN, not inner: a listing whose canonical post has been re-clustered
// away must still re-derive (with empty text) rather than silently keep a
// stale `derived` forever. posts.text is the resolved text — store.ts runs
// resolveText before insert — so the bump/sharedPost trap is already handled.
const rows = (await sql`
  SELECT l.listing_group, l.data, p.text
  FROM listings l
  LEFT JOIN posts p ON p.legacy_id = l.listing_group AND p.listing_group = l.listing_group
`) as Array<{
  listing_group: string;
  data: ExtractedListing | string;
  text: string | null;
}>;

console.log(`Re-deriving ${rows.length} listings`);
let changed = 0;

await sql.begin(async (tx) => {
  for (const row of rows) {
    const listing = (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as ExtractedListing;
    const derived = derive(listing, row.text ?? "");
    const result = await tx`
      UPDATE listings SET derived = ${derived}::jsonb
      WHERE listing_group = ${row.listing_group}
        AND derived IS DISTINCT FROM ${derived}::jsonb
    `;
    if ((result as unknown as { count?: number }).count) changed++;
  }
});

console.log(`${changed} rows updated, ${rows.length - changed} already current`);
process.exit(0);
