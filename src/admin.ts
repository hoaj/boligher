import { sql } from "./db/pg";
import { GROUP_URLS, GROUP_NAMES, MAIL_PRICE_DKK } from "./config";
import { buildUserPrompt } from "./prompt";
import { textHash } from "./store";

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


/* ---------- /admin/brugere ---------- */

export type UserRow = {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  role: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  /** 'google' | 'facebook' from auth_identities, plus 'password' when a hash is set. */
  logins: string[];
  agents: number;
  listings: number;
  messages: number;
  /** Paid mail runs to and including this moment; null for an account that has never paid. */
  mailPaidUntil: string | null;
  /** Has a Stripe customer — has paid at some point, whether or not the date still holds. */
  paying: boolean;
};

export type UserOverview = {
  total: number;
  verified: number;
  active7: number;
  /** Saved a search, created a listing or sent a message — an account that has used the site. */
  didSomething: number;
  newInPeriod: number;
  daily: Array<{ day: string; n: number }>;
  users: UserRow[];
  /** users is capped; this says whether anything was left out. */
  shown: number;
  mailPaying: number;
  /** The date exists and has passed — a cancelled or failed subscription. */
  mailExpired: number;
  mrrDkk: number;
};

/**
 * What the mail costs a month. The charge itself is a `price` in Stripe (see
 * src/stripe.ts) and this is only what the admin panel multiplies by, so it has
 * to be moved by hand the day the price moves.
 *
 * Inclusive of VAT: mrrDkk is what customers are charged, not revenue. VAT and
 * Stripe's fee come off before any of it is money to us.
 */

/** One page's worth of accounts. Not paginated — see LIST_CAP. */
const LIST_CAP = 200;

/**
 * Accounts, their logins and what each one has actually done.
 *
 * The four headline figures are ALL-TIME on purpose: "how many users are
 * there" is not a period question, and a total that moved with the period bar
 * would answer a question nobody asked. The period bounds the daily series and
 * newInPeriod alone, which is the one genuinely windowed thing on the page.
 *
 * didSomething is the only interesting figure of the four. An account that
 * signed up and never saved a search, posted a listing or wrote a message has
 * not used the site for anything yet, and at this size that is most of them.
 *
 * The mail figures read `users.mail_paid_until` and `users.stripe_customer_id`
 * and nothing else — never Stripe. One column in our own database cannot
 * disagree with the paywall the site actually enforces, since runDigests() asks
 * only `mail_paid_until > now()`, and it costs no API call per page load. The
 * three states partition the accounts: paying, expired, and a null date for
 * an account that has never paid.
 */
