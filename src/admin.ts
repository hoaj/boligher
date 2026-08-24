import { sql } from "./db/pg";
import { GROUP_URLS, GROUP_NAMES } from "./config";

/**
 * Read models for /admin/indhentning. Groups come from config joined with
 * their latest outcome in ingest_state; run history comes from ingest_runs.
 * A state row whose URL left the config is still reported — that is the
 * orphaned-watermark trap from CLAUDE.md made visible.
 */

export type GroupStatus = {
  url: string;
  name: string;
  configured: boolean;
  lastRunAt: string | null;
  lastPostAt: string | null;
  status: string | null;
  postsSeen: number;
  postsTotal: number;
  usablePosts: number;
  usableListings: number;
};

export const nameFor = (url: string) =>
  GROUP_NAMES[url] ?? url.split("/").filter(Boolean).pop() ?? url;

export async function groupStatuses(): Promise<GroupStatus[]> {
  const rows = await sql<
    Array<{
      group_url: string;
      last_post_at: Date | null;
      last_run_at: Date | null;
      last_run_status: string | null;
      posts_seen: number;
    }>
  >`SELECT group_url, last_post_at, last_run_at, last_run_status, posts_seen FROM ingest_state`;

  // What each group has yielded, all time: posts stored, posts that belong to
  // an in-scope listing, and distinct in-scope listings. Computed at read time
  // so a rederive that changes scope changes these numbers with it.
  const totals = await sql<
    Array<{ group_url: string; posts: number; usable_posts: number; usable_listings: number }>
  >`
    SELECT p.group_url,
      count(*)::int AS posts,
      count(*) FILTER (WHERE l.in_scope)::int AS usable_posts,
      count(DISTINCT p.listing_group) FILTER (WHERE l.in_scope)::int AS usable_listings
    FROM posts p
    LEFT JOIN listings l ON l.listing_group = p.listing_group
    WHERE p.group_url IS NOT NULL
    GROUP BY p.group_url`;
  const totalsByUrl = new Map(totals.map((row) => [row.group_url, row]));

  const byUrl = new Map(rows.map((row) => [row.group_url, row]));
  const toStatus = (url: string, configured: boolean): GroupStatus => {
    const state = byUrl.get(url);
    const total = totalsByUrl.get(url);
    return {
      url,
      name: nameFor(url),
      configured,
      lastRunAt: state?.last_run_at?.toISOString() ?? null,
      lastPostAt: state?.last_post_at?.toISOString() ?? null,
      status: state?.last_run_status ?? null,
      postsSeen: state?.posts_seen ?? 0,
      postsTotal: total?.posts ?? 0,
      usablePosts: total?.usable_posts ?? 0,
      usableListings: total?.usable_listings ?? 0,
    };
  };

  const out = GROUP_URLS.map((url) => toStatus(url, true));
  for (const url of byUrl.keys()) {
    if (!GROUP_URLS.includes(url)) out.push(toStatus(url, false));
  }
  return out;
}

export type IngestRun = {
  startedAt: string;
  /** Null while a run is still going — and forever, if it was killed mid-flight. */
  finishedAt: string | null;
  ok: boolean;
  fetched: number;
  newPosts: number;
  usablePosts: number;
  images: number;
  extracted: number;
  extractFailed: number;
  groupsOk: number;
  groupsFailed: number;
  error: string | null;
};

/**
 * The runs inside a period — where a day is a DANISH day, as a label and as a
 * bound alike, here and in src/usage.ts. The session runs in UTC, so a bare
 * `to_char(started_at, 'YYYY-MM-DD')` files the 23:00 UTC cycle — 01:00 the
 * next morning here — under the day before, and 27 of the 294 logged runs sit
 * in that hour. Same trap and same fix as OBSERVED_ON in src/web/query.ts.
 *
 * Label and bound have to move together: a Danish label inside a UTC window
 * emits a bucket outside the requested period, and every page drops it without
 * a word. The tables are small enough that a non-sargable bound is free.
 */
