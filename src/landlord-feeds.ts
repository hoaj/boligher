import { sql } from "./db/pg";
import { derive, titleFor, type Derived, type Dwelling } from "./derive";
import { SCHEMA_VERSION, listingSchema, type ExtractedListing, type Neighborhood } from "./schema";
import { textHash } from "./store";

/**
 * Landlords' own lists of available homes ("ledige lejemål"), read with one CLI
 * each, made with site-cli-creator like the facebook-groups CLI:
 * https://github.com/hoaj/heimstaden-plugin, https://github.com/hoaj/kereby-plugin,
 * https://github.com/hoaj/letsstay-plugin, https://github.com/hoaj/balder-plugin,
 * https://github.com/hoaj/akf-plugin and https://github.com/hoaj/newsec-plugin.
 *
 * A feed is structured data, not prose, so it skips the model the way a manual
 * listing does: each home becomes one posts row and one listings row whose
 * `data` is a complete ExtractedListing built here (model 'feed'). The list is
 * the truth about what is available — a home on it is live, a home that left it
 * is let or withdrawn, and gets posts.deleted_at like a Facebook post its author
 * deleted. Freshness and expiry do not apply (src/web/query.ts): a feed home is
 * on the site exactly as long as it is on the landlord's list.
 */

/** What every feed CLI's `home list` returns, as far as boligher reads it. */
export interface FeedHome {
  id: string;
  url: string;
  address: string;
  postcode: string;
  city: string | null;
  rooms: number | null;
  areaM2: number;
  rentDKK: number;
  /** ISO date; null when available now, or (Kereby) not stated. */
  availableFrom?: string | null;
  description?: string | null;
  /** The card headline (Kereby, Balder, Newsec) or building name (AKF). */
  title?: string | null;
  /** The site's own home type: Lejlighed, Lejelejlighed, Rækkehus, Studiebolig … */
  type?: string | null;
  /** Heimstaden's studiebolig: let to students only. */
  studentHousing?: boolean;
  petsAllowed?: boolean;
  imageUrl: string | null;
}

export interface Feed {
  /** posts.source and listings.source; also the id prefix. */
  source: string;
  /** The landlord's name, shown as the listing's author. */
  name: string;
  bin: string;
}

export const FEEDS: Feed[] = [
  { source: "heimstaden", name: "Heimstaden", bin: process.env.HEIMSTADEN_BIN ?? "heimstaden" },
  { source: "kereby", name: "Kereby", bin: process.env.KEREBY_BIN ?? "kereby" },
  { source: "letsstay", name: "Lets Stay", bin: process.env.LETSSTAY_BIN ?? "letsstay" },
  { source: "balder", name: "Balder", bin: process.env.BALDER_BIN ?? "balder" },
  { source: "akf", name: "AKF", bin: process.env.AKF_BIN ?? "akf" },
  { source: "newsec", name: "Newsec", bin: process.env.NEWSEC_BIN ?? "newsec" },
];

/** One reading is one plain HTTP request; this is for a hung process. */
const READ_TIMEOUT_MS = 2 * 60_000;

