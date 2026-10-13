import { ApifyClient } from "apify-client";
import { ACTOR_ID, GROUP_URLS, RESULTS_LIMIT } from "../config";
import { migrate } from "../db/pg";
import { assertBucketConfig, pruneStaleImages, purgeBlockedPosts, storePostImages } from "../images";
import { describe, mapLimit } from "../runner";
import { extractPending } from "../extract-listings";
import { pruneEvents } from "../events-db";
import { collectUsage } from "../usage";
import { checkLinks } from "./checklinks";
import { runNotify } from "./notify";
import {
  beginIngestRun,
  clusterListings,
  postsNeedingImages,
  getWatermark,
  recentGroupRuns,
  recordGroupRun,
  recordIngestRun,
  setWatermark,
  upsertPosts,
  type IngestState,
} from "../store";
import type { FacebookGroupPost } from "../types";

/**
 * How far before the last run the fetch window opens. Zero: the window starts
 * at the watermark itself, and nothing is re-bought.
 *
 * Set to zero deliberately, 2026-08-18, knowing what it gives up. The watermark
 * is a post timestamp, not a clock reading, so a UNIFORM indexing delay needs no
 * overlap: a post written after the newest visible one carries a later timestamp
 * and is caught anyway. The delay is not uniform. Measured, the actor's
 * visibility horizon trails real time by 8.8-16 minutes, and an INVERSION inside
 * that ~7-minute spread — A written before B but made visible after it — now
 * lands before a watermark that has already moved past it. That post is never
 * fetched, and nothing anywhere records that it was missed.
 *
 * What it buys: the re-bill term. The old floor re-bought the slice between
 * itself and the horizon at ~$1.86/yr per minute, about $0.93/yr per daily
 * cycle. At zero that term is gone.
 *
 * Raise it again by setting minutes here — 8 covers the measured spread, 20 was
 * the old belt-and-braces value. If listings start going missing with no trace,
 * this is the first thing to suspect, and CADENCE.md holds the measurements.
 *
 * Still anchored to the last run's clock rather than the watermark, so that a
 * future non-zero value cannot re-buy a quiet group's busiest hours: a watermark
 * can be days old, and subtracting from it is what the old six-hour overlap did,
 * at 40-66 already-known posts a night.
 */
const FLOOR_MS = 0;

/** First run for a group has no watermark — how far back to reach. */
const COLD_START = "14 days";

/**
 * How many posts that first run may buy. Ten, not RESULTS_LIMIT: a new group
 * is unproven ground — it can turn out private, off-topic or an agency feed —
 * and fourteen days of a busy group is 300 posts at $1.50 before anyone has
 * looked at one of them. The actor truncates newest-first, so ten buys the ten
 * most recent posts for $0.05.
 *
 * Nothing is lost that steady state would have caught: the watermark advances
 * to the NEWEST post of the batch, so the run after it continues from there
 * and only the older tail inside the cold window is skipped. That tail is what
 * costs money and is worth least — it ages out of FRESH_DAYS soonest.
 */
const COLD_START_LIMIT = 10;

/** A cold start is capped hard; a group with a watermark is not. */
export function limitFor(state: IngestState): number {
  return state.lastPostAt ? RESULTS_LIMIT : COLD_START_LIMIT;
}

/**
 * The one cycle a day that also mails, reads cost and prunes photos.
 *
 * Bound to the worker cron, today `0 7-22 * * *` UTC: this hour MUST be one the
 * cron actually fires in, and 07 is that window's first slot — the morning mail
 * goes out at 09:00 Danish in summer, 08:00 in winter, because Railway's cron is
 * UTC and does not follow summer time. Move the window without moving this
 * number and the gate never opens: no agent digests, no image prune, and not one
 * error anywhere. The cost reading is not on the gate any more, so /forbrug is
 * the one thing that keeps working. See CADENCE.md.
 */
const DAILY_JOBS_UTC_HOUR = 7;