export async function ingestRuns(from: string, to: string): Promise<IngestRun[]> {
  // usable_posts is derived, not stored: the run's new posts joined to the
  // scope verdict their listing carries now — so it updates when a later
  // extraction or rederive lands.
  const rows = await sql<
    Array<{
      started_at: Date;
      finished_at: Date | null;
      ok: boolean;
      fetched: number;
      new_posts: number;
      usable_posts: number;
      images: number;
      extracted: number;
      extract_failed: number;
      groups_ok: number;
      groups_failed: number;
      error: string | null;
    }>
  >`
    SELECT r.started_at, r.finished_at, r.ok, r.fetched, r.new_posts, r.images,
           r.extracted, r.extract_failed, r.groups_ok, r.groups_failed, r.error,
           (SELECT count(*) FILTER (WHERE l.in_scope)
            FROM posts p
            LEFT JOIN listings l ON l.listing_group = p.listing_group
            WHERE p.first_seen_at >= r.started_at
              AND p.first_seen_at <= COALESCE(r.finished_at, now()))::int AS usable_posts
    FROM ingest_runs r
    WHERE (r.started_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
    ORDER BY r.started_at`;

  return rows.map((row) => ({
    startedAt: row.started_at.toISOString(),
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    ok: row.ok,
    fetched: row.fetched,
    newPosts: row.new_posts,
    usablePosts: row.usable_posts,
    images: row.images,
    extracted: row.extracted,
    extractFailed: row.extract_failed,
    groupsOk: row.groups_ok,
    groupsFailed: row.groups_failed,
    error: row.error,
  }));
}

export type GroupDay = {
  day: string;
  url: string;
  stored: number;
  usable: number;
  /** Null before per-group logging began — the paid number has no history. */
  fetched: number | null;
  /** Actor starts, billed on top of the posts. Zero where fetched is null. */
  runs: number;
  /** Billed no_items markers from empty runs — not posts, but part of the bill. */
  markers: number;
};

/**
 * Per group per day: posts stored and posts in an in-scope listing come from
 * the posts table and reach all the way back; the fetched (paid) count joins
 * from ingest_group_runs and exists from the night the log shipped.
 */