export type Cli = (bin: string, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/**
 * The landlord's available homes. Throws on any failure, so a failed reading
 * never reads as "every home was let": the sync only runs on a full list.
 */
export async function readFeed(feed: Feed, cli: Cli = runCli): Promise<FeedHome[]> {
  const { exitCode, stdout, stderr } = await cli(feed.bin, ["home", "list"]);
  let out: { homes?: FeedHome[]; error?: { kind?: string; message?: string } } | null = null;
  try {
    out = JSON.parse(stdout);
  } catch {
    // Reported below with stderr.
  }
  if (exitCode === 0 && Array.isArray(out?.homes)) return out.homes;
  const error = out?.error;
  throw new Error(
    `${feed.source} ${error ? `${error.kind}: ${error.message}` : `exit ${exitCode}: ${stderr.trim().slice(-300)}`}`,
  );
}

async function runCli(bin: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([bin, ...args], {
    env: { ...process.env, SITE_CLI_NONINTERACTIVE: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), READ_TIMEOUT_MS);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Postcode → the site's område, for the metro area only (METRO in derive.ts).
 * Ranges are inclusive. A shared postcode goes to its largest område: 2300 is
 * Amager, though Islands Brygge and Ørestad share it. A home outside every
 * range is outside what boligher covers and is not stored at all.
 */
const POSTCODES: Array<[number, number, Neighborhood]> = [
  [1000, 1399, "Indre By"],
  [1400, 1449, "Christianshavn"],
  [1450, 1499, "Indre By"],
  [1500, 1799, "Vesterbro"],
  [1800, 2000, "Frederiksberg"],
  [2100, 2100, "Østerbro"],
  [2150, 2150, "Nordhavn"],
  [2200, 2200, "Nørrebro"],
  [2300, 2300, "Amager"],
  [2400, 2400, "Bispebjerg / Nordvest"],
  [2450, 2450, "Sydhavn"],
  [2500, 2500, "Valby"],
  [2600, 2600, "Glostrup"],
  [2605, 2605, "Brøndby"],
  [2610, 2610, "Rødovre"],
  [2620, 2620, "Albertslund"],
  [2625, 2625, "Vallensbæk"],
  [2630, 2630, "Høje-Taastrup"],
  [2635, 2635, "Ishøj"],
  [2640, 2640, "Høje-Taastrup"],
  [2650, 2650, "Hvidovre"],
  [2660, 2660, "Brøndby"],
  [2665, 2665, "Vallensbæk"],
  [2700, 2700, "Brønshøj-Husum"],
  [2720, 2720, "Vanløse"],
  [2730, 2730, "Herlev"],
  [2740, 2740, "Skovlunde"],
  [2750, 2750, "Ballerup"],
  [2760, 2760, "Ballerup"],
  [2770, 2770, "Tårnby"],
  [2791, 2791, "Dragør"],
  [2800, 2800, "Lyngby-Taarbæk"],
  [2820, 2820, "Gentofte"],
  [2830, 2830, "Lyngby-Taarbæk"],
  [2860, 2860, "Gladsaxe"],
  [2870, 2870, "Gentofte"],
  [2880, 2880, "Gladsaxe"],
  [2900, 2900, "Hellerup"],
  [2920, 2930, "Gentofte"],
];

export function neighborhoodFor(postcode: string): Neighborhood | null {
  const n = Number(postcode);
  if (!Number.isInteger(n)) return null;
  return POSTCODES.find(([from, to]) => n >= from && n <= to)?.[2] ?? null;
}

/**
 * The site's home type; everything that is not a flat is a house of some kind.
 * A studiebolig is let to students only, so it is a kollegium on boligher: the
 * students looking for one find it, and nobody else mistakes it for a flat.
 * A type named studiebolig or ungdomsbolig without the students-only flag
 * (Lets Stay's Studio 22: students and young professionals under 35) is a
 * kollegium too, as the word is in a Facebook post (DWELLING_RULES in derive.ts).
 */
function dwellingFor(home: FeedHome): Dwelling {
  if (home.studentHousing || /studiebolig|ungdomsbolig/i.test(home.type ?? "")) return "kollegium";
  return !home.type || /lejlighed/i.test(home.type) ? "lejlighed" : "hus";
}

export interface FeedListing {
  id: string;
  url: string;
  text: string;
  data: ExtractedListing;
  derived: Derived;
}

/**
 * A seniorbolig (Newsec's titles say so; 50+ or 60+ in the text) is let by age,
 * and boligher has no way to show that rule on a card or in a filter, so those
 * homes are left out rather than shown as flats anyone can rent.
 */
const SENIOR = /seniorbolig/i;

/**
 * One home as boligher stores it, or null when it is outside the metro area
 * or a seniorbolig.
 * Every field the model would have answered gets the schema's null/sentinel/[],
 * as validateManualPayload() does, so nothing downstream can tell a feed row
 * from an extracted one.
 */
export function toListing(feed: Feed, home: FeedHome, today: string): FeedListing | null {
  const neighborhood = neighborhoodFor(home.postcode);
  if (!neighborhood || SENIOR.test(`${home.type ?? ""} ${home.title ?? ""}`)) return null;
  const dwelling = dwellingFor(home);
  const place = [home.address, [home.postcode, home.city].filter(Boolean).join(" ")].join(", ");
  const data = listingSchema.parse({
    record_type: "home_offer",
    neighborhood,
    neighborhood_raw: place,
    room_sqm: null,
    home_sqm: home.areaM2,
    rooms: home.rooms,
    rent: { dkk: home.rentDKK, period_total_dkk: null, couple_dkk: null, covers: "whole_home" },
    monthly_extras: [],
    deposit: null,
    prepaid_rent_months: null,
    prepaid_rent_dkk: null,
    available_from: home.availableFrom ?? null,
    application_deadline: null,
    tenancy: { term: "unknown", min_stay_months: null, max_stay_months: null, end_date: null },
    seeking_gender: "any",
    age_range: null,
    // Only what the landlord states: Heimstaden's petsAllowed is the one rule a
    // feed carries, and false is no statement either way.
    restrictions: home.petsAllowed ? ["pets_welcome"] : [],
    shared_dinners_per_week: null,
    furnishing: "unknown",
    cpr_registration: "unknown",
    contact_email: null,
    contact_phone: null,
    contact_method: "unknown",
    title: home.title ?? "",
    warnings: [],
  } satisfies ExtractedListing);
  // A usable headline (Kereby's) is kept; none (Heimstaden) gets one composed
  // from the facts, by the same code that repairs a scraped title.
  data.title = titleFor(data, dwelling);

  const id = `${feed.source}-${home.id}`;
  // The detail page prints the text as the listing's description, and the
  // site's search matches it, so it leads with the address.
  const text = [place, home.description?.trim()].filter(Boolean).join("\n\n");
  const derived = derive(data, text, today);
  // As deriveManual(): the landlord's own type and title beat the text regexes,
  // and the postcode table above already decided the scope.
  derived.dwelling = dwelling;
  derived.title = data.title;
  derived.in_scope = 1;
  return { id, url: home.url, text, data, derived };
}

/** JSON equality that ignores key order: Postgres hands jsonb back with its own. */
export function sameJson(stored: unknown, fresh: unknown): boolean {
  const canonical = (value: unknown) =>
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v,
    );
  const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
  return canonical(parsed) === canonical(fresh);
}

/**
 * A reading of no homes is only believed while the feed is small. A landlord
 * site that renames the status its CLI filters on yields an empty list with
 * exit 0, and believing it would mark every home let.
 */
const EMPTY_READING_LIMIT = 5;

export interface SyncStats {
  listed: number;
  added: number;
  updated: number;
  removed: number;
  /** Ids added or changed this run, whose photo may need fetching. */
  touched: Array<{ id: string; imageUrl: string | null }>;
}

/**
 * Makes the stored feed match the landlord's list, in one transaction: new
 * homes are inserted, changed ones rewritten, returning ones revived and the
 * ones that left marked deleted. posted_at is the first time boligher saw the
 * home and never moves, so "Nyeste" does not reshuffle every hour.
 *
 * "Changed" means the home as read OR what boligher builds from it: rederive
 * skips feed rows, so a change to toListing(), the postcode table or derive()
 * reaches stored homes here, on the next hourly sync.
 */
export async function syncFeed(feed: Feed, homes: FeedHome[], now = new Date()): Promise<SyncStats> {
  // One row per id, the last reading of it winning: a duplicate would hit the
  // insert twice and roll back the whole sync, every hour.
  const unique = [...new Map(homes.map((home) => [home.id, home])).values()];
  const stats: SyncStats = { listed: 0, added: 0, updated: 0, removed: 0, touched: [] };

  await sql.begin(async (tx) => {
    const existing = (await tx`
      SELECT p.legacy_id, p.raw, p.deleted_at, to_char(p.posted_at, 'YYYY-MM-DD') AS listed_on,
             l.data, l.derived
      FROM posts p LEFT JOIN listings l ON l.listing_group = p.legacy_id
      WHERE p.source = ${feed.source}`) as Array<{
      legacy_id: string;
      raw: unknown;
      deleted_at: Date | null;
      listed_on: string;
      data: unknown;
      derived: unknown;
    }>;
    const byId = new Map(existing.map((row) => [row.legacy_id, row]));
    const live = existing.filter((row) => row.deleted_at === null).length;
    if (unique.length === 0 && live > EMPTY_READING_LIMIT) {
      throw new Error(`${feed.source}: the reading has no homes while ${live} are live; not believed`);
    }

    const listed: string[] = [];
    for (const home of unique) {
      const old = byId.get(`${feed.source}-${home.id}`);
      // derive() anchors durations on the listing date: the first time seen,
      // not today, or every home would read as changed once a day.
      const listing = toListing(feed, home, old?.listed_on ?? now.toISOString().slice(0, 10));
      if (!listing) continue;
      listed.push(listing.id);
      if (!old) {
        await tx`
          INSERT INTO posts (legacy_id, url, author_name, posted_at, text, content_hash, listing_group, source, raw)
          VALUES (${listing.id}, ${listing.url}, ${feed.name}, ${now}, ${listing.text}, ${`feed:${listing.id}`},
                  ${listing.id}, ${feed.source}, ${home}::jsonb)`;
        await tx`
          INSERT INTO listings (listing_group, model, schema_version, text_hash, source, data, derived)
          VALUES (${listing.id}, 'feed', ${SCHEMA_VERSION}, ${textHash(listing.text)}, ${feed.source},
                  ${listing.data}::jsonb, ${listing.derived}::jsonb)`;
        stats.added++;
        stats.touched.push({ id: listing.id, imageUrl: home.imageUrl });
        continue;
      }
      const same =
        old.deleted_at === null &&
        sameJson(old.raw, home) &&
        sameJson(old.data, listing.data) &&
        sameJson(old.derived, listing.derived);
      if (same) continue;
      await tx`
        UPDATE posts SET url = ${listing.url}, text = ${listing.text}, raw = ${home}::jsonb,
               deleted_at = NULL, last_seen_at = ${now}
        WHERE legacy_id = ${listing.id}`;
      await tx`
        UPDATE listings SET data = ${listing.data}::jsonb, derived = ${listing.derived}::jsonb,
               text_hash = ${textHash(listing.text)}, schema_version = ${SCHEMA_VERSION}, extracted_at = ${now}
        WHERE listing_group = ${listing.id}`;
      stats.updated++;
      stats.touched.push({ id: listing.id, imageUrl: home.imageUrl });
    }
    stats.listed = listed.length;

    // last_seen_at too: dataVersion() (the ETag) reads it, and setting only
    // deleted_at would leave a let home in cached lists until the next write.
    const gone = (await tx`
      UPDATE posts SET deleted_at = ${now}, last_seen_at = ${now}
      WHERE source = ${feed.source} AND deleted_at IS NULL
        AND legacy_id NOT IN (SELECT value FROM jsonb_array_elements_text(${listed}::jsonb))
      RETURNING legacy_id`) as unknown[];
    stats.removed = gone.length;
  });

  return stats;
}
