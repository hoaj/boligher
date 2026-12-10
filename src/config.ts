/**
 * Groups to scrape, each carrying a per-run watermark in `ingest_state`.
 *
 * Picked from the twelve the housing-posts project (github.com/hoaj/
 * housing-posts, `fb_scraper/const/links.ts`, tested Oct 2023) marked "brug".
 * The mix is intentional: the kollektiv group only ever yields rooms, so the
 * whole-home groups keep the site from being rooms-only. A new group has no
 * watermark and cold-starts ~14 days back but buys at most COLD_START_LIMIT
 * posts (`jobs/ingest.ts`) — $0.05, not a backfill — and a group that yields
 * nothing costs one empty Apify call. Steady state begins on the second run.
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
  // Added on trial 2026-08: the four remaining "brug"-tested groups whose
  // names don't resolve logged-out. All four deliver, and all four are now
  // named in GROUP_NAMES from the group_title their fetched posts carry.
  // 276651505784150 really is a second group called "Kollektiver i København",
  // separate from 1882881398604112 — hence the longer name on the latter.
  "https://www.facebook.com/groups/392100670895026",
  "https://www.facebook.com/groups/276651505784150",
  "https://www.facebook.com/groups/903433176531524",
  "https://www.facebook.com/groups/714147912053272",
  // Added 2026-08-18 on request, not from the 2023 list. Its address is now
  // roomieskobenhavn, but the numeric URL stays: it is the watermark's key.
  "https://www.facebook.com/groups/464693685033283",
  // Added 2026-12-09 after a sweep of the groups housing guides link to: both
  // public, ~3 posts a day, mostly private room offers in English. Both are run
  // by Lejeboligmatch.dk, which posts its own ads in them.
  "https://www.facebook.com/groups/roomateincopenhagen",
  "https://www.facebook.com/groups/findroomandroommatesinCopenhagen",
];

/**
 * The bench: the remaining "brug"-tested groups, in the order worth trying.
 * Recorded here because the only other copies of the tested list are the
 * private housing-posts repo and a /tmp scratchpad.
 *
 *   682227525150336                     ROOMMATE/ROOM COPENHAGEN DENMARK — rooms, English; no longer
 *                                       readable signed out (2026-12-09)
 *   lejlighederNorrebro                 Lejligheder til leje på Nørrebro — whole apartments, confirmed
 *                                       public; removed on request 2026-08, ingest_state watermark
 *                                       deleted with it. Re-adding pays a cold start.
 *
 * Tested BAD in 2023 — do not re-pay for these:
 *   246497169585891 ("gav dårlige resultat"), 927654390605074, 202556487836655,
 *   roomsrentcopenhagen — the last three now redirect to login and look private.
 *
 * Swept 2026-12-09, not worth adding:
 *   Not readable signed out: 690483657775319, roommatescopenhagen, lejeikobenhavn,
 *   161191280733961, 808390812537693, 806763839346160.
 *   No longer housing, ads only, or under a post a day: kbhlejebolig, bofaellesskab
 *   (both business premises now), lejeboligikbh (HomeFinder.dk ads),
 *   lejeogbytteboligkbh, lejeboligkbh, kollegievaerelser.
 *   Rentincopenhagen: ~11 posts a day but mostly "wanted" posts and ads — the
 *   next one to try if rooms run thin.
 *
 * Duplicates — do not re-add:
 *   46683458652 is the numeric id of LedigeLejlighederKBH (one group, two
 *   URLs); adding it re-buys every post. Removed 2026-08 after one ABORTED
 *   cold start.
 */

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
 * Domains whose presence disqualifies a post: referral and aggregator sites
 * that repost other people's homes behind their own funnel — the post is an ad
 * for the funnel, the rent is bait, and the reader who clicks never reaches a
 * landlord. One list drives both halves of the enforcement: new posts are
 * refused at the door (linksToBlockedDomain in dedup.ts, used by upsertPosts)
 * and already-stored posts are purged on the next ingest (purgeBlockedPosts in
 * images.ts, same predicate), so adding a domain here is the whole job.
 * Matching on the domain and not the bare word is deliberate - "boligskift"
 * is ordinary Danish for moving house.
 *
 * danbolig.dk is an estate agent, and the entry is not about referrals at all:
 * every one of its posts here is a home FOR SALE on a site about renting. All
 * four in the corpus when it was added carried the link in `link` and said so
 * in the text - "Huset er til salg", "PENTHOUSE TIL SALG", "nedsat med 500.000
 * kr." - and none was a rental that merely cited a listing. record_type should
 * have caught them as "not_housing" and did not, which is the second reason the
 * domain is the more reliable half.
 */
