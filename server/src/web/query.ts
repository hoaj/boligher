import { sql } from "../db/pg";
import { FRESH_DAYS, SOURCES } from "../config";
import { kommuneFor } from "../derive";
import { sha256Hex } from "../runner";
import { NEIGHBORHOODS } from "../schema";
import type { MapRow } from "../lejekort";

export interface Filters {
  neighborhoods: string[];
  /**
   * Whole municipalities, stored as ONE value each ("København") and expanded
   * to their member områder at query time through kommuneFor() — so a søgning
   * saved on the kommune starts matching a new bydel the day the schema gains
   * one, which a stored list of neighborhood= values never could.
   */
  kommuner: string[];
  /** Legacy wire parameter; the panel writes `forms` now. Still honoured so old links keep filtering. */
  types: string[];
  /**
   * What the tenant rents: a room (whatever building it is in), the whole
   * flat, or the whole house. This is the panel's one merged axis — værelse =
   * record_type, lejlighed/hus = record_type × dwelling.
   */
  forms: string[];
  /** Dwelling values; the panel's "Kollektiv/kollegie" tick maps to two of them. */
  dwellings: string[];
  /**
   * The two ends of the price and size ranges. Both halves are optional and
   * independent: the panel's sliders rest at "no floor" and "no cap", so an
   * untouched control writes neither — and the old one-ended links and stored
   * agents that only ever carried rentMax/roomSqmMin keep meaning what they did.
   */
  rentMin: number | null;
  rentMax: number | null;
  roomSqmMin: number | null;
  roomSqmMax: number | null;
  availableFrom: string | null;
  /** Month buckets from PERIODS, plus "open" for an unlimited tenancy. */
  periods: string[];
  furnishing: string[];
  /**
   * Whether the tenant may register their folkeregisteradresse: "allowed",
   * "not_allowed" and "unknown". Like the period group and unlike every other
   * enum filter, the three ticks partition the corpus and includeUnknown is not
   * consulted — see the clause in queryListings().
   */
  cpr: string[];
  /** Where the listing came from, values of SOURCES. */
  sources: string[];
  /**
   * The panel's four ticks, not the six schema values: "woman", "man", "other"
   * and "unknown" — see GENDER_BUCKET, which maps between them for the filter
   * and its facet count alike.
   */
  gender: string[];
  /**
   * Antal værelser i HELE boligen, as six ticks: "1".."4", "5plus" and
   * "unknown". Like Lejeperiode, Møblering, CPR, Boligform and Køn the ticks
   * partition the corpus, so includeUnknown is not consulted — see ROOMS_BUCKET.
   */
  rooms: string[];
  /**
   * Whether a listing with no value for an active numeric filter still shows.
   * Defaults to true: with LLM extraction "unknown" is the most common value,
   * and the previous version of this project silently hid those rows.
   */
  includeUnknown: boolean;
  /**
   * Hide listings missing any of the three facts a serious post states: a
   * price, a housing form and an area. Off by default, and deliberately so —
   * hiding every "the post doesn't say" row is the failure includeUnknown
   * exists to prevent, so this one is an explicit opt-in.
   */
  qualityOnly: boolean;
  includeExpired: boolean;
  search: string | null;
  sort: "newest" | "oldest" | "rent_asc" | "rent_desc" | "sqm_asc" | "sqm_desc";
  limit: number;
  offset: number;
}

export const DEFAULT_FILTERS: Filters = {
  neighborhoods: [],
  kommuner: [],
  types: [],
  forms: [],
  dwellings: [],
  rentMin: null,
  rentMax: null,
  roomSqmMin: null,
  roomSqmMax: null,
  availableFrom: null,
  periods: [],
  furnishing: [],
  cpr: [],
  sources: [],
  gender: [],
  rooms: [],
  includeUnknown: true,
  qualityOnly: false,
  includeExpired: false,
  search: null,
  sort: "newest",
  limit: 200,
  offset: 0,
};

/**
 * Every field readable both ways, because the toolbar now carries the field and
 * the direction as two controls: half a pair ("Største først" with no smallest)
 * is a direction button that does nothing on one of its three settings.
 * Nothing on the agent side moves with this list — serializeFilters() never
 * writes sort and AGENT_QUERY_KEYS does not hold it, so a stored søgning cannot
 * carry one of these values.
 */
export const SORTS = ["newest", "oldest", "rent_asc", "rent_desc", "sqm_asc", "sqm_desc"] as const;

/**
 * How long you can stay, in months — the axis a Facebook housing corpus is
 * actually sorted along, where "tidsbegrænset" says nothing: four out of five
 * time-limited posts here are under six months. Half-open [from, to), so a
 * six-month sublet belongs to "6-12" and not to "3-6".
 *
 * The list is the only place the boundaries exist: the filter, the facet counts
 * and the frontend's five ticks all read these numbers, and moving one is a
 * free `bun run rederive` away from being true everywhere.
 */
export const PERIODS = [
  { key: "lt3", from: 0, to: 3 },
  { key: "3to6", from: 3, to: 6 },
  { key: "6to12", from: 6, to: 12 },
  { key: "12plus", from: 12, to: null },
] as const;

/**
 * A listing matches a bucket when its own [stay_min, stay_max] range OVERLAPS
 * it — not when it sits inside. A post offering "en periode på 6-12 måneder"
 * answers both "6-12 mdr." and "mere end 1 år", which is exactly what the
 * landlord wrote; containment would have picked one of the two for them.
 *
 * A NULL maximum is "no upper bound stated", so it overlaps everything above
 * the minimum. A NULL minimum is "the post never said" — no bounds to compare,
 * and the includeUnknown escape in the caller is what decides those rows.
 *
 * The bounds are code constants, never user input, so they are inlined: the
 * facet counts reuse this expression verbatim, and a filter that disagreed with
 * the number printed next to its own tick is the bug this shape prevents.
 */
const periodMatch = (p: (typeof PERIODS)[number]) =>
  `(l.stay_min_months IS NOT NULL${p.to === null ? "" : ` AND l.stay_min_months < ${p.to}`}` +
  ` AND (l.stay_max_months IS NULL OR l.stay_max_months >= ${p.from}))`;

/**
 * Wire format → Filters. Lives here rather than in server.ts because the
 * worker's digest job parses stored agent queries with the exact same rules —
 * and importing server.ts from a cron container would start Bun.serve and the
 * run would never exit.
 */
