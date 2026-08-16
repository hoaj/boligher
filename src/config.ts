/** Actor ID for apify/facebook-groups-scraper. */
export const ACTOR_ID = "apify~facebook-groups-scraper";

/**
 * Groups to scrape, each carrying a per-run watermark in `ingest_state`.
 *
 * Picked from the twelve the housing-posts project (github.com/hoaj/
 * housing-posts, `fb_scraper/const/links.ts`, tested Oct 2023) marked "brug".
 * The mix is intentional: the kollektiv group only ever yields rooms, so the
 * whole-home groups keep the site from being rooms-only. A new group has no
 * watermark and cold-starts ~14 days back, capped at RESULTS_LIMIT — well
 * under a dollar — and a group that yields nothing costs one empty Apify call.
 */
export const GROUP_URLS = [
  // Kollektiver i København — rooms in shared homes
  "https://www.facebook.com/groups/1882881398604112",
  // Ledige Lejligheder KBH — whole apartments
  "https://www.facebook.com/groups/LedigeLejlighederKBH",
  // Lejeboliger København — whole apartments and houses
  "https://www.facebook.com/groups/lejeboligerKBH",
  // Værelser København — single rooms
  "https://www.facebook.com/groups/vaerlserkobenhavn",
  // Boliger København — whole homes city-wide
  "https://www.facebook.com/groups/boliger.koebenhavn",
  // On trial since 2026-08: the four remaining "brug"-tested groups whose
  // names don't resolve logged-out. Each was a separate entry in the 2023
  // list, so none should duplicate an active group. Name them in GROUP_NAMES
  // once the fetched posts reveal what they are; drop any that stays empty.
  "https://www.facebook.com/groups/392100670895026",
  "https://www.facebook.com/groups/276651505784150",
  "https://www.facebook.com/groups/903433176531524",
  "https://www.facebook.com/groups/714147912053272",
];

/**
 * The bench: the remaining "brug"-tested groups, in the order worth trying.
 * Recorded here because the only other copies of the tested list are the
 * private housing-posts repo and a /tmp scratchpad.
 *
 *   682227525150336                     ROOMMATE/ROOM COPENHAGEN DENMARK — rooms, English, confirmed public
 *   findroomandroommatesinCopenhagen    rooms, English
 *   lejlighederNorrebro                 Lejligheder til leje på Nørrebro — whole apartments, confirmed
 *                                       public; removed on request 2026-08, ingest_state watermark
 *                                       deleted with it. Re-adding pays a cold start.
 *
 * Tested BAD in 2023 — do not re-pay for these:
 *   246497169585891 ("gav dårlige resultat"), 927654390605074, 202556487836655,
 *   roomsrentcopenhagen — the last three now redirect to login and look private.
 *
 * Duplicates — do not re-add:
 *   46683458652 is the numeric id of LedigeLejlighederKBH (one group, two
 *   URLs); adding it re-buys every post. Removed 2026-08 after one ABORTED
 *   cold start.
 */

/**
 * Posts per group per run. Never reached in steady state — the date filter
 * stops the actor early, and the busiest group returns 5-8 posts per two-hour
 * window. It only sizes the backlog one run can absorb after an outage: at 300
 * that is 5.5 days of the busiest group instead of 1.8. Past the cap the batch
 * truncates newest-first while the watermark still advances, so the middle of
 * the gap is lost for good — see the TRUNCATED warning in jobs/ingest.ts.
 */
export const RESULTS_LIMIT = Number(process.env.BOLIGHER_RESULTS_LIMIT ?? 300);

/**
 * What one returned post costs. The $0.002 date-filter add-on stopped being
 * billed on 2026-08-12, when the account moved from FREE to BRONZE; every run
 * since bills exactly 0.005 per post plus 0.001 to start the run, with zero
 * residual over 54 runs. Only used to estimate cost per group on the admin
 * page — Apify's own meter on /admin/forbrug stays the authoritative total.
 */
export const ACTOR_USD_PER_POST = 0.005;

/**
 * What starting the actor costs, before a single post is returned. One run per
 * group per cycle, so at twelve cycles a day that is $0.012 per group per day —
 * more than the posts themselves cost in a quiet group, which is exactly the
 * group the price-per-usable column exists to expose. Counted for a failed run
 * too: the run started, and Apify bills the start.
 */
export const ACTOR_USD_PER_RUN = 0.001;

/**
 * Aggregator sites whose posts are link-only spam: a teaser line, an outbound
 * link and no listing text worth extracting. Matched against the post's link
 * attachment and body in SQL (see purgeBlockedPosts), so adding a domain here
 * also cleans already-stored posts on the next ingest.
 */
export const BLOCKED_LINK_DOMAINS = ["akutbolig.dk"];

/**
 * Days without posting activity before a listing leaves the default view —
 * and before its photos are deleted from the bucket. The web's isFresh() and
 * the worker's pruneStaleImages() must read the same number: pruning on a
 * shorter clock strips photos off listings still on the front page, a longer
 * one just pays storage for cards nobody sees by default.
 */
export const FRESH_DAYS = 14;

/**
 * The Railway workspace the /admin/forbrug dashboard reads usage for. Not a
 * secret — every query against it still needs RAILWAY_API_TOKEN.
 */
export const RAILWAY_WORKSPACE_ID = "9a3a40c6-14fe-4717-aa12-b206402a7798";

/**
 * The Cloudflare account holding the boligher.dk zone. Not a secret — every
 * query against it still needs CLOUDFLARE_API_TOKEN.
 */
export const CLOUDFLARE_ACCOUNT_ID = "951153eafd24861bdaa92f255f7d26e0";

/**
 * Display names for the admin pages only — the URL stays the identity
 * everywhere else (see the watermark trap in CLAUDE.md). An unmapped group
 * falls back to its URL slug.
 */
export const GROUP_NAMES: Record<string, string> = {
  "https://www.facebook.com/groups/1882881398604112": "Kollektiver i København",
  "https://www.facebook.com/groups/LedigeLejlighederKBH": "Ledige Lejligheder KBH",
  "https://www.facebook.com/groups/lejeboligerKBH": "Lejeboliger København",
  "https://www.facebook.com/groups/vaerlserkobenhavn": "Værelser København",
  "https://www.facebook.com/groups/boliger.koebenhavn": "Boliger København",
};