/**
 * Concurrent Apify runs. The account allows 16384 MB of actor memory and each
 * run asks for 4096 MB, so a fifth simultaneous launch is rejected outright —
 * which is how two groups silently went unfetched every night once GROUP_URLS
 * grew past four. Raise only together with the Apify plan.
 */
const FETCH_CONCURRENCY = 4;

/**
 * How long a group that keeps coming back empty may rest before it is asked
 * again. An empty run is not free — the actor bills one no_items marker at
 * the full post rate, so a quiet (group, cycle) pair costs $0.006 where the
 * old cost model said $0.001. The four quiet groups are empty in 10-11 of 16
 * cycles; resting them saves most of that bill (~$60-90/yr, see CADENCE.md)
 * at the price of their posts waiting up to the rest length.
 *
 * The streak is read from ingest_group_runs, newest first: consecutive ok
 * runs that returned only a marker. Any run with a real post resets it, a
 * failed run neither counts nor resets (an error says nothing about whether
 * the group was empty), and a skipped cycle writes no row, so the streak
 * stands until a real run settles the question. The watermark is untouched
 * by a skip: the next real run's window still opens at watermark + 1s and
 * nothing is lost, only delayed.
 *
 * Ten minutes of slack keep the comparison from losing to cron jitter — a
 * rest of exactly two cycles measures as slightly under two hours.
 */
export function backoffRestMs(streak: number): number {
  const SLACK_MS = 10 * 60_000;
  if (streak >= 6) return 4 * 3600_000 - SLACK_MS;
  if (streak >= 3) return 2 * 3600_000 - SLACK_MS;
  return 0;
}

/** Empty-streak and elapsed time from the newest runs (newest first). */
export function backoffDecision(
  runs: Array<{ runStartedAt: Date; fetched: number; markers: number }>,
  now: Date,
): { skip: boolean; streak: number } {
  let streak = 0;
  for (const run of runs) {
    if (run.fetched === 0 && run.markers > 0) streak++;
    else break;
  }
  const rest = backoffRestMs(streak);
  const newest = runs[0];
  const elapsed = newest ? now.getTime() - newest.runStartedAt.getTime() : Infinity;
  return { skip: elapsed < rest, streak };
}

export function sinceFor(state: IngestState): string {
  if (!state.lastPostAt) return COLD_START;
  const floor = (state.lastRunAt ?? state.lastPostAt).getTime() - FLOOR_MS;
  // The +1s applies to the watermark leg only: onlyPostsNewerThan does not
  // document whether it is inclusive, and re-buying the watermark post on
  // every group on every run is worth ~$51/yr. Nothing is at risk — no two
  // posts in the corpus share a second.
  return new Date(Math.min(state.lastPostAt.getTime() + 1000, floor)).toISOString();
}

async function fetchGroup(
  client: ApifyClient,
  groupUrl: string,
): Promise<{ posts: FacebookGroupPost[]; markers: number }> {
  const state = await getWatermark(groupUrl);
  const since = sinceFor(state);
  const limit = limitFor(state);
  console.log(
    `[fetch] ${groupUrl}\n        since ${since}${state.lastPostAt ? "" : ` (cold start, max ${limit} posts)`}`,
  );

  // waitSecs, because apify-client otherwise waits forever and Railway skips a
  // cron slot while the previous container is still Active — one hung run
  // silently kills every slot after it. A timeout leaves status RUNNING rather
  // than throwing, so the check below turns it into a clean per-group failure
  // that leaves the watermark alone.
  const run = await client.actor(ACTOR_ID).call(
    {
      startUrls: [{ url: groupUrl }],
      resultsLimit: limit,
      viewOption: "CHRONOLOGICAL",
      onlyPostsNewerThan: since,
    },
    { waitSecs: 420, maxTotalChargeUsd: 0.75 },
  );

  if (run.status !== "SUCCEEDED") {
    if (run.status === "RUNNING") await client.run(run.id).abort().catch(() => {});
    throw new Error(`Apify run ${run.id} ended ${run.status}`);
  }

  const { items } = await client.dataset<FacebookGroupPost>(run.defaultDatasetId).listItems();
  // An empty window still returns one billed item: {"error": "no_items"}. It
  // is not a post, so it is split off here — "fetched" means real posts
  // everywhere downstream, and the marker count rides along for the bill.
  const markers = items.filter((p) => (p as { error?: string }).error != null).length;
  const posts = items.filter((p) => (p as { error?: string }).error == null);
  // The only place the watermark advances past posts we never stored: the
  // batch truncates newest-first, so the middle of the gap is lost for good.
  // Without this line a truncated run looks exactly like a busy one. A cold
  // start is exempt: hitting COLD_START_LIMIT is the point of it, and the line
  // above already says so.
  if (state.lastPostAt && posts.length >= limit) {
    console.warn(`[fetch] ${groupUrl} TRUNCATED at ${limit} — older posts in this window were dropped`);
  }
  console.log(`[fetch] ${posts.length} posts returned${markers > 0 ? ` · ${markers} tomme markører` : ""}`);
  return { posts, markers };
}