export function parseFilters(url: URL): Filters {
  const list = (key: string) => url.searchParams.getAll(key).filter(Boolean);
  const num = (key: string) => {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const sort = url.searchParams.get("sort");

  return {
    ...DEFAULT_FILTERS,
    neighborhoods: list("neighborhood"),
    kommuner: list("kommune"),
    types: list("type"),
    forms: list("form"),
    // The panel's "Kollektiv/kollegie" tick is sugar for two dwelling values;
    // bare dwelling= parameters from older links still work unchanged.
    dwellings:
      url.searchParams.get("shared") === "1"
        ? [...list("dwelling"), "kollektiv", "kollegium"]
        : list("dwelling"),
    furnishing: list("furnishing"),
    cpr: list("cpr"),
    sources: list("source").filter((v) => (SOURCES as readonly string[]).includes(v)),
    gender: list("gender"),
    rooms: list("rooms"),
    periods: list("period"),
    rentMin: num("rentMin"),
    rentMax: num("rentMax"),
    roomSqmMin: num("roomSqmMin"),
    roomSqmMax: num("roomSqmMax"),
    availableFrom: url.searchParams.get("availableFrom") || null,
    search: url.searchParams.get("q") || null,
    includeUnknown: url.searchParams.get("includeUnknown") !== "0",
    qualityOnly: url.searchParams.get("quality") === "1",
    includeExpired: url.searchParams.get("includeExpired") === "1",
    sort: SORTS.includes(sort as never) ? (sort as Filters["sort"]) : "newest",
    limit: Math.min(num("limit") ?? DEFAULT_FILTERS.limit, 500),
    offset: Math.max(num("offset") ?? 0, 0),
  };
}

/**
 * Filters → canonical wire format, the string an agent stores. Inverse of
 * parseFilters for the MATCHING fields only: sort, paging and the two "show
 * hidden" toggles are view preferences, not criteria — an agent that mailed
 * expired listings because its creator once ticked "inkl. udløbne" would be a
 * bug, so they are never serialized. Defaults are omitted, which makes the
 * empty panel serialize to "" and lets the composed name fall back to
 * "Alle opslag".
 */
export function serializeFilters(f: Filters): string {
  const p = new URLSearchParams();
  for (const value of f.forms) p.append("form", value);
  for (const value of f.types) p.append("type", value);
  // The panel's shared tick round-trips: exactly {kollektiv, kollegium}
  // collapses back to shared=1; any other dwelling set stays bare parameters.
  // Deduped first so serialize(parse(s)) is a fixed point even for a legacy
  // link carrying both shared=1 and dwelling=kollektiv.
  const dwellings = [...new Set(f.dwellings)];
  if (dwellings.length === 2 && dwellings.includes("kollektiv") && dwellings.includes("kollegium")) {
    p.set("shared", "1");
  } else {
    for (const value of dwellings) p.append("dwelling", value);
  }
  for (const value of f.kommuner) p.append("kommune", value);
  for (const value of f.neighborhoods) p.append("neighborhood", value);
  for (const value of f.furnishing) p.append("furnishing", value);
  for (const value of f.cpr) p.append("cpr", value);
  for (const value of f.sources) p.append("source", value);
  for (const value of f.gender) p.append("gender", value);
  for (const value of f.rooms) p.append("rooms", value);
  for (const value of f.periods) p.append("period", value);
  if (f.rentMin !== null) p.set("rentMin", String(f.rentMin));
  if (f.rentMax !== null) p.set("rentMax", String(f.rentMax));
  if (f.roomSqmMin !== null) p.set("roomSqmMin", String(f.roomSqmMin));
  if (f.roomSqmMax !== null) p.set("roomSqmMax", String(f.roomSqmMax));
  if (f.availableFrom) p.set("availableFrom", f.availableFrom);
  if (f.search) p.set("q", f.search);
  if (f.qualityOnly) p.set("quality", "1");
  if (!f.includeUnknown) p.set("includeUnknown", "0");
  return p.toString();
}

/**
 * The size a card actually prints. A room offer's size is its room — falling
 * back to the whole home sold a 414 m² kollektiv as a 414 kvm room, so an
 * unstated room size stays unknown. A whole home keeps the fallback: its two
 * figures describe the same unit. Filtering and sorting must read the same
 * expression, or a listing showing "108 kvm bolig" is invisible to "mindst
 * 15 kvm" and unsortable by size — the filter would silently disagree with
 * the number on screen.
 */
const DISPLAYED_SQM =
  "(CASE WHEN l.record_type = 'room_offer' THEN l.room_sqm ELSE COALESCE(l.room_sqm, l.home_sqm) END)";

/**
 * The whole-home boligformer the panel offers. Værelse is deliberately absent:
 * it is a record_type, not a dwelling — a room is a room whatever building it
 * sits in.
 */
const HOME_FORMS = new Set(["lejlighed", "hus", "anneks", "kolonihave"]);

/**
 * How a dwelling spells "the post never named the building" — a NULL from a row
 * predating the column, the sentinel from dwellingFor() otherwise. Shared by the
 * Boligform filter and its facet count, so the two cannot drift apart.
 */
const DWELLING_UNKNOWN = "(l.dwelling IS NULL OR l.dwelling = 'unknown')";

/**
 * How the place axis spells "no område stated". A sentinel VALUE on the
 * existing neighborhood key and not a parameter of its own: a value added to a
 * key is additive, so every stored søgning keeps matching exactly what it
 * matched before and AGENT_QUERY_KEYS needs nothing. It cannot collide with a
 * place — NEIGHBORHOODS is a closed vocabulary of Danish proper nouns — and it
 * is the spelling every other group's unstated tick already carries.
 *
 * Only a landlord's own listing can be one: derive()'s scope gate demands a
 * METRO neighborhood, and deriveManual() is what overrides that gate for a
 * manual row whose område was left blank. Their cards print "Område ukendt",
 * and until this tick nothing in the panel could reach them.
 */
export const AREA_UNKNOWN = "unknown";

/**
 * Six schema values, four ticks. Non-binær and the two combinations share
 * "Andet" because a tick per value would print three permanent zeroes: the
 * corpus holds none of them, and a searcher who is neither kvinde nor mand
 * looks on the same shelf either way. The three combinations deliberately do
 * NOT also count under Kvinde or Mand — a tick that claimed a row another tick
 * claims too is a partition that isn't one.
 *
 * The last bucket carries `any` and the NULL of a row extracted before the
 * generated column existed. `any` means two things: a scraped post that states
 * no rule (seeking_gender in src/schema.ts) and a landlord who deliberately
 * chose "Alle" in opret.html. The tick is labelled with both rather than
 * calling an active choice silence.
 *
 * One expression for the filter AND its facet count, like periodMatch: a
 * number printed beside a tick has to be what ticking it returns.
 */
const GENDER_BUCKET = `(CASE
    WHEN l.gender IN ('woman', 'man') THEN l.gender
    WHEN l.gender IS NULL OR l.gender = 'any' THEN 'unknown'
    ELSE 'other' END)`;

/**
 * Six ticks, one axis. The count is the WHOLE dwelling's, so it is a question
 * about a hel bolig — which is why the panel only shows the group under
 * Lejlighed.
 *
 * The buckets FLOOR rather than compare equal: "3,5 værelses" is a reading the
 * schema allows and belongs beside the 3-værelses, not in a seventh tick.
 * Everything from five up shares one tick; five permanent near-zeroes are panel
 * noise. GREATEST guards a model that ever answers below one, which would
 * otherwise fall into no tick at all and be invisible to every one of them.
 *
 * One expression for the filter AND its facet count, like GENDER_BUCKET above:
 * a number printed beside a tick has to be what ticking it returns.
 */
const ROOMS_BUCKET = `(CASE
    WHEN l.rooms IS NULL THEN 'unknown'
    WHEN l.rooms >= 5 THEN '5plus'
    ELSE GREATEST(floor(l.rooms), 1)::int::text END)`;

/**
 * Expiry is a question about today, not a fact about the row. Evaluating it in
 * the query means a listing lapses on the morning its deadline passes, with no
 * re-extraction and no cron; the alternative froze the answer at extraction
 * time and quietly kept stale rooms on the front page forever.
 *
 * Only scraped Facebook posts expire. A manual listing lives until deactivated
 * and a landlord feed's home until it leaves the landlord's list
 * (src/landlord-feeds.ts) — for both, "ledig fra" is a move-in date, not a
 * deadline. isFresh() exempts them too, so between the two of them nothing but
 * `ul.status` ends a manual listing and nothing but `deleted_at` a feed's.
 */
const notExpired = (alias: string) =>
  `(${alias}.source <> 'facebook' OR ${alias}.expires_on IS NULL OR ${alias}.expires_on >= to_char(current_date, 'YYYY-MM-DD'))`;

/**
 * What the public may see: every scraped or fed listing (the Facebook group or
 * the landlord's own site already published it), a landlord-authored one only
 * while moderation says 'live'. Every statement using it must LEFT JOIN
 * user_listings ul.
 */
const PUBLIC_GATE = "(l.source <> 'manual' OR ul.status = 'live')";

/**
 * Freshness belongs to the cluster, not the canonical post: a repost or a bump
 * arrives as a new row in the same listing_group, so "any copy under a week
 * old" is what restarts the clock. Computed in the query for the same reason
 * expiry is — a stored verdict would freeze while the calendar moved on.
 *
 * Manual listings are exempt, and this is the ONE place that says so, because
 * every gate on the site composes this function. A landlord's listing leaves
 * when the landlord deactivates it — `ul.status` in PUBLIC_GATE is the whole
 * of its lifetime — and at no other time. It used to lapse on this clock with
 * Forny as the bump; that expiry was removed on request 2026-08-26 along with
 * the renewal prompt and the "your listing is hidden" mail it needed.
 * pruneStaleImages() carries the matching source gate, or the exemption would
 * be undone a week later by a photo delete.
 *
 * Landlord feeds are exempt the same way: their list is the freshness, and a
 * home that leaves it gets deleted_at, which hasLiveCopy() reads.
 */
const isFresh = (alias: string) =>
  `(${alias}.source <> 'facebook' OR EXISTS (SELECT 1 FROM posts fp
     WHERE fp.listing_group = ${alias}.listing_group
       AND fp.posted_at >= current_date - ${FRESH_DAYS}))`;

/**
 * A listing whose posts Facebook no longer serves. Deliberately the same shape
 * as isFresh() and for the same reason: the question belongs to the cluster,
 * not to the canonical post.
 *
 * "Any copy still live", never "the newest copy is live". 41% of listings carry
 * more than one post, and an author who deletes one cross-post while leaving
 * the other up still has a home to let — hiding the listing because its newest
 * copy went would take a readable opslag off the site. The LATERAL that picks
 * what the visitor reads prefers a live copy for the same reason, so the link
 * on the card follows the copy that still opens.
 *
 * A landlord's own listing has no Facebook post to delete: nothing ever writes
 * deleted_at on a manual row, so this passes it through untouched.
 */
const hasLiveCopy = (alias: string) =>
  `EXISTS (SELECT 1 FROM posts dp
     WHERE dp.listing_group = ${alias}.listing_group
       AND dp.deleted_at IS NULL)`;

/**
 * NULLS LAST rather than SQLite's `col IS NULL, col DESC` trick, and a
 * listing_group tiebreak so OFFSET paging can't repeat or skip a row when two
 * listings share a timestamp or a price.
 */
const ORDER: Record<Filters["sort"], string> = {
  // Last activity, not first listing: a repost restarts a listing's clock, and
  // the card's "x dage siden" prints the same stamp — sort, filter and card
  // must agree or a reposted room reads "2 dage siden" halfway down the page.
  newest: "COALESCE(c.last_posted_at, p.posted_at) DESC",
  oldest: "COALESCE(c.last_posted_at, p.posted_at) ASC",
  rent_asc: "l.rent_all_in ASC NULLS LAST",
  rent_desc: "l.rent_all_in DESC NULLS LAST",
  // NULLS LAST in both directions: a listing whose size the post never stated
  // is not the smallest one, it is the one with no answer — it belongs at the
  // end of either reading, never at the head of the ascending one.
  sqm_asc: `${DISPLAYED_SQM} ASC NULLS LAST`,
  sqm_desc: `${DISPLAYED_SQM} DESC NULLS LAST`,
};

/**
 * Everything a listing is, from the caller's point of view. Shared by the list
 * and the detail page so the two can never disagree about what a listing has —
 * the WHERE, ORDER and LIMIT are appended by each caller.
 */
const LISTING_SOURCE = `
    SELECT
      l.listing_group AS id, l.data, l.derived, l.source,
      p.url, p.author_name, p.posted_at, p.listed_at, p.text,
      ul.status AS manual_status, COALESCE(ul.contact_chat, false) AS contact_chat,
      c.copies, c.last_posted_at, i.images,
      -- How many rows the filters actually match, so the header can say
      -- "viser 20 af 47" without a second round trip.
      count(*) OVER ()::int AS match_count
    FROM listings l
    -- The canonical post must still own its group, or the listing has gone
    -- stale after a re-cluster and must not surface.
    JOIN posts canon ON canon.legacy_id = l.listing_group AND canon.listing_group = l.listing_group
    -- What the visitor reads is the *newest* copy: an edited repost overwrites
    -- what the older copies said, while the canonical id keeps naming the
    -- cluster so the URL and the extraction key stay stable.
    --
    -- Newest LIVE copy, though: the card's outbound link is the whole point of
    -- the card, so a deleted newest copy steps aside for one that still opens
    -- rather than sending the reader to "this content isn't available". It only
    -- falls back to a deleted copy when every copy is deleted, and hasLiveCopy()
    -- has already excluded that listing from the list.
    JOIN LATERAL (
      SELECT x.url, x.author_name, x.posted_at, x.listed_at, x.text
      FROM posts x WHERE x.listing_group = l.listing_group
      ORDER BY (x.deleted_at IS NOT NULL), x.posted_at DESC, x.legacy_id DESC LIMIT 1
    ) p ON true
    LEFT JOIN user_listings ul ON ul.listing_group = l.listing_group
    LEFT JOIN LATERAL (
      -- The canonical post is one of the copies, so a zero here means its own
      -- listing_group has gone stale rather than that the listing has no post.
      -- last_posted_at is the newest copy: the repost that restarted the clock,
      -- and it counts a since-deleted copy on purpose — a post that has been
      -- taken down was still activity on the day it went up, and the card's
      -- "x dage siden", the newest sort and isFresh() must all read one clock.
      SELECT GREATEST(count(*), 1)::int AS copies, max(x.posted_at) AS last_posted_at,
             -- Only the detail page reads this: the list has already dropped
             -- every listing where it is zero.
             count(*) FILTER (WHERE x.deleted_at IS NULL)::int AS live_copies
      FROM posts x WHERE x.listing_group = l.listing_group
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(
        json_agg(
          json_build_object('hash', im.hash, 'thumb', im.thumb_hash, 'width', im.width, 'height', im.height)
          ORDER BY im.position, im.hash
        ),
        '[]'::json
      ) AS images
      -- A repost carries the same photo as its original, each with its own
      -- row: once per hash, or the card shows it twice.
      FROM (
        SELECT DISTINCT ON (im.hash) im.*
        FROM images im
        JOIN posts ip ON ip.legacy_id = im.legacy_id
        WHERE ip.listing_group = l.listing_group
        ORDER BY im.hash, im.position
      ) im
    ) i ON true`;

export interface ListingRow {
  match_count: number;
  id: string;
  data: unknown;
  derived: unknown;
  source: string;
  /** user_listings.status — null for every scraped listing. */
  manual_status: string | null;
  /** The landlord ticked "skriv til mig gennem boligher". False for every scraped listing. */
  contact_chat: boolean;
  url: string;
  author_name: string | null;
  posted_at: Date | string;
  listed_at: Date | string | null;
  last_posted_at: Date | string | null;
  text: string | null;
  copies: number | null;
  /** Copies Facebook still serves. Zero means every copy has been deleted. */
  live_copies: number | null;
  images: unknown;
}

/** jsonb comes back parsed, but a driver upgrade returning text must not break the API. */
const asObject = (value: unknown): Record<string, unknown> => {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
};

const asArray = (value: unknown): unknown[] => {
  if (typeof value === "string") return JSON.parse(value) as unknown[];
  return Array.isArray(value) ? value : [];
};

export const iso = (value: Date | string | null | undefined): string | null => {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

export interface QueryOptions {
  /**
   * Agent id whose already-mailed listings drop out of the result set. The
   * digest diff happens in SQL rather than after the fetch, so a bump-heavy
   * cycle cannot crowd genuinely new listings out of the LIMIT window.
   *
   * This is the DIGEST's question — "what have I not told them about" — and it
   * has exactly one caller.
   */
  excludeNotifiedFor?: string;
}

/**
 * Every WHERE term a filtered view of the corpus matches on. The list and the
 * price series share it so the chart can never plot a different set of listings
 * than the page it sits under: a filter added here reaches both. The caller owns
 * the params array, so each statement numbers its own binds.
 *
 * `currentOnly` is the only thing the two views differ by. The list answers
 * "what can I rent today", so it keeps both of the as-of-today gates. A price
 * history answers "what did this cost on the day it was posted", and both gates
 * would delete the past: isFresh() caps the chart at FRESH_DAYS, and a deadline
 * that has since passed does not unmake the rent a landlord asked three weeks
 * ago. With the gates off, f.includeExpired has nothing left to say.
 */
export function listingWhere(
  f: Filters,
  bind: (value: unknown) => string,
  options: QueryOptions & { currentOnly?: boolean } = {},
): string[] {
  const where: string[] = ["l.in_scope", PUBLIC_GATE];
  if (options.currentOnly !== false) {
    // isFresh gets no toggle of its own: photos of a stale SCRAPED cluster are
    // pruned from the bucket after FRESH_DAYS, so there is nothing left to
    // show. The argument does not carry to manual rows — their photos are
    // never pruned — but they do not need it: they are exempt from the gate
    // itself rather than kept behind a toggle.
    where.push(isFresh("l"));
    // Third as-of-today gate, and it belongs here rather than beside in_scope
    // for the same reason as the other two: a deleted opslag cannot be rented
    // today, but the rent it asked is still what this home cost on the day it
    // was posted. The price history is the archive of every post ever bought,
    // and it keeps counting them.
    where.push(hasLiveCopy("l"));
    if (!f.includeExpired) where.push(notExpired("l"));
  }
  if (options.excludeNotifiedFor) {
    where.push(
      `NOT EXISTS (SELECT 1 FROM agent_notified an
         WHERE an.agent_id = ${bind(options.excludeNotifiedFor)} AND an.listing_group = l.listing_group)`,
    );
  }
  /**
   * A plain IN over an enum column. It used to take an `unknownToken` that let
   * `includeUnknown` widen the match to the rows the model could not read —
   * the enum half of the flag. Every group that survives here prints no count,
   * and every group that does print one now spells its unknowns out as a
   * labelled tick of its own instead (Boligform, Møblering, CPR and Køn below),
   * because a fold makes the number beside a tick disagree with the number of
   * rows ticking it returns. Køn was the escape's last caller.
   */
  const oneOf = (column: string, values: string[]) => {
    if (!values.length) return;
    where.push(`(${column} IN (${values.map((v) => bind(v)).join(",")}))`);
  };
  // record_type has no unknown token: it IS the scope gate. The place axis has
  // one now, so it spells its ticks out the way Møblering below does rather
  // than going through oneOf — AREA_UNKNOWN is a NULL column, not a value to
  // match — and it is read on the neighborhood key ALONE, because that is the
  // key the tick writes. A kommune expands to its member områder HERE, at query
  // time, so the stored filter is one word and follows the schema. An
  // unrecognised kommune expands to itself and matches nothing — the same
  // answer an unrecognised neighborhood= has always given, and ?kommune=unknown
  // is one of those rather than a second spelling of the unstated tick.
  const kommuneAreas = f.kommuner.flatMap((kommune) => {
    const members = NEIGHBORHOODS.filter((name) => kommuneFor(name) === kommune);
    return members.length ? members : [kommune];
  });
  const named = [
    ...new Set([...f.neighborhoods.filter((value) => value !== AREA_UNKNOWN), ...kommuneAreas]),
  ];
  const areaParts = named.map((value) => `l.neighborhood = ${bind(value)}`);
  if (f.neighborhoods.includes(AREA_UNKNOWN)) areaParts.push("l.neighborhood IS NULL");
  if (areaParts.length) where.push(`(${areaParts.join(" OR ")})`);
  oneOf("l.record_type", f.types);
  // No unknown escape: the sidebar prints a count beside "Kun kollektiv/
  // kollegie", and the escape made that 32 return 62 — every home whose
  // building the text never named came along for the ride.
  oneOf("l.dwelling", f.dwellings);

  /**
   * Møblering partitions the corpus the way Lejeperiode does, and for the same
   * reason: "Ikke oplyst" is a tick of its own with its own count instead of an
   * invisible escape folded into every other one. 143 opslag state no furnishing
   * against 123 møbleret, so the fold made "Møbleret 123" return 266 rows — the
   * count next to a tick has to be what ticking it returns. includeUnknown is
   * therefore not consulted here; the unknowns are not hidden, they are labelled.
   */
  if (f.furnishing.length) {
    const parts = f.furnishing.map((value) =>
      value === "unknown"
        ? `(l.furnishing IS NULL OR l.furnishing = 'unknown')`
        : `l.furnishing = ${bind(value)}`,
    );
    where.push(`(${parts.join(" OR ")})`);
  }
  oneOf("l.source", f.sources);

  /**
   * CPR-registrering partitions the same way, and needs it more than any other
   * group: "the post doesn't say" is the answer for most posts here, and it is
   * also every row extracted before the field existed (NULL — no re-extraction
   * was paid for, see SCHEMA_VERSION). Folded into an includeUnknown escape,
   * "Mulig" would return the whole corpus; as its own counted tick it returns
   * the opslag that actually promise it.
   */
  if (f.cpr.length) {
    const parts = f.cpr.map((value) =>
      value === "unknown"
        ? `(l.cpr_registration IS NULL OR l.cpr_registration = 'unknown')`
        : `l.cpr_registration = ${bind(value)}`,
    );
    where.push(`(${parts.join(" OR ")})`);
  }

  /**
   * The merged axis: værelse is a record_type alone (a room is a room whatever
   * it sits in), the whole-home kinds are a record_type × dwelling combo —
   * which is why this cannot be two independent oneOf groups: ticking Værelse +
   * Lejlighed would AND the axes and demand rooms in flats only.
   *
   * Like Møblering and Lejeperiode, the group partitions the corpus and does
   * NOT consult includeUnknown. The escape it used to carry folded the same
   * unnamed-building homes into every whole-home tick at once, so a tick
   * counting 2 returned 5 — and "Kolonihavehus", whose count of 0 keeps its row
   * hidden, still returned 3 homes that were not kolonihavehuse to anyone
   * holding the link. The unknowns are not hidden now, they are labelled.
   */
  if (f.forms.length) {
    const parts: string[] = [];
    for (const form of f.forms) {
      if (form === "vaerelse") parts.push(`l.record_type = 'room_offer'`);
      else if (form === "unknown") parts.push(`(l.record_type = 'home_offer' AND ${DWELLING_UNKNOWN})`);
      // Allowlisted, so an unrecognised ?form= keeps being ignored rather than
      // becoming a dwelling that matches nothing and empties the page.
      else if (HOME_FORMS.has(form)) parts.push(`(l.record_type = 'home_offer' AND l.dwelling = ${bind(form)})`);
    }
    if (parts.length) where.push(`(${parts.join(" OR ")})`);
  }
  /**
   * Køn partitions the corpus the same way, and needed it most: 344 of the 372
   * visible opslag carry `any`, so the escape this clause replaced made
   * "Kvinde 22" return the whole page. GENDER_BUCKET is shared with the facet
   * count, so the four ticks and their four numbers cannot drift.
   */
  if (f.gender.length) {
    where.push(`${GENDER_BUCKET} IN (${f.gender.map((v) => bind(v)).join(",")})`);
  }

  /**
   * Antal værelser, the same shape as Køn: the bucket expression is shared with
   * the facet count, and the six ticks partition the corpus so includeUnknown
   * has nothing to say here either.
   *
   * Gated on record_type: asking for a 3-værelses is asking for a HEL bolig,
   * so a room offer never answers it. A room offer can carry a rooms figure —
   * the flat it sits in is "4-værelses" — and that used to be enough to put
   * værelser in the results of a filter nobody ticks looking for one. The
   * dwelling stays free: hus and rækkehus have rooms too, and only the panel
   * narrows to Lejlighed (which is also what the facet count is scoped to, so
   * in the one state the group is visible the tick returns its own number).
   */
  if (f.rooms.length) {
    where.push(`l.record_type = 'home_offer'`);
    where.push(`${ROOMS_BUCKET} IN (${f.rooms.map((v) => bind(v)).join(",")})`);
  }

  /**
   * Lejeperiode: month buckets ORed together, plus two ticks that are not
   * lengths. "Ubegrænset" reads lease_term, because an unstated upper bound
   * ("mindst 6 måneder") is not the same offer as "ubegrænset lejeperiode".
   * "Ikke oplyst" is the half of the corpus that states nothing at all.
   *
   * This is the one group where includeUnknown is NOT consulted, and
   * deliberately: the six ticks partition the corpus, so the unknowns have
   * their own visible tick with its own count instead of being folded silently
   * into every other one. That is what includeUnknown exists to prevent —
   * hiding "the post doesn't say" without telling anyone — and a labelled
   * checkbox tells them. It also makes the ticks mean what they say: a folded-in
   * escape put 155 unstated opslag inside a "6-12 mdr." that counted 56.
   */
  if (f.periods.length) {
    const parts = f.periods.flatMap((key) => {
      if (key === "open") return [`l.lease_term = 'open_ended'`];
      // An open-ended tenancy carries a floor of zero rather than a NULL, so
      // these two ticks never claim the same row.
      if (key === "unknown") return ["l.stay_min_months IS NULL"];
      const bucket = PERIODS.find((p) => p.key === key);
      return bucket ? [periodMatch(bucket)] : [];
    });
    if (parts.length) where.push(`(${parts.join(" OR ")})`);
  }

  /**
   * The opt-in quality gate: only listings stating a price, a housing form and
   * an area. Boligform is known for every room offer (a room is a room
   * whatever it sits in); a whole home needs a read dwelling. Indifferent to
   * includeUnknown on purpose — the point is to drop the unknowns for exactly
   * these fields, and only when asked. Neighborhood is currently guaranteed by
   * the scope gate, but the condition states the full contract anyway.
   */
  if (f.qualityOnly) {
    where.push(
      "(l.rent_all_in IS NOT NULL AND l.neighborhood IS NOT NULL" +
        " AND (l.record_type = 'room_offer' OR (l.dwelling IS NOT NULL AND l.dwelling <> 'unknown')))",
    );
  }

  // Each numeric/date filter carries its own null escape hatch, so "max 8000 kr"
  // never silently deletes every listing whose rent the model couldn't read.
  const nullable = (column: string, op: string, value: string | number) => {
    const placeholder = bind(value);
    where.push(
      f.includeUnknown
        ? `(${column} IS NULL OR ${column} ${op} ${placeholder})`
        : `(${column} IS NOT NULL AND ${column} ${op} ${placeholder})`,
    );
  };

  // Each end is its own clause, so a listing with no price still escapes both
  // through includeUnknown rather than being deleted by the half it can't answer.
  if (f.rentMin !== null) nullable("l.rent_all_in", ">=", f.rentMin);
  if (f.rentMax !== null) nullable("l.rent_all_in", "<=", f.rentMax);
  if (f.roomSqmMin !== null) nullable(DISPLAYED_SQM, ">=", f.roomSqmMin);
  if (f.roomSqmMax !== null) nullable(DISPLAYED_SQM, "<=", f.roomSqmMax);
  // available_from is stored as an ISO text column, so `<=` sorts as dates do.
  // An asap listing offers the next 1st a mover can realistically hit — the
  // following month's when the 1st is under a week out. A question about
  // today, like expiry, so it is computed here rather than stored: an asap
  // room bumped for three weeks still means "the coming 1st", not a 1st that
  // has since passed. nextFirst() in derive.ts is the same rule anchored on
  // the posting date.
  const effectiveFrom =
    "(CASE WHEN l.move_in_asap" +
    " THEN to_char(date_trunc('month', current_date + 6) + interval '1 month', 'YYYY-MM-DD')" +
    " ELSE l.available_from END)";
  if (f.availableFrom) nullable(effectiveFrom, "<=", f.availableFrom);

  if (f.search) {
    // ILIKE, not LIKE: SQLite's LIKE was case-insensitive, Postgres' is not.
    const like = bind(`%${f.search}%`);
    // neighborhood_raw is printed on every card ("Godthåbsvej, Frederiksberg"),
    // so a user searching the street they can see must match it.
    where.push(
      `(p.text ILIKE ${like} OR l.data->>'title' ILIKE ${like} OR l.neighborhood ILIKE ${like}` +
        ` OR l.data->>'neighborhood_raw' ILIKE ${like})`,
    );
  }

  return where;
}

/**
 * A lejemål an admin hid after a visitor reported it — most often "opslaget
 * findes ikke længere". Deliberately NOT in listingWhere(): that one is shared
 * verbatim with priceSeries, so a term added there would delete the listing
 * from the chart as well, and what a landlord asked three weeks ago is still
 * what the market cost that day. The list answers "what can I rent today" and
 * the series answers "what did this cost when it was posted" — the same split
 * isFresh() already lives on, which is why the two read differently on purpose.
 *
 * facets() reads it too, and has to: a count printed beside a tick is what
 * ticking it returns. Without it every sidebar number counted the hidden row —
 * measured on a three-listing corpus, hiding one left "Nørrebro 1" over a grid
 * saying "Ingen opslag matcher filtrene", "Værelse 2" over a list of one, and
 * a totals line claiming three visible opslag under two. Same lie the Boligform
 * escape used to tell, from the other direction.
 * priceSeries stays the one statement that does NOT read it.
 */
const NOT_HIDDEN =
  `NOT EXISTS (SELECT 1 FROM listing_reports lr
     WHERE lr.listing_group = l.listing_group AND lr.status = 'hidden')`;

/**
 * The full visibility gate, composed once: what the list shows is what every
 * count counts. The seven facet statements and groupListingCounts interpolate
 * this, so a new gate term reaches all of them in one edit — threading
 * NOT_HIDDEN into each statement by hand is how a facet count nearly lied
 * once (see the totals statement). The totals statement keeps its bespoke
 * split, and priceSeries deliberately reads none of this.
 */
const VISIBLE_LISTING =
  `l.in_scope AND ${PUBLIC_GATE} AND ${notExpired("l")} AND ${isFresh("l")}` +
  ` AND ${hasLiveCopy("l")} AND ${NOT_HIDDEN}`;

export async function queryListings(
  f: Filters,
  options: QueryOptions = {},
): Promise<{ listings: unknown[]; matchCount: number }> {
  const params: unknown[] = [];
  // push returns the new length, which is exactly the 1-based $n this value gets.
  const bind = (value: unknown) => `$${params.push(value)}`;

  // Binds the filter values first, so limit and offset keep the last two $n.
  const where = listingWhere(f, bind, options);

  const order = ORDER[f.sort] ?? ORDER.newest;
  const limit = bind(Math.max(1, Math.trunc(f.limit)));
  const offset = bind(Math.max(0, Math.trunc(f.offset)));

  // Copies and images are LATERALs rather than follow-up queries: a card needs
  // its thumbnails, and one round trip per listing is the whole latency budget.
  const rows = await sql.unsafe<ListingRow[]>(
    `${LISTING_SOURCE}
    WHERE ${where.join(" AND ")} AND ${NOT_HIDDEN}
    ORDER BY ${order}, l.listing_group DESC
    LIMIT ${limit} OFFSET ${offset}`,
    params,
  );

  return { matchCount: rows[0]?.match_count ?? 0, listings: rows.map(shape) };
}

/**
 * The listings the price series observes. Deliberately not LISTING_SOURCE: an
 * aggregate needs no images, no copy count and no window function. The newest
 * copy is still joined as `p`, because that is the alias the search filter reads
 * and listingWhere() is shared verbatim.
 */
const SERIES_SOURCE = `
    FROM listings l
    JOIN posts canon ON canon.legacy_id = l.listing_group AND canon.listing_group = l.listing_group
    JOIN LATERAL (
      SELECT x.text FROM posts x WHERE x.listing_group = l.listing_group
      ORDER BY x.posted_at DESC, x.legacy_id DESC LIMIT 1
    ) p ON true
    LEFT JOIN user_listings ul ON ul.listing_group = l.listing_group`;

/**
 * One observation per cluster, dated by the canonical post — the FIRST time the
 * listing was posted. A bump is the same rent asked again, not a new price, so
 * dating by the newest copy would drag every reposted room forward and flatten
 * the curve toward today.
 *
 * COALESCE(listed_at, posted_at), the same expression extract-listings.ts and
 * rederive.ts answer "when was this listed" with: on a reshare posted_at is the
 * bump and listed_at the date the rent was actually asked. And the wall clock is
 * Danish, not the session's UTC — a room posted 01:30 CEST is stored the day
 * before in UTC, and would be plotted a day earlier than its own card says.
 */
const OBSERVED_ON =
  "(COALESCE(canon.listed_at, canon.posted_at) AT TIME ZONE 'Europe/Copenhagen')::date";

/**
 * A date the series may hand to Postgres. The shape is not enough: `2026-02-31`
 * and `2026-13-01` both match it and both reach the `::date` cast, which answers
 * 500 — the opposite of the fallback clean() exists for. The round trip rejects
 * a day that does not exist, and the leading `[1-9]` rejects year 0000, which
 * parses in JS and has no equivalent in Postgres.
 */
const YMD = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const isDate = (value: string) => {
  if (!YMD.test(value)) return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
};
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * The default period, in whole days ending today — the same 7 the admin pages
 * open on, and the same inclusive arithmetic as parsePeriod() in server.ts. The
 * archive's own first opslag was the earlier default, but it opened the chart on
 * a five-week tail of single-listing points: what the reader wants first is the
 * week they are actually house-hunting in.
 */
export const DEFAULT_PERIOD_DAYS = 7;

/**
 * The requested period, made safe. Pure, and exported for its test: both bugs
 * this logic has had were here rather than in the SQL — an impossible date
 * reaching the `::date` cast as a 500, and a bucket width measured over the
 * asked-for period instead of the data inside it.
 *
 * A date that cannot exist falls back to the default; a reversed pair swaps; and
 * the width is the overlap with `span`, so a custom range of 2026-01-01 until
 * today does not bucket a 20-day archive into three weekly points. YMD strings
 * sort chronologically, so the overlap is a plain min/max.
 */
export function resolvePeriod(
  range: { from: string | null; to: string | null },
  span: { first: string | null; last: string | null },
  today: string,
): { from: string; to: string; bucket: "day" | "week" | "month" } {
  const clean = (value: string | null, fallback: string) => (value && isDate(value) ? value : fallback);
  const weekAgo = new Date(Date.parse(today) - (DEFAULT_PERIOD_DAYS - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  let from = clean(range.from, weekAgo);
  let to = clean(range.to, today);
  if (from > to) [from, to] = [to, from];

  const lo = span.first && span.first > from ? span.first : from;
  const hi = span.last && span.last < to ? span.last : to;
  const width = Math.max(0, days(lo, hi));
  // Twenty days of corpus must plot daily; a year of it would be 365 points.
  return { from, to, bucket: width <= 70 ? "day" : width <= 400 ? "week" : "month" };
}

export interface PricePoint {
  date: string;
  median: number;
  n: number;
}

/**
 * One grouping-set row: a bucket at the payload's own width (`point`), at a
 * coarser step of the ladder (`week`, `month`), or the whole period, where all
 * three are null.
 */
type SeriesRow = { point: string | null; week: string | null; month: string | null; median: number | null; n: number; rents: unknown };

/**
 * Median rent over time for the same filters the list uses.
 *
 * Two round trips rather than one, because the second depends on the first: the
 * bucket width is chosen from the resolved span, and date_trunc's unit cannot be
 * a bind parameter — it comes from the three-value allowlist below and never
 * from user input.
 */
export async function priceSeries(
  f: Filters,
  range: { from: string | null; to: string | null },
): Promise<{
  from: string;
  to: string;
  bucket: "day" | "week" | "month";
  span: { first: string | null; last: string | null };
  points: PricePoint[];
  /**
   * The same rows at the coarser steps of the ladder the browser walks down
   * when its plot cannot hold `points` apart (coarsen() in index.html): `week`
   * counted in sevens from `from` when the payload is daily, `month` by the
   * calendar unless it already is monthly. Measured on the rows here because a
   * median cannot be folded — the median of seven daily medians is a number
   * nobody measured.
   */
  coarser: { week?: PricePoint[]; month?: PricePoint[] };
  total: number;
  /**
   * The median over every row in from..to, measured in the same query as the
   * buckets, for the same reason as `coarser`. Null where the period holds no
   * price at all.
   */
  period: { median: number | null; n: number };
  /**
   * Every rent in from..to, ascending — the same rows `period` is measured on.
   * Raw values rather than a finished histogram: the bin width comes from the
   * range, which is not known until the rows are in, and the browser re-bins
   * for free on every resize. The percentiles it computes are the same linear
   * interpolation percentile_cont does, so a figure drawn there and one from
   * the database are the same number.
   * ponytail: the array is the period's row count — a few hundred ints at 90
   * dage, ~12 kB. If a period ever carries thousands, bin it in SQL with
   * width_bucket the way facets() already does and send counts instead.
   */
  rents: number[];
}> {
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere(f, bind, { currentOnly: false });
  const source = `${SERIES_SOURCE}
    WHERE ${where.join(" AND ")}`;

  // The span ignores the requested range on purpose: it is what lets the caller
  // default the period to "first opslag until today" and bound its date inputs.
  // Today comes from the same statement, so the fallback cannot land on a
  // different date than the buckets do.
  const [spanRow] = await sql.unsafe<Array<{ first: string | null; last: string | null; today: string }>>(
    `SELECT to_char(min(${OBSERVED_ON}), 'YYYY-MM-DD') AS first,
            to_char(max(${OBSERVED_ON}), 'YYYY-MM-DD') AS last,
            to_char(current_timestamp AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS today
     ${source}`,
    [...params],
  );

  const span = { first: spanRow?.first ?? null, last: spanRow?.last ?? null };
  const today = spanRow?.today ?? "";
  const { from, to, bucket } = resolvePeriod(range, span, today);

  // Every width is a grouping set of one statement over the same rows, and the
  // whole period is the empty one: no round trip each, and no figure folded
  // from another — see `coarser` and `period`. The week step counts from
  // `from`, the slots coarsen() draws, not ISO weeks.
  const fromAt = bind(from);
  const sets = ["(point)", ...(bucket === "day" ? ["(week)"] : []), ...(bucket !== "month" ? ["(month)"] : []), "()"];
  const rows = await sql.unsafe<SeriesRow[]>(
    `WITH priced AS (
       SELECT ${OBSERVED_ON} AS day, l.rent_all_in AS rent
       ${source}
         AND l.rent_all_in IS NOT NULL
         AND ${OBSERVED_ON} >= ${fromAt}::date AND ${OBSERVED_ON} <= ${bind(to)}::date
     ), slots AS (
       SELECT rent,
              to_char(date_trunc('${bucket}', day), 'YYYY-MM-DD') AS point,
              to_char(${fromAt}::date + 7 * ((day - ${fromAt}::date) / 7), 'YYYY-MM-DD') AS week,
              to_char(date_trunc('month', day), 'YYYY-MM-DD') AS month
       FROM priced
     )
     SELECT CASE WHEN grouping(point) = 0 THEN point END AS point,
            CASE WHEN grouping(week) = 0 THEN week END AS week,
            CASE WHEN grouping(month) = 0 THEN month END AS month,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY rent))::int AS median,
            count(*)::int AS n,
            coalesce(json_agg(rent::int ORDER BY rent), '[]'::json) AS rents
     FROM slots
     GROUP BY GROUPING SETS (${sets.join(", ")})
     ORDER BY 1, 2, 3`,
    params,
  );
  // The empty grouping set answers even when nothing matched, so the total row
  // is always there — with a zero count and a null median.
  // Mapped down rather than filtered: `rents` rides on every grouping-set row,
  // and only the whole-period one is wanted — at the daily bucket the payload
  // would otherwise carry the same numbers ninety times over.
  const at = (key: "point" | "week" | "month"): PricePoint[] =>
    rows
      .filter((row) => row[key] !== null)
      .map((row) => ({ date: row[key] as string, median: row.median as number, n: row.n }));
  const points = at("point");
  const coarser = {
    ...(bucket === "day" ? { week: at("week") } : {}),
    ...(bucket !== "month" ? { month: at("month") } : {}),
  };
  const whole = rows.find((row) => row.point === null && row.week === null && row.month === null);

  // A bucket nobody posted a price in is simply absent — the caller draws the
  // gap. Emitting a zero-rent point would be a lie about the market.
  return {
    from,
    to,
    bucket,
    span,
    points,
    coarser,
    total: points.reduce((sum, p) => sum + p.n, 0),
    period: { median: whole?.median ?? null, n: whole?.n ?? 0 },
    rents: asArray(whole?.rents) as number[],
  };
}

/**
 * One cell of Prisudvikling's archive: the median all-in rent of the `n` priced lejemål of a
 * boligtype first posted in `month` — in total, in one område, or from one
 * source. `key` is the område or the source value; null on the total.
 */
export interface MedianRow {
  form: "vaerelse" | "lejlighed";
  month: string;
  axis: "all" | "area" | "source";
  key: string | null;
  median: number;
  n: number;
}

/**
 * The two boligtyper the archive follows, spelled as the `forms` clause of
 * listingWhere() spells them: a room is a room_offer whatever it sits in, a
 * flat is a whole home whose dwelling is lejlighed.
 */
const MEDIAN_FORM = `CASE WHEN l.record_type = 'room_offer' THEN 'vaerelse'
  WHEN l.record_type = 'home_offer' AND l.dwelling = 'lejlighed' THEN 'lejlighed' END`;

/**
 * Median rent per month for rooms and flats, in total, per område and per
 * source, over the whole archive — Prisudvikling's archive, in one statement.
 *
 * The rows are priceSeries()' rows: SERIES_SOURCE, listingWhere() with none of
 * the as-of-today gates, dated by OBSERVED_ON. So a month here counts the same
 * lejemål the price view's curve does; only the measure differs — the median,
 * because rents are skewed right and a handful of 25.000 kr. homes moves an
 * average a long way. percentile_cont is the same linear interpolation the
 * page's other figures and the price view's fordeling use.
 *
 * Three grouping sets in one scan rather than three queries: the corpus is a
 * few thousand rows and the result a few hundred cells.
 */
export async function rentMedians(): Promise<{ today: string; rows: MedianRow[] }> {
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere({ ...DEFAULT_FILTERS, forms: ["vaerelse", "lejlighed"] }, bind, { currentOnly: false });
  const [rows, [clock]] = await Promise.all([
    sql.unsafe<MedianRow[]>(
      `SELECT ${MEDIAN_FORM} AS form,
              to_char(date_trunc('month', ${OBSERVED_ON}), 'YYYY-MM-DD') AS month,
              CASE WHEN grouping(l.neighborhood) = 0 THEN 'area'
                   WHEN grouping(l.source) = 0 THEN 'source' ELSE 'all' END AS axis,
              CASE WHEN grouping(l.neighborhood) = 0 THEN l.neighborhood
                   WHEN grouping(l.source) = 0 THEN l.source END AS key,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY l.rent_all_in::float8))::int AS median,
              count(*)::int AS n
       ${SERIES_SOURCE}
       WHERE ${where.join(" AND ")} AND l.rent_all_in IS NOT NULL
       GROUP BY GROUPING SETS ((1, 2), (1, 2, l.neighborhood), (1, 2, l.source))
       ORDER BY 2`,
      params,
    ),
    // Today as the series count it, so the current month is named as unfinished.
    sql.unsafe<Array<{ today: string }>>(
      `SELECT to_char(current_timestamp AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS today`,
    ),
  ]);
  // A lejemål with no område is in the total and nowhere else.
  return { today: clock!.today, rows: rows.filter((row) => row.axis === "all" || row.key !== null) };
}

/**
 * The rent map's rows (/lejekort): every priced lejemål with m², dated by
 * OBSERVED_ON into its quarter — the price view's rows and the same gates, so
 * the two pages count the same lejemål. The areas are worked out in
 * src/lejekort.ts, which also needs the address the kvarter is read from.
 */
export async function rentMapRows(): Promise<MapRow[]> {
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere(DEFAULT_FILTERS, bind, { currentOnly: false });
  return sql.unsafe<MapRow[]>(
    `SELECT to_char(${OBSERVED_ON}, 'YYYY"K"Q') AS quarter,
            l.record_type, l.dwelling, l.neighborhood,
            l.derived->>'kommune' AS kommune,
            (l.derived->>'rent_per_sqm')::float8 AS rent_per_sqm,
            l.data->>'neighborhood_raw' AS neighborhood_raw
     FROM listings l
     JOIN posts canon ON canon.legacy_id = l.listing_group AND canon.listing_group = l.listing_group
     LEFT JOIN user_listings ul ON ul.listing_group = l.listing_group
     WHERE ${where.join(" AND ")} AND l.derived->>'rent_per_sqm' IS NOT NULL`,
    params,
  );
}

/** Every address the worker has placed; see src/geocode.ts. */
export async function geocodedPoints(): Promise<Map<string, [number, number]>> {
  const rows = await sql<Array<{ query: string; lat: number; lon: number }>>`
    SELECT query, lat, lon FROM geocodes WHERE lat IS NOT NULL`;
  return new Map(rows.map((r) => [r.query, [r.lat, r.lon]]));
}

/** A copy the reader can be sent to: a scraped post or a fed home with a real address. */
const hasLink = (r: ListingRow) => r.source !== "manual" && /^https?:\/\//i.test(r.url);

/**
 * One row as the API serves it. The detail page needs the same shape.
 *
 * The Facebook URL itself is deliberately NOT in it. Opening the post is the
 * one thing on boligher behind a login, and /api/listing/:id is a public,
 * cached body that must not vary by session — so the address never leaves the
 * server in JSON at all. `link` says whether there is one; listingLink() hands
 * it to the redirect route, which asks for the session first.
 */
export function shape(r: ListingRow) {
  return {
    id: r.id,
    link: hasLink(r),
    // 'facebook', 'manual' or a landlord feed ('heimstaden', 'kereby', …) — the
    // card badge and the detail page's contact section branch on it.
    source: r.source,
    // Whether "Skriv til udlejer" may be offered. It is the landlord's own
    // tick, not an inference from source: a manual listing whose owner did not
    // want beskeder must not get the button, and startConversation() refuses
    // it server-side either way.
    contactChat: r.contact_chat === true,
    author: r.author_name,
    postedAt: iso(r.posted_at),
    listedAt: iso(r.listed_at),
    // When the listing was last put in front of the group — the stamp the card
    // ages from, so a reposted room reads "2 dage siden", not its first outing.
    lastPostedAt: iso(r.last_posted_at) ?? iso(r.posted_at),
    copies: r.copies ?? 1,
    // Every copy gone from Facebook. The list never carries a listing with
    // this set — hasLiveCopy() drops it — so it exists for the detail page,
    // which deliberately still opens on a bookmarked or mailed link and has to
    // say what the reader would otherwise only discover by clicking through.
    deleted: (r.live_copies ?? 1) === 0,
    // The card shows at most two lines; the detail page reads `text` in full.
    excerpt: String(r.text ?? "").replace(/\s+/g, " ").slice(0, 300),
    ...asObject(r.data),
    derived: asObject(r.derived),
    images: asArray(r.images),
  };
}

// Resolved through the posts table so *any* copy's id opens the cluster: when
// two duplicates merge, the absorbed post's URL keeps working instead of dying
// with the deleted listing row. listingById/ownerListingById add the gating.
//
// `publicOnly` is NOT_HIDDEN and nothing else. Every other gate is deliberately
// off here — an expired or out-of-scope listing must still open on a bookmarked
// link — but a skjul is a decision about the listing itself, and the direct URL
// is exactly what somebody sharing a fupopslag sends. The owner's preview is
// the one caller that keeps seeing it.
async function listingRow(id: string, publicOnly = false): Promise<ListingRow | null> {
  const rows = await sql.unsafe<ListingRow[]>(
    `${LISTING_SOURCE}
    WHERE l.listing_group = (SELECT listing_group FROM posts WHERE legacy_id = $1)
    ${publicOnly ? `AND ${NOT_HIDDEN}` : ""}
    LIMIT 1`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * One listing by id, for the detail page. Deliberately not scope-filtered: a
 * shared or bookmarked link must still open, even for a listing that has since
 * expired or fallen out of scope — the page says so rather than 404ing.
 *
 * Manual listings carry the same public gate as the list: a non-live one
 * answers a tombstone rather than the listing, so the detail page can say
 * "sandsynligvis udlejet" instead of the generic missing-post line. No viewer
 * parameter — this endpoint is cached publicly and must never vary by session;
 * the owner's preview channel is /api/mine/:id.
 *
 * A hidden listing answers 404 rather than the tombstone: "sandsynligvis
 * udlejet" is a claim about the home, and a skjul says nothing about whether
 * it was ever let.
 */
export async function listingById(id: string) {
  const row = await listingRow(id, true);
  if (!row) return null;
  if (row.source === "manual" && row.manual_status !== "live") return { inactive: true } as const;
  // Full post text, not the card excerpt.
  return { ...shape(row), text: String(row.text ?? "") };
}

/**
 * The Facebook address behind a listing — the newest copy that still opens,
 * the same choice LISTING_SOURCE makes for the page. The only reader is the
 * redirect in server.ts, which is where the address stops being data; no
 * cached or JSON-shaped route may call this.
 */
export async function listingLink(id: string): Promise<string | null> {
  const row = await listingRow(id, true);
  return row && hasLink(row) ? row.url : null;
}

/**
 * The owner-preview lookup behind /api/mine/:id — same shape as listingById so
 * opret.html can prefill and opslag.html can render a banner-topped preview,
 * but ungated and carrying the moderation status. The caller has already
 * proven ownership; this must never serve a public route.
 */
export async function ownerListingById(id: string) {
  const row = await listingRow(id);
  if (!row) return null;
  return { ...shape(row), text: String(row.text ?? ""), status: row.manual_status };
}
/**
 * The WHERE one facet group's own counts are computed under: every OTHER
 * group's filters, and this group's dropped.
 *
 * Dropping its own is the whole rule, and it is what keeps the promise this
 * file makes elsewhere — a count printed beside a tick is what ticking it
 * returns. With nothing ticked in the group that holds exactly. With something
 * ticked, its siblings still show what they would bring instead of collapsing
 * to zero, which is what counting under ALL the filters does: tick Nørrebro
 * and every other område reads 0, and a second one can never be reached.
 *
 * RELAX_GROUPS is the one place that knows which Filters fields a panel group
 * owns — Boligform writes three of them, Område two — so the clearing is
 * borrowed from it rather than written out a second time and left to drift.
 *
 * With no filters this resolves to VISIBLE_LISTING, which is what the page
 * asked for before any of this: listingWhere seeds the same in_scope and
 * PUBLIC_GATE, adds the same three freshness predicates, and NOT_HIDDEN is
 * appended here the way every other list-shaped caller appends it.
 */
function facetWhere(f: Filters | null, key: string | null): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  if (!f) return { sql: VISIBLE_LISTING, params };
  const group = key === null ? null : RELAX_GROUPS.find((g) => g.key === key);
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere({ ...f, ...(group ? group.clear(f) : {}) }, bind);
  return { sql: `${where.join(" AND ")} AND ${NOT_HIDDEN}`, params };
}

/**
 * Facet counts for the panel, so empty options can be shown as disabled.
 *
 * `f` is the search on screen. Pass it and every group's counts narrow to the
 * other groups' filters — see facetWhere for the rule; omit it and they are
 * the corpus-wide totals the page opens on. The counts have to follow, or the
 * panel promises rows the list will not return: with a rent cap set, "Værelse
 * 12" beside a list holding two of them is the panel and the list disagreeing
 * about the same question.
 *
 * SERIES_SOURCE rather than the bare `FROM listings l` these statements used
 * to carry: it brings the `p` alias listingWhere's fritekst clause needs, and
 * its canonical-post JOIN is the one LISTING_SOURCE already applies — so a
 * listing whose cluster has been re-keyed now drops out of the counts the same
 * way it drops out of the list.
 */
export async function facets(f: Filters | null = null): Promise<unknown> {
  // sql.unsafe, not a tagged template: an interpolation inside sql`` becomes a
  // bind parameter, so ${notExpired("l")} would compile to "WHERE $1". The
  // visitor's own values are the exception and ride the params array that
  // facetWhere builds beside each statement.
  const w = {
    hood: facetWhere(f, "neighborhoods"),
    form: facetWhere(f, "forms"),
    period: facetWhere(f, "periods"),
    furnish: facetWhere(f, "furnishing"),
    cpr: facetWhere(f, "cpr"),
    source: facetWhere(f, "sources"),
    gender: facetWhere(f, "gender"),
    rooms: facetWhere(f, "rooms"),
  };
  const [counts, formRows, periodRows, furnishRows, cprRows, sourceRows, genderRows, roomsRows, totalRows] = await Promise.all([
    // The coalesce is what gives the "Område ukendt" tick a count, out of the
    // same statement and the same gate as every named område: a landlord may
    // publish without naming one, and those rows are in scope with a NULL.
    sql.unsafe<Array<{ neighborhood: string; n: number }>>(`
      SELECT coalesce(l.neighborhood, '${AREA_UNKNOWN}') AS neighborhood, count(*)::int AS n
      ${SERIES_SOURCE}
      WHERE ${w.hood.sql}
      GROUP BY 1 ORDER BY n DESC`, w.hood.params),
    // The merged panel axis plus its shared-living refinement. Same combos the
    // forms clause in queryListings filters on, or the counts would lie.
    sql.unsafe<Array<Record<string, number>>>(`
      SELECT
        (count(*) FILTER (WHERE l.record_type = 'room_offer'))::int AS vaerelse,
        (count(*) FILTER (WHERE l.record_type = 'home_offer' AND l.dwelling = 'lejlighed'))::int AS lejlighed,
        (count(*) FILTER (WHERE l.record_type = 'home_offer' AND l.dwelling = 'hus'))::int AS hus,
        (count(*) FILTER (WHERE l.record_type = 'home_offer' AND l.dwelling = 'anneks'))::int AS anneks,
        (count(*) FILTER (WHERE l.record_type = 'home_offer' AND l.dwelling = 'kolonihave'))::int AS kolonihave,
        -- Quoted: the key has to equal the checkbox's own value, and the
        -- frontend reads counts[input.value] to decide whether to show the row.
        (count(*) FILTER (WHERE l.record_type = 'home_offer' AND ${DWELLING_UNKNOWN}))::int AS "unknown",
        (count(*) FILTER (WHERE l.dwelling IN ('kollektiv', 'kollegium')))::int AS shared
      ${SERIES_SOURCE}
      WHERE ${w.form.sql}`, w.form.params),
    // periodMatch verbatim, not a paraphrase: the number printed beside a tick
    // has to be the number of rows that ticking it returns. `unknown` is the
    // half of the corpus that states no length — printed as a note under the
    // ticks, because includeUnknown adds those rows to every one of them and a
    // count that silently disagreed with the list would be the visible lie.
    // Keys are quoted: "3to6" starts with a digit and "open" is a keyword.
    sql.unsafe<Array<Record<string, number>>>(`
      SELECT
        ${PERIODS.map((p) => `(count(*) FILTER (WHERE ${periodMatch(p)}))::int AS "${p.key}"`).join(",\n        ")},
        (count(*) FILTER (WHERE l.lease_term = 'open_ended'))::int AS "open",
        (count(*) FILTER (WHERE l.stay_min_months IS NULL))::int AS "unknown"
      ${SERIES_SOURCE}
      WHERE ${w.period.sql}`, w.period.params),
    // Møblering, same contract as the period counts: exact, not floors, because
    // the ticks partition the corpus. A GROUP BY rather than a column per value
    // so a new enum member shows up without editing this statement — the panel
    // decides which keys it has a row for.
    sql.unsafe<Array<{ furnishing: string; n: number }>>(`
      SELECT coalesce(l.furnishing, 'unknown') AS furnishing, count(*)::int AS n
      ${SERIES_SOURCE}
      WHERE ${w.furnish.sql}
      GROUP BY 1`, w.furnish.params),
    // CPR-registrering, same shape again. The coalesce is what folds the rows
    // extracted before the field existed into 'unknown', so the tick's count is
    // the number ticking it returns from day one.
    sql.unsafe<Array<{ cpr: string; n: number }>>(`
      SELECT coalesce(l.cpr_registration, 'unknown') AS cpr, count(*)::int AS n
      ${SERIES_SOURCE}
      WHERE ${w.cpr.sql}
      GROUP BY 1`, w.cpr.params),
    // Kilde, the feed or group the listing came from.
    sql.unsafe<Array<{ source: string; n: number }>>(`
      SELECT l.source AS source, count(*)::int AS n
      ${SERIES_SOURCE}
      WHERE ${w.source.sql}
      GROUP BY 1`, w.source.params),
    // Køn, folded to the panel's four ticks by GENDER_BUCKET — the same
    // expression the filter matches on, so each number is what ticking it
    // returns rather than a paraphrase that can drift from it.
    sql.unsafe<Array<{ gender: string; n: number }>>(`
      SELECT ${GENDER_BUCKET} AS gender, count(*)::int AS n
      ${SERIES_SOURCE}
      WHERE ${w.gender.sql}
      GROUP BY 1`, w.gender.params),
    // Antal værelser, scoped to hele boliger and to nothing else — the same
    // gate the filter carries, so the number beside a tick is exactly what
    // ticking it returns. It was scoped to lejligheder while that was the only
    // state the panel showed the group in; the group stands by default now, so
    // that scoping would print a lejlighed count over a list that also holds
    // huse. Unscoped entirely, "Ikke oplyst i opslaget" would print the whole
    // værelse corpus over a list with no værelser in it, which is the visible
    // lie the Boligform folding taught. ROOMS_BUCKET verbatim, never a
    // paraphrase.
    sql.unsafe<Array<{ rooms: string; n: number }>>(`
      SELECT ${ROOMS_BUCKET} AS rooms, count(*)::int AS n
      ${SERIES_SOURCE}
      WHERE ${w.rooms.sql} AND l.record_type = 'home_offer'
      GROUP BY 1`, w.rooms.params),
    // The totals statement had no WHERE — its conditions are FILTER clauses —
    // so the visibility gate becomes a new top-level WHERE: without it the
    // sidebar would count hidden manual listings and disagree with the list.
    sql.unsafe<Array<Record<string, number>>>(`
      SELECT
        (count(*) FILTER (WHERE l.in_scope))::int AS in_scope,
        -- in_scope still counts expired and stale rows, so it cannot be the
        -- denominator for the default view — that one hides both.
        (count(*) FILTER (WHERE l.in_scope AND ${notExpired("l")} AND ${isFresh("l")} AND ${hasLiveCopy("l")}))::int AS visible,
        -- Scoped to the same pool the visitor is looking at: unscoped these
        -- counted the whole table, and the sidebar said "106 opslag mangler
        -- størrelse" under a list of 77.
        (count(*) FILTER (WHERE l.in_scope AND ${notExpired("l")} AND ${isFresh("l")} AND ${hasLiveCopy("l")} AND l.rent_all_in IS NULL))::int AS unknown_rent,
        -- Matches what the size filter and the card actually read.
        (count(*) FILTER (WHERE l.in_scope AND ${notExpired("l")} AND ${isFresh("l")} AND ${hasLiveCopy("l")} AND ${DISPLAYED_SQM} IS NULL))::int AS unknown_sqm
      FROM listings l
      LEFT JOIN user_listings ul ON ul.listing_group = l.listing_group
      WHERE ${PUBLIC_GATE} AND ${NOT_HIDDEN}`),
  ]);

  return {
    // Split, because the two are drawn as different things: the named områder
    // are the list, grouped by kommune, and the unstated half is one tick at
    // its foot. Left among them, the panel's kommuneOf() would file the
    // sentinel as a kommune of its own.
    neighborhoods: counts.filter((r) => r.neighborhood !== AREA_UNKNOWN),
    areaUnknown: counts.find((r) => r.neighborhood === AREA_UNKNOWN)?.n ?? 0,
    forms: formRows[0] ?? {},
    periods: periodRows[0] ?? {},
    // Seeded at zero for the reason gender and rooms below are. These two used
    // to need no seed: corpus-wide every bucket has rows, so the GROUP BY
    // emitted them all. Under a filter it does not — "Umøbleret" is empty under
    // a low enough rent cap — and an empty count renders as the dash that means
    // "not counted", which is a different claim from "ticking this returns
    // none". tenant_choice among them, so its optional row can keep hiding
    // itself: renderCounts hides that row on 0 and leaves it standing on a
    // missing key.
    furnishing: { furnished: 0, partly_furnished: 0, unfurnished: 0, tenant_choice: 0, unknown: 0,
      ...Object.fromEntries(furnishRows.map((r) => [r.furnishing, r.n])) },
    cpr: { allowed: 0, not_allowed: 0, unknown: 0,
      ...Object.fromEntries(cprRows.map((r) => [r.cpr, r.n])) },
    source: { ...Object.fromEntries(SOURCES.map((s) => [s, 0])),
      ...Object.fromEntries(sourceRows.map((r) => [r.source, r.n])) },
    // Seeded at zero, because a GROUP BY only emits the buckets that exist and
    // "Andet" is empty most days: without this its tick would stand with no
    // number at all beside three that have one, and never dim itself.
    gender: { woman: 0, man: 0, other: 0, unknown: 0, ...Object.fromEntries(genderRows.map((r) => [r.gender, r.n])) },
    // Seeded at zero for the reason gender is: a GROUP BY emits only the
    // buckets that exist, and 4 and 5plus are empty most days — without this
    // their ticks would stand with no number beside four that have one, and
    // could never dim themselves.
    rooms: { "1": 0, "2": 0, "3": 0, "4": 0, "5plus": 0, unknown: 0,
      ...Object.fromEntries(roomsRows.map((r) => [r.rooms, r.n])) },
    all: NEIGHBORHOODS,
    totals: totalRows[0] ?? {},
  };
}

/* The rent and size distributions used to be counted here too — two
   width_bucket statements feeding the bars drawn above each slider's rail.
   Both went with the bars (2026-09-06, on request): the sliders are a rail and
   a scale now, and nothing else ever read those two keys. If a shape above a
   rail is ever wanted back, it is width_bucket over the same facetWhere() the
   other eight statements use, and it must be blind to its OWN group for the
   reason facetWhere exists — a histogram that emptied itself outside the thumbs
   leaves nothing to aim at. */

/**
 * The filter groups the empty state may offer to drop, in the order it offers
 * them. Each entry names the Filters fields it clears together, because a group
 * the panel presents as one control has to relax as one: dropping only rentMax
 * and leaving rentMin would answer a question nobody asked.
 */
export const RELAX_GROUPS: Array<{ key: string; clear: (f: Filters) => Partial<Filters> }> = [
  // One entry, because the panel presents these as one axis: the Boligform
  // fieldset writes both `form=` (record_type × dwelling) and `shared=1`
  // (dwellings). Split in two, the empty state offered the same relaxation
  // twice with two different numbers, and neither could be delivered by the one
  // control that clears them together.
  { key: "forms", clear: () => ({ forms: [], types: [], dwellings: [] }) },
  // One entry for the whole place axis: the panel's Område fieldset writes
  // both kommune= and neighborhood=, so they relax as one.
  { key: "neighborhoods", clear: () => ({ neighborhoods: [], kommuner: [] }) },
  { key: "rent", clear: () => ({ rentMin: null, rentMax: null }) },
  { key: "sqm", clear: () => ({ roomSqmMin: null, roomSqmMax: null }) },
  { key: "availableFrom", clear: () => ({ availableFrom: null }) },
  { key: "periods", clear: () => ({ periods: [] }) },
  { key: "furnishing", clear: () => ({ furnishing: [] }) },
  { key: "cpr", clear: () => ({ cpr: [] }) },
  { key: "sources", clear: () => ({ sources: [] }) },
  { key: "gender", clear: () => ({ gender: [] }) },
  { key: "rooms", clear: () => ({ rooms: [] }) },
  { key: "search", clear: () => ({ search: null }) },
  { key: "quality", clear: () => ({ qualityOnly: false }) },
];

export const isActive = (f: Filters, key: string): boolean => {
  switch (key) {
    case "forms": return f.forms.length > 0 || f.types.length > 0 || f.dwellings.length > 0;
    case "neighborhoods": return f.neighborhoods.length > 0 || f.kommuner.length > 0;
    case "rent": return f.rentMin !== null || f.rentMax !== null;
    case "sqm": return f.roomSqmMin !== null || f.roomSqmMax !== null;
    case "availableFrom": return f.availableFrom !== null;
    case "periods": return f.periods.length > 0;
    case "furnishing": return f.furnishing.length > 0;
    case "cpr": return f.cpr.length > 0;
    case "sources": return f.sources.length > 0;
    case "gender": return f.gender.length > 0;
    case "rooms": return f.rooms.length > 0;
    case "search": return Boolean(f.search);
    case "quality": return f.qualityOnly;
    default: return false;
  }
};

/**
 * "Uden dette filter: N lejemål", for every filter currently set. The empty
 * state offers the visitor a way out that is a fact rather than a guess — and
 * because it only runs when the list came back empty, the ordinary path pays
 * nothing for it.
 *
 * Counted over SERIES_SOURCE rather than LISTING_SOURCE: a count needs no
 * images, no copy count and no window function, and listingWhere() is shared
 * verbatim so a relaxed count can never disagree with the list it promises.
 */
export async function relaxCounts(
  f: Filters,
  options: QueryOptions = {},
): Promise<Array<{ key: string; n: number }>> {
  const active = RELAX_GROUPS.filter((g) => isActive(f, g.key));
  // One filter set is not a choice: dropping it is "nulstil", which the panel
  // already offers in words.
  if (active.length < 2) return [];

  const counted = await Promise.all(active.map(async (group) => {
    const params: unknown[] = [];
    const bind = (value: unknown) => `$${params.push(value)}`;
    const where = listingWhere({ ...f, ...group.clear(f) }, bind, options);
    const rows = await sql.unsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n ${SERIES_SOURCE}
       WHERE ${where.join(" AND ")} AND ${NOT_HIDDEN}`,
      params,
    );
    return { key: group.key, n: rows[0]?.n ?? 0 };
  }));

  // Only the ones that would actually help, best first. A relaxation that still
  // returns nothing is not a way out.
  return counted.filter((c) => c.n > 0).sort((a, b) => b.n - a.n);
}

/**
 * The ids queryListings would return for these filters — the agent seed needs
 * the set, not the cards, so like relaxCounts this skips LISTING_SOURCE's
 * image aggregation, copy counts and window function. No LIMIT: the seed's
 * old queryListings call capped at 10 000, far above what the freshness gate
 * lets through, so the sets are the same.
 */
export async function matchingIds(f: Filters): Promise<string[]> {
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere(f, bind);
  const rows = await sql.unsafe<Array<{ id: string }>>(
    `SELECT l.listing_group AS id ${SERIES_SOURCE}
     WHERE ${where.join(" AND ")} AND ${NOT_HIDDEN}`,
    params,
  );
  return rows.map((r) => r.id);
}

interface VersionRow {
  listings_at: Date | string | null;
  listings_n: number;
  images_at: Date | string | null;
  images_n: number;
  posts_at: Date | string | null;
  posts_n: number;
  user_listings_at: Date | string | null;
  user_listings_n: number;
  reports_at: Date | string | null;
  reports_n: number;
  today: string;
}

/**
 * Basis for the /api/listings ETag. It has to cover every table the payload
 * reads, not just `listings`: ingest stores images and refreshes posts on every
 * run but only re-extracts when the text or SCHEMA_VERSION moves, so a listings-
 * only basis served returning visitors a photoless payload forever.
 *
 * Each table contributes its newest timestamp and its row count, because a
 * delete moves the count while leaving the max() where it was.
 */
export async function dataVersion(): Promise<string> {
  // One round trip: the ETag is on the hot path for every listings request.
  const [row] = await sql<VersionRow[]>`
    SELECT
      (SELECT max(extracted_at)  FROM listings) AS listings_at,
      (SELECT count(*)::int      FROM listings) AS listings_n,
      (SELECT max(stored_at)     FROM images)   AS images_at,
      (SELECT count(*)::int      FROM images)   AS images_n,
      (SELECT max(last_seen_at)  FROM posts)    AS posts_at,
      (SELECT count(*)::int      FROM posts)    AS posts_n,
      -- Moderation moves visibility without touching any other table: an
      -- approve or a deactivate must bust the listings ETag the same minute.
      -- Every UPDATE on user_listings sets updated_at = now() by hand.
      (SELECT max(updated_at)    FROM user_listings) AS user_listings_at,
      (SELECT count(*)::int      FROM user_listings) AS user_listings_n,
      -- A hide is a visibility change like a moderation one, and it lives in
      -- its own table: without it here the hidden listing stays in every warm
      -- cache. Every UPDATE on listing_reports sets updated_at = now() by hand.
      (SELECT max(updated_at)    FROM listing_reports) AS reports_at,
      (SELECT count(*)::int      FROM listing_reports) AS reports_n,
      -- Expiry and freshness are functions of today, not of any table: without
      -- the date in the basis a cached 304 keeps serving yesterday's verdicts
      -- until the next ingest happens to move a timestamp.
      current_date::text AS today`;

  const basis = [
    iso(row?.listings_at) ?? "empty",
    row?.listings_n ?? 0,
    iso(row?.images_at) ?? "empty",
    row?.images_n ?? 0,
    iso(row?.posts_at) ?? "empty",
    row?.posts_n ?? 0,
    iso(row?.user_listings_at) ?? "empty",
    row?.user_listings_n ?? 0,
    iso(row?.reports_at) ?? "empty",
    row?.reports_n ?? 0,
    row?.today ?? "",
  ].join("|");

  return sha256Hex(basis, 16);
}

/**
 * Lejemål per Facebook group, for the row under each group name on /grupper.
 * The gate is the one facets() counts totals.visible with, verbatim: a row may
 * not claim lejemål the site would refuse to show. posts.group_url is what ties
 * a cluster back to the group it was fetched from, and a cluster crossposted to
 * two groups counts in both — it really did come from both — so the column sums
 * higher than the site's own total rather than splitting a listing in half.
 */
export async function groupListingCounts(): Promise<Record<string, number>> {
  // sql.unsafe for the same reason facets() uses it: an interpolation inside
  // sql`` is a bind parameter, so ${isFresh("l")} would compile to $1.
  const rows = await sql.unsafe<Array<{ group_url: string; n: number }>>(`
    SELECT p.group_url, count(DISTINCT l.listing_group)::int AS n
    FROM posts p
    JOIN listings l ON l.listing_group = p.listing_group
    LEFT JOIN user_listings ul ON ul.listing_group = l.listing_group
    WHERE p.group_url IS NOT NULL
      AND ${VISIBLE_LISTING}
    GROUP BY 1`);
  return Object.fromEntries(rows.map((row) => [row.group_url, row.n]));
}