export async function userOverview(from: string, to: string): Promise<UserOverview> {
  // A day here is a Danish day, the same bucket parsePeriod bounds by and
  // ingestRuns groups on — otherwise a preset lights up on a window the answer
  // does not cover.
  const [totals] = await sql<
    Array<{
      total: number;
      verified: number;
      active7: number;
      did_something: number;
      mail_paying: number;
      mail_expired: number;
    }>
  >`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE email_verified)::int AS verified,
           count(*) FILTER (WHERE last_login_at > now() - interval '7 days')::int AS active7,
           count(*) FILTER (
             WHERE EXISTS (SELECT 1 FROM agents a WHERE a.user_id = u.id)
                OR EXISTS (SELECT 1 FROM user_listings ul WHERE ul.user_id = u.id)
                OR EXISTS (SELECT 1 FROM messages m WHERE m.sender_id = u.id)
           )::int AS did_something,
           count(*) FILTER (WHERE u.mail_paid_until > now())::int AS mail_paying,
           count(*) FILTER (WHERE u.mail_paid_until IS NOT NULL AND u.mail_paid_until <= now())::int
             AS mail_expired
      FROM users u`;

  const daily = await sql<Array<{ day: string; n: number }>>`
    SELECT ((created_at AT TIME ZONE 'Europe/Copenhagen')::date)::text AS day,
           count(*)::int AS n
      FROM users
     WHERE (created_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
     GROUP BY 1
     ORDER BY 1`;

  const rows = await sql<
    Array<{
      id: string;
      email: string | null;
      email_verified: boolean;
      name: string | null;
      role: string | null;
      created_at: Date;
      last_login_at: Date | null;
      has_password: boolean;
      providers: string[] | null;
      agents: number;
      listings: number;
      messages: number;
      mail_paid_until: Date | null;
      paying: boolean;
    }>
  >`
    SELECT u.id, u.email, u.email_verified, u.name, u.role, u.created_at, u.last_login_at,
           u.mail_paid_until,
           (u.stripe_customer_id IS NOT NULL) AS paying,
           (u.password_hash IS NOT NULL) AS has_password,
           ai.providers,
           COALESCE(ag.n, 0)::int AS agents,
           COALESCE(ul.n, 0)::int AS listings,
           COALESCE(ms.n, 0)::int AS messages
      FROM users u
      LEFT JOIN (SELECT user_id, array_agg(provider ORDER BY provider) AS providers
                   FROM auth_identities GROUP BY user_id) ai ON ai.user_id = u.id
      LEFT JOIN (SELECT user_id, count(*) AS n FROM agents GROUP BY user_id) ag ON ag.user_id = u.id
      LEFT JOIN (SELECT user_id, count(*) AS n FROM user_listings GROUP BY user_id) ul ON ul.user_id = u.id
      LEFT JOIN (SELECT sender_id, count(*) AS n FROM messages GROUP BY sender_id) ms ON ms.sender_id = u.id
     ORDER BY u.created_at DESC
     LIMIT ${LIST_CAP}`;

  return {
    total: totals?.total ?? 0,
    verified: totals?.verified ?? 0,
    active7: totals?.active7 ?? 0,
    didSomething: totals?.did_something ?? 0,
    newInPeriod: daily.reduce((sum, row) => sum + row.n, 0),
    daily,
    shown: rows.length,
    mailPaying: totals?.mail_paying ?? 0,
    mailExpired: totals?.mail_expired ?? 0,
    mrrDkk: (totals?.mail_paying ?? 0) * MAIL_PRICE_DKK,
    users: rows.map((row) => ({
      id: row.id,
      email: row.email,
      emailVerified: row.email_verified,
      name: row.name,
      role: row.role,
      createdAt: row.created_at.toISOString(),
      lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
      logins: [...(row.providers ?? []), ...(row.has_password ? ["password"] : [])],
      agents: row.agents,
      listings: row.listings,
      messages: row.messages,
      mailPaidUntil: row.mail_paid_until ? row.mail_paid_until.toISOString() : null,
      paying: row.paying,
    })),
  };
}

/**
 * What the weekly judge (judge/README.md) grades: each Facebook listing
 * extracted in the period, with the exact user prompt the model read and the
 * answer that was stored (after the repairs in extract-listings.ts). The text
 * is the cluster's newest copy, as pendingExtractions() picks it, and a row
 * whose text has changed since its extraction is left out: its answer is not
 * of that text — nor one whose newest copy arrived after the extraction: that
 * copy's date is not the one the model was told. Out-of-scope rows are included — a wrong scope verdict is a
 * mistake to grade too.
 */
export type Extraction = {
  listingGroup: string;
  extractedAt: string;
  model: string;
  schemaVersion: number;
  postedAt: string;
  listedAt: string | null;
  text: string;
  prompt: string;
  data: unknown;
  inScope: boolean | null;
};

export async function extractions(from: string, to: string): Promise<Extraction[]> {
  const rows = await sql<
    Array<{
      listing_group: string;
      extracted_at: Date;
      model: string;
      schema_version: number;
      text_hash: string;
      data: unknown;
      in_scope: boolean | null;
      text: string;
      posted_at: Date;
      listed_at: Date | null;
    }>
  >`
    SELECT l.listing_group, l.extracted_at, l.model, l.schema_version, l.text_hash, l.data,
           (l.derived->>'in_scope')::boolean AS in_scope,
           n.text, n.posted_at, n.listed_at
    FROM listings l
    JOIN (
      SELECT DISTINCT ON (p.listing_group)
             p.listing_group, p.text, p.posted_at, p.listed_at, p.first_seen_at
      FROM posts p
      WHERE p.listing_group IS NOT NULL AND p.source = 'facebook'
      ORDER BY p.listing_group, p.posted_at DESC, p.legacy_id DESC
    ) n ON n.listing_group = l.listing_group
    WHERE (l.extracted_at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
      AND n.first_seen_at <= l.extracted_at
    ORDER BY l.extracted_at`;

  return rows
    .filter((r) => r.text_hash === textHash(r.text))
    .map((r) => {
      const postedAt = r.posted_at.toISOString();
      const listedAt = r.listed_at?.toISOString() ?? null;
      return {
        listingGroup: r.listing_group,
        extractedAt: r.extracted_at.toISOString(),
        model: r.model,
        schemaVersion: r.schema_version,
        postedAt,
        listedAt,
        text: r.text,
        prompt: buildUserPrompt({ text: r.text, postedAt, listedAt }),
        data: r.data,
        inScope: r.in_scope,
      };
    });
}