/**
 * The newest post time we actually saw. Advancing the watermark on an empty
 * result would be wrong — it would move the window forward past posts the
 * actor simply hadn't indexed yet.
 */
function newestPostTime(posts: FacebookGroupPost[]): Date | null {
  let newest: number | null = null;
  for (const post of posts) {
    const t = post.time ? Date.parse(post.time) : NaN;
    if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  }
  return newest === null ? null : new Date(newest);
}

async function main(runStarted: Date): Promise<void> {
  const startedAt = runStarted.getTime();
  await migrate();

  // The crash marker. Isolated: if only this insert fails, the run itself may
  // still succeed, and recordIngestRun() falls back to a whole-row insert.
  try {
    await beginIngestRun(runStarted);
  } catch (error) {
    console.error(`[runs] ${describe(error)}`);
  }

  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error("Missing APIFY_TOKEN");
  assertBucketConfig();
  const client = new ApifyClient({ token });

  let totalNew = 0;
  let totalFetched = 0;
  const freshPosts: FacebookGroupPost[] = [];
  let groupsOk = 0;
  let groupsFailed = 0;

  // Each group has its own watermark and its own failure handling, so they are
  // independent; awaiting them in turn made the cron take the sum of four Apify
  // runs instead of the longest one.
  let groupsResting = 0;
  await mapLimit(GROUP_URLS, FETCH_CONCURRENCY, async (groupUrl) => {
    try {
      const { skip, streak } = backoffDecision(await recentGroupRuns(groupUrl, 10), runStarted);
      if (skip) {
        console.log(`[fetch] ${groupUrl}\n        resting — ${streak} tomme kørsler i træk`);
        groupsResting += 1;
        return;
      }
      const { posts, markers } = await fetchGroup(client, groupUrl);
      const stats = await upsertPosts(posts);
      totalNew += stats.inserted;
      totalFetched += posts.length;
      console.log(
        `[store] ${stats.inserted} new, ${stats.alreadyKnown} known, ` +
          `${stats.duplicateListings} duplicate listings, ${stats.skipped} skipped` +
          // Only when it fired: a zero every cycle trains the eye to skip the line.
          (stats.blocked > 0 ? `, ${stats.blocked} blokeret` : ""),
      );

      // Only advance the watermark on a run that actually returned posts, and
      // only to a time we have durably stored.
      const newest = newestPostTime(posts);
      await setWatermark(groupUrl, newest, "ok", posts.length);
      freshPosts.push(...posts);
      groupsOk += 1;
      await recordGroupRun({
        runStartedAt: new Date(startedAt),
        groupUrl,
        ok: true,
        fetched: posts.length,
        newPosts: stats.inserted,
        markers,
      });
    } catch (error) {
      const message = describe(error);
      console.error(`[fetch] ${groupUrl} FAILED: ${message}`);
      await setWatermark(groupUrl, null, `error: ${message.slice(0, 200)}`, 0);
      groupsFailed += 1;
      await recordGroupRun({
        runStartedAt: new Date(startedAt),
        groupUrl,
        ok: false,
        fetched: 0,
        newPosts: 0,
        error: message.slice(0, 200),
      }).catch(() => {});
    }
  });

  // Before clustering, images and extraction: a purged post must never cost a
  // download or a model call. Not a reason to fail a run that stored posts.
  try {
    const purged = await purgeBlockedPosts();
    if (purged.posts > 0) console.log(`[purge] ${purged.posts} blocked link posts, ${purged.images} images`);
  } catch (error) {
    console.error(`[purge] ${describe(error)}`);
  }

  const { groups } = await clusterListings();
  console.log(`[cluster] ${groups} distinct listings`);

  // Images are fetched before extraction because the CDN URLs expire in days;
  // an extraction failure can be retried tomorrow, a missed image cannot.
  const needImages = await postsNeedingImages(freshPosts.map((p) => p.legacyId).filter(Boolean) as string[]);
  let storedImages = 0;
  await mapLimit(freshPosts, 4, async (post) => {
    if (!post.legacyId || !needImages.has(post.legacyId)) return;
    try {
      storedImages += await storePostImages(post.legacyId, post);
    } catch (error) {
      console.error(`[images] ${post.legacyId}: ${describe(error)}`);
    }
  });
  console.log(`[images] ${storedImages} stored`);

  const { ok, failed } = await extractPending();

  // The cost reading for /forbrug, on every cycle rather than once a night: a
  // cycle that has just paid Apify and the model is exactly the moment the
  // meters moved, and a figure that is up to sixteen hours old is one an
  // operator cannot act on. After extraction so this cycle's own spend is in
  // the numbers, and isolated because a billing API being down is not a reason
  // to fail an ingest that already stored posts.
  //
  // Repeating within a day costs nothing in the reading: usagePayload() takes
  // the LAST snapshot of each Danish day, so an extra reading sharpens a bar
  // instead of doubling it. What it does cost is the Apify run re-sync, which
  // is why that window came down to six hours with this change.
  try {
    const { errors } = await collectUsage();
    const failedProviders = errors.map((e) => e.provider).join(", ");
    console.log(`[usage] reading stored${failedProviders ? ` (${failedProviders} failed)` : ""}`);
  } catch (error) {
    console.error(`[usage] ${describe(error)}`);
  }

  // Agent digests, on EVERY cycle and right after extraction: a gemt søgning
  // with mail slået til promises to say so when a matching opslag turns up, and
  // the cycle that scraped and extracted it is the first moment we know. At
  // sixteen cycles a day a match is mailed within the hour instead of waiting
  // for the next morning.
  //
  // What makes it safe to run this often is that the dedup is per LISTING, not
  // per day: queryListings(excludeNotifiedFor) drops everything already in
  // agent_notified, and a new agent is seeded with the whole current corpus at
  // creation (seedNotified() in web/server.ts), so a cycle with nothing new for
  // an agent sends that agent nothing at all. What it costs is that a broad
  // søgning can now get several mails in a day where it used to get one — that
  // is what "med det samme" means, and every mail carries the unsubscribe link.
  //
  // Isolated like the usage block above: Resend being down is not a reason to
  // fail an ingest that already stored posts.
  try {
    const notify = await runNotify();
    console.log(
      `[notify] ${notify.digests} digests` +
        (notify.failed ? `, ${notify.failed} failed` : ""),
    );
  } catch (error) {
    console.error(`[notify] ${describe(error)}`);
  }

  // Housekeeping that belongs to the day, not to the cycle. The cron fires
  // sixteen times a day and exactly one of those slots is hour 07 UTC, so the
  // photo prune keeps its once-a-day rhythm. The cost reading used to sit here
  // too and now runs every cycle, above; so do the agent digests, which moved
  // out of the gate when the mail became immediate.
  //
  // Drop below hourly and this test needs the minute too: `*/30` hits both
  // 07:00 and 07:30 and would prune twice.
  //
  // Logged on every cycle, open or shut: a cron that no longer contains
  // DAILY_JOBS_UTC_HOUR fails by doing nothing at all, and one line naming the
  // hour it is waiting for is the only thing that turns that silence into
  // evidence. The process cannot see its own cron string, so it cannot check.
  const hour = runStarted.getUTCHours();
  const dailyJobs = hour === DAILY_JOBS_UTC_HOUR;
  console.log(`[daily] ${dailyJobs ? "running" : "skipped"} — hour ${hour} UTC, gate at ${DAILY_JOBS_UTC_HOUR}`);
  if (dailyJobs) {
    // Retention: drop photos of listings the default view no longer shows.
    // Isolated like usage: a failed cleanup is not a reason to fail an ingest
    // that already stored posts.
    try {
      const pruned = await pruneStaleImages();
      console.log(
        `[prune] ${pruned.images} images removed, ${(pruned.bytes / 1024 / 1024).toFixed(1)} MB freed` +
          (pruned.orphans ? `, ${pruned.orphans} orphaned objects swept` : "") +
          (pruned.failed ? ` (${pruned.failed} failed)` : ""),
      );
    } catch (error) {
      console.error(`[prune] ${describe(error)}`);
    }
    // The behaviour log keeps thirteen months; see src/events.ts.
    try {
      console.log(`[events] ${await pruneEvents()} rows older than 13 months removed`);
    } catch (error) {
      console.error(`[events] ${describe(error)}`);
    }
  }

  // Which of the posts we link to Facebook still serves. Deliberately OUTSIDE
  // the daily gate: no post is checked more than once a day, but one batch of
  // 80 a day would never drain a queue of ~875 — spreading the same day's work
  // over 16 small batches is what keeps each one two minutes long instead of
  // half an hour.
  // It rides the ingest cron rather than taking a schedule of its own, because
  // Railway's per-service cron config is the one thing in this project that has
  // silently applied nothing — and 16 cycles already spread the batches out
  // better than a cron would. Isolated like the blocks above: a checker that
  // cannot reach Facebook is no reason to fail a run that stored posts.
  try {
    const links = await checkLinks();
    console.log(
      `[links] ${links.probed} probed · ${links.deleted} deleted · ` +
        `${links.live} live · ${links.unknown} unknown` +
        (links.aborted ? " · ABORTED, nothing written" : ""),
    );
  } catch (error) {
    console.error(`[links] ${describe(error)}`);
  }

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `\n[done] ${elapsed}s · ${totalNew} new posts · ${storedImages} images · ` +
      `${ok} extracted · ${failed} failed` +
      (groupsResting > 0 ? ` · ${groupsResting} grupper hviler` : ""),
  );

  // Every extraction failing while posts arrived means the model or its
  // credentials are broken; the run is recorded as failed and exits red so
  // Railway surfaces it.
  const extractionBroken = failed > 0 && ok === 0 && totalNew > 0;
  try {
    await recordIngestRun({
      startedAt: new Date(startedAt),
      ok: !extractionBroken,
      fetched: totalFetched,
      newPosts: totalNew,
      images: storedImages,
      extracted: ok,
      extractFailed: failed,
      groupsOk,
      groupsFailed,
      error: extractionBroken ? "al udtrækning fejlede" : undefined,
    });
  } catch (error) {
    console.error(`[runs] ${describe(error)}`);
  }

  if (extractionBroken) process.exit(1);
}

// Guarded like every other job entry point (see notify.ts): without it, so
// much as importing this module — a unit test, a script reaching for one
// helper — starts a real Apify cycle and pays for it.
if (import.meta.main) {
  const runStartedAt = new Date();
  try {
    await main(runStartedAt);
  } catch (error) {
    // The failure itself must land in the run log — a crash the admin page
    // cannot see is a night silently lost.
    console.error(`[ingest] ${describe(error)}`);
    try {
      await recordIngestRun({
        startedAt: runStartedAt,
        ok: false,
        fetched: 0,
        newPosts: 0,
        images: 0,
        extracted: 0,
        extractFailed: 0,
        groupsOk: 0,
        groupsFailed: 0,
        error: describe(error).slice(0, 500),
      });
    } catch {
      // the database being the thing that is down is the one unloggable case
    }
    process.exit(1);
  }
  process.exit(0);
}
