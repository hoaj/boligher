import { FRESH_DAYS } from "../config";
import { migrate, sql } from "../db/pg";

/**
 * Ask Facebook whether the posts we link to are still there, and write down
 * the ones that are not.
 *
 * A quarter of the corpus the site serves has been deleted by its author or a
 * group moderator — measured 122 of 494 on 2026-08-26, rising from 12% on the
 * first day to about 30% by the second week. Those cards send the reader to
 * "this content isn't available right now", which is the worst thing a housing
 * site can do with the click it earned.
 *
 * The whole check is one unauthenticated GET. Facebook renders a group post
 * server-side to anyone who is not pretending to be a browser, and the <title>
 * is the tell: a live post's title opens with its group's name, a deleted one
 * is the bare string "Facebook". No token, no Apify call, no model call.
 *
 * Nothing is ever removed. `posts.deleted_at` is a timestamp on a row that
 * keeps its text, its raw payload and its extraction, so the archive still
 * holds every post that was ever bought — priceSeries deliberately reads none
 * of the visibility gates, and a rent asked three weeks ago is still a rent
 * that was asked. Only the serving query looks away.
 */

/**
 * Who we say we are. Facebook sorts on User-Agent before it sorts on anything
 * else: a Chrome string answers 400 and Wget answers 302 to the login wall,
 * while an unknown self-identifying bot is served the post like any crawler.
 *
 * Deliberately NOT `facebookexternalhit` — that is Facebook's own crawler, and
 * it works, which is exactly the problem: passing ourselves off as their
 * infrastructure is untrue, and it is the first UA worth blocking the day
 * somebody looks. This one names the site and carries a URL to complain to.
 */
const USER_AGENT = "boligher.dk/1.0 (link checker; +https://boligher.dk)";

/** Without one, a hung request would eat the ingest cycle's whole budget. */
const TIMEOUT_MS = 20_000;

/**
 * One request at a time with a gap, which is ~0.7/s. Measured tolerance is far
 * higher — 494 posts at 3.7/s drew no throttling and no error from a domestic
 * IP — but the checker runs from a datacenter, where Facebook is stricter, and
 * nothing here is in a hurry. Every batch has an hour before the next one.
 */
const GAP_MS = 1_500;

/**
 * Two cadences, because deletion is front-loaded: 12% of posts are gone within
 * a day of being posted, after which the survivors die at roughly a point a
 * day. Checking the young pool four times as often spends the requests where
 * the staleness actually is, and those are the cards the newest sort puts on
 * top. Tune from the `[links]` line: it prints how many each run found.
 */
const YOUNG_DAYS = 3;
const YOUNG_INTERVAL = "6 hours";
const OLD_INTERVAL = "24 hours";

/**
 * Per ingest cycle. At 16 cycles a day this clears the ~875 posts in visible
 * clusters comfortably, and it caps what a single run can do if the queue ever
 * backs up behind an outage.
 */
const BATCH = 120;

/**
 * Below this a run has too few readings to judge itself, above it a run that
 * saw no live post at all is describing our own IP rather than the corpus —
 * Facebook blocking the container looks exactly like every post being deleted.
 * Same rule as providerNeverAnswered() in runner.ts: an outage must never be
 * written down as a verdict.
 */
const GUARD_MIN = 20;

/**
 * Whether a run should throw its own readings away.
 *
 * The one failure that could empty the site in a single cycle: Facebook
 * blocking the container reads exactly like every post having been deleted,
 * and 120 rows marked deleted_at cannot be un-marked by the next healthy run,
 * because deleted_at is terminal by design. A run that saw no live post at all
 * is describing our IP, not the corpus.
 *
 * Under GUARD_MIN readings it stays out of the way: a queue of three posts that
 * all really were deleted is an ordinary Tuesday, not an outage.
 */
export function shouldAbort(live: number, probed: number): boolean {
  return live === 0 && probed >= GUARD_MIN;
}

export type Verdict = "live" | "deleted" | "unknown";

/**
 * The whole reading, as a pure function so it can be pinned against real
 * captured pages. Anything that is not a clean, readable answer is "unknown",
 * and an unknown is never written down.
 */
export function verdictFrom(status: number, html: string): Verdict {
  // 429 and 5xx say something about us; 302 says we were bounced to login.
  if (status !== 200) return "unknown";
  const title = html.match(/<title[^>]*>([^<]*)/i)?.[1]?.trim();
  if (!title) return "unknown";
  // A live post's title is "<group name> | <excerpt>", or the group name alone
  // when the post leads with a photo. Only a page Facebook refuses to render
  // falls back to the bare product name.
  return title === "Facebook" ? "deleted" : "live";
}