export const BLOCKED_DOMAINS = ["akutbolig.dk", "boliger.io", "boligskift.dk", "danbolig.dk", "findroommate.dk", "grenesrental.com", "hejmo.dk"];

/**
 * Days without posting activity before a SCRAPED listing leaves the default
 * view — and before its photos are deleted from the bucket. The web's
 * isFresh() and the worker's pruneStaleImages() must read the same number:
 * pruning on a shorter clock strips photos off listings still on the front
 * page, a longer one just pays storage for cards nobody sees by default.
 *
 * A week since 2026-08-26, down from a fortnight. Measured on the day: it took
 * the default view from 495 lejemål to 301, and with the deleted-post check
 * running the visible set is fresher than the bigger number ever was — a
 * quarter of the fortnight's tail had already been taken down on Facebook.
 * A repost or bump restarts the clock, so a home that is still being offered
 * keeps its place.
 *
 * It does NOT apply to a landlord's own listing. Those leave when the landlord
 * deactivates them and at no other time — see isFresh() in web/query.ts and
 * the source gate in pruneStaleImages().
 */
export const FRESH_DAYS = 7;

/**
 * Whether mail about new listings has to be paid for. Read by BOTH services:
 * the web service refuses to turn a bell on without `mail_paid_until > now()`,
 * and the worker's digest skips the account without it. One variable, set on
 * both, so the site can never sell what the worker gives away or refuse what
 * it would have sent. Off, the bell is free — which is what local development
 * and a container without Stripe keys want. There is no trial and no clock:
 * only Stripe's webhook ever writes the date.
 */
export const MAIL_PAYWALL = process.env.MAIL_PAYWALL === "1";

/** What the mail costs, in whole kroner incl. VAT — the teaser under the bell
 *  and the admin MRR read it. The charge itself reads Stripe's price object,
 *  so this figure has to be kept in step with STRIPE_PRICE_MONTHLY by hand. */
export const MAIL_PRICE_DKK = 29;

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
 * Display names for the admin pages and the public /grupper list — the URL
 * stays the identity everywhere else (see the watermark trap in CLAUDE.md), so
 * renaming an entry here is free. An unmapped group falls back to its URL slug,
 * which is a bare number for half the list and unreadable to a visitor: every
 * configured group needs a name here before it reaches /grupper.
 */
export const GROUP_NAMES: Record<string, string> = {
  "https://www.facebook.com/groups/1882881398604112": "Kollektiver i København - ukommerciel gruppe",
  "https://www.facebook.com/groups/LedigeLejlighederKBH": "Ledige Lejligheder KBH",
  "https://www.facebook.com/groups/lejeboligerKBH": "Lejeboliger København",
  "https://www.facebook.com/groups/vaerlserkobenhavn": "Værelser København",
  "https://www.facebook.com/groups/boliger.koebenhavn": "Boliger København",
  "https://www.facebook.com/groups/392100670895026": "Lejligheder til salg og leje i København",
  "https://www.facebook.com/groups/276651505784150": "Kollektiver i København",
  "https://www.facebook.com/groups/903433176531524": "Ledige lejligheder i København - Omegn",
  "https://www.facebook.com/groups/714147912053272": "Sublet Copenhagen / Fremleje København",
  "https://www.facebook.com/groups/464693685033283": "Roomies & Værelser - København",
  "https://www.facebook.com/groups/roomateincopenhagen": "Roommates & Shared Housing in Copenhagen",
  "https://www.facebook.com/groups/findroomandroommatesinCopenhagen": "Find Room & Roommate in Copenhagen",
};

/** Where a listing came from (`listings.source`); a new feed adds its source here. */
export const SOURCES = ["facebook", "manual", "heimstaden", "kereby", "letsstay", "balder", "akf", "newsec"] as const;
