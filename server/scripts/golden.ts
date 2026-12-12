import { sql } from "../src/db/pg";
import { derive, repairContact, repairNeighborhood, repairRecordType, repairRestrictions } from "../src/derive";
import type { ExtractedListing } from "../src/schema";

/**
 * The regex classifiers in derive.ts — dwelling, record_type, and the
 * wanted/swap/place gates behind in_scope — are calibrated against the corpus,
 * not against examples. derive.test.ts pins the handful of edges a reader would
 * not guess; this is the other half: every row in the archive, so a rule
 * widened for one post cannot quietly move fifty others.
 *
 * record_type joined the verdict late, and its absence is why it had to: a
 * room/home flip changes neither dwelling nor in_scope, so repairRecordType
 * was the one classifier here that could move rows in silence. Two widenings
 * of it shipped a whole flat as "Værelse" before anyone read the diff.
 *
 * Read-only, and deliberately keyed on post id rather than post text: the
 * corpus is 1.7 MB of prose, which is the same size as the whole repository —
 * and Railway's build snapshot already times out near that. The text stays in
 * the database; git holds only the verdict.
 *
 *   bun run golden           compare, exit 1 on any disagreement
 *   bun run golden --write   accept the current answers as the new baseline
 *
 * A --write diff is the review: it names every listing whose classification
 * moved. Ids the corpus no longer holds, and ids it has gained, are reported
 * but never fail — clustering re-keys a listing when a repost wins the
 * canonical vote, and that is not a classifier change.
 */
const FILE = "data/classifier-golden.json";
const write = process.argv.includes("--write");

// Mirrors rederive.ts: the NEWEST copy in the cluster is the text extraction
// read and the visitor sees, and the same repairs run before derive().
const rows = (await sql`
  SELECT l.listing_group, l.data, p.text,
         to_char(COALESCE(p.listed_at, p.posted_at), 'YYYY-MM-DD') AS listed_on
  FROM listings l
  LEFT JOIN LATERAL (
    SELECT x.text, x.listed_at, x.posted_at FROM posts x
    WHERE x.listing_group = l.listing_group
    ORDER BY x.posted_at DESC, x.legacy_id DESC LIMIT 1
  ) p ON true
  WHERE l.model NOT IN ('manual', 'feed')
`) as Array<{ listing_group: string; data: ExtractedListing | string; text: string | null; listed_on: string | null }>;

const now: Record<string, string> = {};
for (const row of rows) {
  const stored = (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as ExtractedListing;
  const text = row.text ?? "";
  const listing = repairRecordType(repairContact(repairRestrictions(repairNeighborhood(stored), text)), text);
  const d = derive(listing, text, row.listed_on);
  now[row.listing_group] = `${d.dwelling}/${d.in_scope}/${listing.record_type}`;
}

if (write) {
  await Bun.write(FILE, `${JSON.stringify(now, null, 1)}\n`);
  console.log(`Wrote ${Object.keys(now).length} verdicts to ${FILE}`);
  process.exit(0);
}

const golden: Record<string, string> = await Bun.file(FILE).json();
const moved = Object.keys(now).filter((id) => id in golden && golden[id] !== now[id]);
for (const id of moved) console.log(`${id}  ${golden[id]} -> ${now[id]}`);

const gone = Object.keys(golden).filter((id) => !(id in now)).length;
const added = Object.keys(now).filter((id) => !(id in golden)).length;
console.log(`\n${moved.length} of ${Object.keys(now).length} classifications moved (${added} new, ${gone} re-keyed or dropped)`);
if (moved.length) console.log(`If that is the change you meant, run: bun run golden --write`);
process.exit(moved.length ? 1 : 0);
