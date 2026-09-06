/**
 * Pins what the counts beside the ticks may and may not say.
 *
 * The panel prints a number next to every value, and the promise it makes is
 * the one this repo states elsewhere: a count printed beside a tick is what
 * ticking it returns. Until 2026-09-06 the counts were corpus-wide totals that
 * ignored the filters entirely, so with a rent cap set the panel offered rows
 * the list did not hold.
 *
 * Making them follow the filters has one sharp edge, and it is the reason this
 * script exists: a group's own ticks must NOT narrow its own counts. Count
 * everything under all the filters and the moment you tick Nørrebro, every
 * other område reads 0 and a second one can never be reached — the panel
 * becomes a trap that only ever lets you narrow. facetWhere() drops the
 * group's own filters for exactly that reason, and this asserts both halves.
 *
 * It is SQL — ten statements built out of listingWhere and RELAX_GROUPS — so
 * no unit test reaches it. Throwaway local database, like copies.ts:
 *
 *   createdb boligher_facets
 *   DATABASE_URL=postgresql://$USER@localhost:5432/boligher_facets \
 *     bun run scripts/facets.ts
 */
import { migrate, sql } from "../src/db/pg";
import { facets, parseFilters } from "../src/web/query";

if (!process.env.DATABASE_URL?.includes("localhost")) {
  throw new Error("facets.ts refuses to run against anything but a localhost DATABASE_URL");
}

await migrate();
await sql`TRUNCATE posts CASCADE`;

const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

/**
 * Six listings, chosen so every assertion below has a value that moves and a
 * value that does not. Two boligformer × two områder × a rent either side of
 * 6.000, which is what lets one filter be shown not to disturb another.
 */
const ROWS: Array<{
  id: string;
  form: "room_offer" | "home_offer";
  dwelling: string | null;
  hood: string;
  rent: number;
  furnishing: string;
}> = [
  { id: "R1", form: "room_offer", dwelling: null, hood: "Nørrebro", rent: 5000, furnishing: "furnished" },
  { id: "R2", form: "room_offer", dwelling: null, hood: "Nørrebro", rent: 9000, furnishing: "unfurnished" },
  { id: "R3", form: "room_offer", dwelling: null, hood: "Amager", rent: 5500, furnishing: "furnished" },
  { id: "L1", form: "home_offer", dwelling: "lejlighed", hood: "Nørrebro", rent: 5200, furnishing: "unfurnished" },
  { id: "L2", form: "home_offer", dwelling: "lejlighed", hood: "Amager", rent: 12000, furnishing: "furnished" },
  { id: "L3", form: "home_offer", dwelling: "lejlighed", hood: "Amager", rent: 15000, furnishing: "unfurnished" },
];

for (const row of ROWS) {
  await sql`
    INSERT INTO posts (legacy_id, url, content_hash, raw, posted_at, text, listing_group, source)
    VALUES (${row.id}, ${`https://www.facebook.com/groups/g/permalink/${row.id}/`},
            ${`hash-${row.id}`}, ${{}}::jsonb, ${day(1)}, ${`tekst ${row.id}`},
            ${row.id}, 'facebook')`;
  // Which of the two jsonb columns a filterable value goes in is not a choice:
  // src/db/pg.ts generates each column from one of them, and they are not all
  // on the same side. `neighborhood`, `record_type` and `furnishing` are read
  // out of `data` — the extraction — while `dwelling` and `rent_all_in` are
  // read out of `derived`, which is what derive() computed from it. Put one on
  // the wrong side and its column is NULL and that group's counts are all zero,
  // which is how this fixture failed twice before it passed.
  const data = { record_type: row.form, neighborhood: row.hood, furnishing: row.furnishing };
  const derived = {
    in_scope: 1,
    title: `Test ${row.id}`,
    dwelling: row.dwelling,
    rent_all_in_dkk: row.rent,
  };
  await sql`
    INSERT INTO listings (listing_group, model, schema_version, text_hash, data, derived, source)
    VALUES (${row.id}, 'test', 1, ${`h-${row.id}`}, ${data}::jsonb, ${derived}::jsonb, 'facebook')`;
}

type Facets = {
  forms: Record<string, number>;
  neighborhoods: Array<{ neighborhood: string; n: number }>;
  furnishing: Record<string, number>;
  cpr: Record<string, number>;
  totals: Record<string, number>;
};
const read = async (query: string) =>
  (await facets(query ? parseFilters(new URL(`http://x/?${query}`)) : null)) as Facets;
const hood = (f: Facets, name: string) =>
  f.neighborhoods.find((r) => r.neighborhood === name)?.n ?? 0;

const none = await read("");
const rentCap = await read("rentMax=6000");
const inHood = await read("neighborhood=N%C3%B8rrebro");
const roomsOnly = await read("form=vaerelse");
const both = await read("form=vaerelse&neighborhood=N%C3%B8rrebro");
// Tight enough that only R1 survives, which leaves møblering with one bucket
// holding everything and the rest holding nothing.
const tight = await read("rentMax=5100");

const checks: Array<[string, boolean]> = [
  // The corpus, so the moved numbers below have something to have moved from.
  ["unfiltered counts are the whole corpus", none.forms.vaerelse === 3 && none.forms.lejlighed === 3],
  ["unfiltered områder are the whole corpus", hood(none, "Nørrebro") === 3 && hood(none, "Amager") === 3],

  // The bug this was built for: a filter in one group narrows another's counts.
  ["a rent cap narrows the boligform counts", rentCap.forms.vaerelse === 2 && rentCap.forms.lejlighed === 1],
  ["a rent cap narrows the område counts", hood(rentCap, "Nørrebro") === 2 && hood(rentCap, "Amager") === 1],
  ["an område narrows the boligform counts", inHood.forms.vaerelse === 2 && inHood.forms.lejlighed === 1],
  ["a boligform narrows the område counts", hood(roomsOnly, "Nørrebro") === 2 && hood(roomsOnly, "Amager") === 1],
  ["two groups narrow a third", both.furnishing.furnished === 1 && both.furnishing.unfurnished === 1],

  // The sharp edge. Each group is blind to its own ticks, or its siblings all
  // read zero and the reader can never add a second value.
  ["a boligform does not narrow the boligform counts", roomsOnly.forms.lejlighed === 3],
  ["an område does not narrow the område counts", hood(inHood, "Amager") === 3],
  ["and it still narrows the OTHER group while blind to itself",
    both.forms.lejlighed === 1 && hood(both, "Amager") === 1],

  // A bucket a filter has emptied must read 0, not nothing. The GROUP BY
  // statements only emit the buckets that have rows, and corpus-wide every one
  // of them does — so this only became reachable when the counts started
  // following the filters. An empty count renders as the dash that means "not
  // counted", which is a different claim from "ticking this returns none".
  ["an emptied bucket reads zero rather than blank",
    tight.furnishing.furnished === 1 && tight.furnishing.unfurnished === 0
      && tight.furnishing.tenant_choice === 0 && tight.cpr.allowed === 0],

  // The totals line is the corpus, not the search: the first-run lede and the
  // summary's fallback denominator both read it, and both are sentences about
  // what boligher holds rather than about what is on screen.
  ["the totals stay corpus-wide under any filter",
    rentCap.totals.visible === none.totals.visible && both.totals.visible === none.totals.visible],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}`);
  if (!ok) failed += 1;
}
console.log(`\n${checks.length - failed}/${checks.length} passed`);
process.exit(failed ? 1 : 0);
