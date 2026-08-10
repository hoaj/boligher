/** Actor ID for apify/facebook-groups-scraper. */
export const ACTOR_ID = "apify~facebook-groups-scraper";

/**
 * Groups to scrape, each carrying a per-run watermark in `ingest_state`.
 *
 * Picked from the twelve the previous version of this project marked "brug"
 * after testing; the four it marked "dårlig" are deliberately absent. The mix
 * is intentional — the kollektiv group only ever yields rooms, so two
 * apartment groups and a rooms group were added to give the site whole homes
 * to show as well.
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
];

/** Posts per group per run. The actor bills ~$0.0026/post. */
export const RESULTS_LIMIT = Number(process.env.BOLIGHER_RESULTS_LIMIT ?? 100);

/**
 * Only fetch posts newer than this. Accepts "YYYY-MM-DD", an ISO timestamp,
 * or a relative expression like "3 days" / "2 months" (UTC).
 */
export const ONLY_POSTS_NEWER_THAN = "7 days";
