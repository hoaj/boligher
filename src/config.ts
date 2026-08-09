/** Actor ID for apify/facebook-groups-scraper. */
export const ACTOR_ID = "apify~facebook-groups-scraper";

/** Groups to scrape. Start with one to keep the test cheap. */
export const GROUP_URLS = [
  // "Lejlighed / værelse søges/udlejes i København" (public group)
  "https://www.facebook.com/groups/1882881398604112",
];

/** Posts per group per run. The actor bills ~$0.0026/post. */
export const RESULTS_LIMIT = Number(process.env.BOLIGHER_RESULTS_LIMIT ?? 100);

/**
 * Only fetch posts newer than this. Accepts "YYYY-MM-DD", an ISO timestamp,
 * or a relative expression like "3 days" / "2 months" (UTC).
 */
export const ONLY_POSTS_NEWER_THAN = "7 days";
