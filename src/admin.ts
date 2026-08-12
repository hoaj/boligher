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

const nameFor = (url: string) =>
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
    WHERE r.started_at >= ${from}::date
      AND r.started_at < ${to}::date + interval '1 day'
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
      to_char(p.first_seen_at, 'YYYY-MM-DD') AS day,
      count(*)::int AS stored,
      count(*) FILTER (WHERE l.in_scope)::int AS usable
    FROM posts p
    LEFT JOIN listings l ON l.listing_group = p.listing_group
    WHERE p.group_url IS NOT NULL
      AND p.first_seen_at >= ${from}::date
      AND p.first_seen_at < ${to}::date + interval '1 day'
    GROUP BY 1, 2`;
  const fetched = await sql<Array<{ group_url: string; day: string; fetched: number }>>`
    SELECT group_url, to_char(run_started_at, 'YYYY-MM-DD') AS day, sum(fetched)::int AS fetched
    FROM ingest_group_runs
    WHERE run_started_at >= ${from}::date
      AND run_started_at < ${to}::date + interval '1 day'
    GROUP BY 1, 2`;

  const map = new Map<string, GroupDay>();
  const at = (url: string, day: string): GroupDay => {
    const key = `${url}|${day}`;
    let entry = map.get(key);
    if (!entry) {
      entry = { url, day, stored: 0, usable: 0, fetched: null };
      map.set(key, entry);
    }
    return entry;
  };
  for (const row of stored) {
    const entry = at(row.group_url, row.day);
    entry.stored = row.stored;
    entry.usable = row.usable;
  }
  for (const row of fetched) at(row.group_url, row.day).fetched = row.fetched;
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
};

/**
 * The funnel per group inside [from, to] (inclusive, whole days). Distinct
 * homes cannot be summed from daily rows, so the period gets its own query.
 */
export async function groupPeriod(from: string, to: string): Promise<GroupPeriod[]> {
  const rows = await sql<
    Array<{ group_url: string; stored: number; usable_posts: number; usable_listings: number }>
  >`
    SELECT p.group_url,
      count(*)::int AS stored,
      count(*) FILTER (WHERE l.in_scope)::int AS usable_posts,
      count(DISTINCT p.listing_group) FILTER (WHERE l.in_scope)::int AS usable_listings
    FROM posts p
    LEFT JOIN listings l ON l.listing_group = p.listing_group
    WHERE p.group_url IS NOT NULL
      AND p.first_seen_at >= ${from}::date
      AND p.first_seen_at < ${to}::date + interval '1 day'
    GROUP BY p.group_url`;
  return rows.map((row) => ({
    url: row.group_url,
    stored: row.stored,
    usablePosts: row.usable_posts,
    usableListings: row.usable_listings,
  }));
}