export async function groupDaily(from: string, to: string): Promise<GroupDay[]> {
  const stored = await sql<
    Array<{ group_url: string; day: string; stored: number; usable: number }>
  >`
    SELECT p.group_url,
      to_char(p.first_seen_at AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS day,
      count(*)::int AS stored,
      count(*) FILTER (WHERE l.in_scope)::int AS usable
    FROM posts p
    LEFT JOIN listings l ON l.listing_group = p.listing_group
    WHERE p.group_url IS NOT NULL
      AND (p.first_seen_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1, 2`;
  const fetched = await sql<
    Array<{ group_url: string; day: string; fetched: number; runs: number; markers: number }>
  >`
    SELECT group_url, to_char(run_started_at AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS day,
      sum(fetched)::int AS fetched, count(*)::int AS runs, sum(markers)::int AS markers
    FROM ingest_group_runs
    WHERE (run_started_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1, 2`;

  const map = new Map<string, GroupDay>();
  const at = (url: string, day: string): GroupDay => {
    const key = `${url}|${day}`;
    let entry = map.get(key);
    if (!entry) {
      entry = { url, day, stored: 0, usable: 0, fetched: null, runs: 0, markers: 0 };
      map.set(key, entry);
    }
    return entry;
  };
  for (const row of stored) {
    const entry = at(row.group_url, row.day);
    entry.stored = row.stored;
    entry.usable = row.usable;
  }
  for (const row of fetched) {
    const entry = at(row.group_url, row.day);
    entry.fetched = row.fetched;
    entry.runs = row.runs;
    entry.markers = row.markers;
  }
  return [...map.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** The stored ECB rate from the forbrug collector — shared, not re-fetched. */
export async function latestFxRate(): Promise<number | null> {
  const [row] = await sql<Array<{ rate: string | null }>>`
    SELECT data->>'usdToDkk' AS rate FROM usage_snapshots
    WHERE provider = 'fx'
    ORDER BY captured_at DESC
    LIMIT 1`;
  const rate = Number(row?.rate);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

export type GroupPeriod = {
  url: string;
  stored: number;
  usablePosts: number;
  usableListings: number;
  /**
   * What the group was billed for: posts Apify returned, including the ones
   * already known and the ones that never became a listing. Null before
   * per-group logging began — the price of an older period is unknowable, not
   * zero, and the table must show a dash rather than a flattering number.
   */
  fetched: number | null;
  runs: number;
  /** Billed no_items markers from empty runs — not posts, but part of the bill. */
  markers: number;
  /**
   * The two counts above, restricted to the days the run log covers. A price
   * per usable listing divides a bill by a yield, and the two must be measured
   * over the same days: the log begins later than the archive, so a period that
   * reaches behind it would put five days of cost over seven days of homes and
   * make every group look 40 % cheaper than it is. Equal to the unclamped
   * counts whenever the log reaches the period's first day.
   */
  paidUsablePosts: number;
  paidUsableListings: number;
  /** Stored, clamped the same way — the numerator a new-share of `fetched` needs. */
  paidStored: number;
};

type FunnelRow = {
  group_url: string;
  stored: number;
  usable_posts: number;
  usable_listings: number;
};

/** Posts, in-scope posts and distinct in-scope homes per group in a window. */
function funnelRows(from: string, to: string) {
  return sql<Array<FunnelRow>>`
    SELECT p.group_url,
      count(*)::int AS stored,
      count(*) FILTER (WHERE l.in_scope)::int AS usable_posts,
      count(DISTINCT p.listing_group) FILTER (WHERE l.in_scope)::int AS usable_listings
    FROM posts p
    LEFT JOIN listings l ON l.listing_group = p.listing_group
    WHERE p.group_url IS NOT NULL
      AND (p.first_seen_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY p.group_url`;
}

export type GroupPeriodResult = {
  groups: GroupPeriod[];
  /** First day the run log prices, or null if it says nothing about the period. */
  paidFrom: string | null;
};

/**
 * The funnel per group inside [from, to] (inclusive, whole days). Distinct
 * homes cannot be summed from daily rows, so the period gets its own query.
 * The paid side comes from the run log, which starts later than the archive and
 * counts groups the archive never saw a post from — hence the separate query
 * and the merge.
 *
 * `paidFrom` is read across all groups rather than per group: a group added
 * later is billed from its own first run, so its clamped yield window is a
 * little too wide and its price reads a little too cheap — the direction that
 * keeps the page from talking anyone into culling a group on a made-up number.
 */
export async function groupPeriod(from: string, to: string): Promise<GroupPeriodResult> {
  const rows = await funnelRows(from, to);
  const paid = await sql<
    Array<{ group_url: string; fetched: number; runs: number; markers: number; since: string }>
  >`
    SELECT group_url, sum(fetched)::int AS fetched, count(*)::int AS runs,
      sum(markers)::int AS markers,
      to_char(min(run_started_at) AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS since
    FROM ingest_group_runs
    WHERE (run_started_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY group_url`;

  const paidFrom = paid.reduce<string | null>(
    (earliest, row) => (earliest && earliest <= row.since ? earliest : row.since),
    null,
  );
  const clamped = paidFrom && paidFrom > from ? await funnelRows(paidFrom, to) : rows;
  const clampedByUrl = new Map(clamped.map((row) => [row.group_url, row]));

  const byUrl = new Map<string, GroupPeriod>();
  const at = (url: string): GroupPeriod => {
    let entry = byUrl.get(url);
    if (!entry) {
      entry = {
        url,
        stored: 0,
        usablePosts: 0,
        usableListings: 0,
        fetched: null,
        runs: 0,
        markers: 0,
        paidUsablePosts: 0,
        paidUsableListings: 0,
        paidStored: 0,
      };
      byUrl.set(url, entry);
    }
    return entry;
  };
  for (const row of rows) {
    const entry = at(row.group_url);
    entry.stored = row.stored;
    entry.usablePosts = row.usable_posts;
    entry.usableListings = row.usable_listings;
  }
  for (const row of paid) {
    const entry = at(row.group_url);
    entry.fetched = row.fetched;
    entry.runs = row.runs;
    entry.markers = row.markers;
    const window = clampedByUrl.get(row.group_url);
    entry.paidUsablePosts = window?.usable_posts ?? 0;
    entry.paidUsableListings = window?.usable_listings ?? 0;
    entry.paidStored = window?.stored ?? 0;
  }
  return { groups: [...byUrl.values()], paidFrom };
}