/** One GET, with every failure mode collapsing to "unknown". */
export async function probe(url: string): Promise<Verdict> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": USER_AGENT, "accept-language": "en-US,en;q=0.9" },
      // A redirect is the login wall, never a statement about the post.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return verdictFrom(res.status, res.status === 200 ? await res.text() : "");
  } catch {
    return "unknown";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Queued {
  legacy_id: string;
  url: string;
}

/**
 * The queue: posts in a cluster the site can still show, never checked or
 * checked longer ago than their age band allows.
 *
 * Joined to `listings` rather than sweeping `posts`, because a post outside a
 * scored cluster is one no card links to — that is 875 rows instead of 1851.
 * `source = 'facebook'` twice over: a landlord's own listing has no Facebook
 * post to ask about, and probing one would mark a live home deleted.
 */
async function queue(limit: number): Promise<Queued[]> {
  return (await sql`
    -- No DISTINCT needed: listings.listing_group is the primary key, so the
    -- join matches at most one row per post.
    SELECT p.legacy_id, p.url
    FROM posts p
    JOIN listings l ON l.listing_group = p.listing_group
    WHERE p.source = 'facebook'
      AND l.source = 'facebook'
      -- Out-of-scope clusters are never shown, so whether their posts still
      -- exist changes nothing — and they are more than half the window. Without
      -- this the queue is 1851 posts against a capacity of 1920 a day, which
      -- with the 6-hour band works out to more demand than capacity: it would
      -- never drain, and the young pool would silently stop being re-checked.
      -- A listing that later rederives into scope simply joins the queue then.
      AND l.in_scope
      AND p.deleted_at IS NULL
      AND p.url LIKE 'http%'
      AND p.posted_at >= current_date - ${FRESH_DAYS}
      AND (
        p.checked_at IS NULL
        OR p.checked_at < now() - (
          CASE WHEN p.posted_at > now() - ${`${YOUNG_DAYS} days`}::interval
               THEN ${YOUNG_INTERVAL}::interval
               ELSE ${OLD_INTERVAL}::interval
          END
        )
      )
    ORDER BY p.checked_at NULLS FIRST, p.legacy_id
    LIMIT ${limit}
  `) as unknown as Queued[];
}

export interface CheckResult {
  probed: number;
  deleted: number;
  live: number;
  unknown: number;
  /** True when the run distrusted itself and wrote nothing. */
  aborted: boolean;
}

export async function checkLinks(limit = BATCH): Promise<CheckResult> {
  const rows = await queue(limit);
  const result: CheckResult = { probed: 0, deleted: 0, live: 0, unknown: 0, aborted: false };
  if (rows.length === 0) return result;

  const checked: string[] = [];
  const deleted: string[] = [];

  for (const row of rows) {
    let verdict = await probe(row.url);
    // A first "deleted" is confirmed before it is believed. It costs one extra
    // request on the ~2% of the queue that flips in a day, and it is the only
    // thing standing between a transient Facebook hiccup and a live home
    // disappearing from the site until its cluster ages out.
    if (verdict === "deleted") {
      await sleep(GAP_MS);
      verdict = await probe(row.url);
    }
    result.probed++;
    if (verdict === "deleted") {
      deleted.push(row.legacy_id);
      checked.push(row.legacy_id);
      result.deleted++;
    } else if (verdict === "live") {
      checked.push(row.legacy_id);
      result.live++;
    } else {
      // Not written down at all, so the post keeps its place in the queue and
      // the next healthy cycle asks again.
      result.unknown++;
    }
    await sleep(GAP_MS);
  }

  if (shouldAbort(result.live, result.probed)) {
    result.aborted = true;
    return result;
  }

  if (checked.length > 0) {
    await sql`
      UPDATE posts SET checked_at = now()
      WHERE legacy_id IN (SELECT value FROM jsonb_array_elements_text(${checked}::jsonb))
    `;
  }
  if (deleted.length > 0) {
    // COALESCE, not a bare assignment: deleted_at is when we first saw it gone,
    // and a re-run must not move the date forward.
    await sql`
      UPDATE posts SET deleted_at = COALESCE(deleted_at, now())
      WHERE legacy_id IN (SELECT value FROM jsonb_array_elements_text(${deleted}::jsonb))
    `;
  }
  return result;
}

// Guarded like every other job entry point: importing this module must not
// start firing requests at Facebook.
if (import.meta.main) {
  await migrate();
  const result = await checkLinks();
  console.log(
    `[links] ${result.probed} probed · ${result.deleted} deleted · ` +
      `${result.live} live · ${result.unknown} unknown` +
      (result.aborted ? " · ABORTED, nothing written" : ""),
  );
  process.exit(0);
}
