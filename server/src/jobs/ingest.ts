import { GROUP_URLS } from "../config";
import { migrate } from "../db/pg";
import { readGroup, type Reading } from "../facebook-groups";
import { FEEDS, readFeed, syncFeed } from "../landlord-feeds";
import { assertBucketConfig, pruneStaleImages, purgeBlockedPosts, storePostImages } from "../images";
import { describe, mapLimit } from "../runner";
import { extractPending } from "../extract-listings";
import { pruneEvents } from "../events-db";
import { collectUsage } from "../usage";
import { checkLinks } from "./checklinks";
import { runNotify } from "./notify";
import { geocodePending } from "../geocode";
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
 * The one cycle a day that also mails, reads cost and prunes photos.
 *
 * Bound to the worker cron, today `0 * * * *` UTC: this hour MUST be one the
 * cron actually fires in, and 07 is the day window's first slot — the morning mail
 * goes out at 09:00 Danish in summer, 08:00 in winter, because Railway's cron is
 * UTC and does not follow summer time. Move the window without moving this
 * number and the gate never opens: no agent digests, no image prune, and not one
 * error anywhere. The cost reading is not on the gate any more, so /forbrug is
 * the one thing that keeps working. See CADENCE.md.
 */
const DAILY_JOBS_UTC_HOUR = 7;

/**
 * The hours (UTC) that also mail agent digests and check links: 07-22, the
 * window the cron fired in until 2026-12-07. The cron now fires every hour, so
 * the facebook-groups CLI reads the groups through the night too: until CLI
 * 0.2.0 it saw only the 7-16 newest posts of a group, and a nine-hour pause
 * lost the busiest group's night every morning. The mail and the link check keep their day: no
 * digest lands at three in the morning (the night's matches go out at 07), and
 * Facebook sees no more link probes from Railway's address than before.
 */
export function inDayWindow(hour: number): boolean {
  return hour >= DAILY_JOBS_UTC_HOUR && hour <= 22;
}

/**
 * Groups read at once: one. Each reading is a Chrome through the residential
 * proxy, which bills by the gigabyte, and the CLI keeps Facebook's scripts in a
 * disk cache that the first reading of a cycle fills and the rest reuse: in
 * turn, a cycle cost 13.7 MB through the proxy (measured 2026-12-06), where four
 * at once would load four cold caches. It also spares the container four
 * Chromes. Ten groups in turn take about three and a half minutes.
 */
const FETCH_CONCURRENCY = 1;

/**
 * How long a group that keeps coming back empty may rest before it is read
 * again. Every reading costs proxy traffic, about 0.5-0.9 MB, and the quiet
 * groups have nothing new in most hours, the night above all. Resting them is
 * safe because they are quiet: a reading goes back to the watermark (at most 100 posts), and a
 * group that rests four hours has written far fewer than that.
 *
 * The streak is read from ingest_group_runs, newest first: consecutive ok
 * runs that returned no post in the window (until 2026-12-08 only Apify's
 * empty-run markers counted, which the CLI never returns). Any run with a post
 * resets it, a failed run neither counts nor resets (an error says nothing
 * about whether the group was empty), and a skipped cycle writes no row, so
 * the streak stands until a real run settles the question. The watermark is
 * untouched by a skip: the next real run's window still opens at watermark +
 * 1s, and the GAP warning says if the rest was too long.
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
    if (run.fetched === 0) streak++;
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

/** sinceFor() as a time: a cold start reaches back COLD_START from `now`. */
export function windowStart(state: IngestState, now: Date): number {
  const since = sinceFor(state);
  return since === COLD_START ? now.getTime() - 14 * 24 * 3600_000 : Date.parse(since);
}

/**
 * The posts of one reading that fall inside this run's window. The CLI reads
 * back to the window's start (--since) and says whether it got there, so `gap`
 * says the reading stopped short of the watermark (at its post cap, or
 * Facebook stopped answering): the posts between were never seen.
 */
export function inWindow(
  read: Reading,
  state: IngestState,
  now: Date,
): { posts: FacebookGroupPost[]; gap: boolean } {
  const start = windowStart(state, now);
  const posts = read.posts.filter((p) => p.time !== null && p.time !== undefined && Date.parse(p.time) >= start);
  const gap = state.lastPostAt !== null && read.reachedSince === false;
  return { posts, gap };
}

async function fetchGroup(
  groupUrl: string,
  now: Date,
): Promise<{ posts: FacebookGroupPost[]; markers: number }> {
  const state = await getWatermark(groupUrl);
  console.log(
    `[fetch] ${groupUrl}\n        since ${new Date(windowStart(state, now)).toISOString()}${state.lastPostAt ? "" : " (cold start)"}`,
  );
  // One millisecond earlier, as the CLI keeps posts strictly after --since and the window includes its start.
  const read = await readGroup(groupUrl, new Date(windowStart(state, now) - 1));
  const { posts, gap } = inWindow(read, state, now);
  // The one place posts are lost for good: when a reading stops short of the
  // watermark (over 100 posts since it, or Facebook stopped answering the pages
  // past the wall twice), the watermark still advances to the newest post. Without this line a gap looks exactly like a busy run.
  if (gap) {
    console.warn(`[fetch] ${groupUrl} GAP — the reading did not reach back to the watermark; posts in between were not seen`);
  }
  console.log(`[fetch] ${posts.length} posts in the window, of ${read.posts.length} read`);
  // The CLI returns no empty-run markers: those were Apify's billed placeholder.
  return { posts, markers: 0 };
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

  // Without the proxy every reading leaves from Railway's datacenter address,
  // which Facebook answers with its sign-in wall: fail the run loudly instead.
  if (!process.env.SITE_CLI_PROXY) throw new Error("Missing SITE_CLI_PROXY");
  assertBucketConfig();

  let totalNew = 0;
  let totalFetched = 0;
  const freshPosts: FacebookGroupPost[] = [];
  let groupsOk = 0;
  let groupsFailed = 0;

  // Each group has its own watermark and its own failure handling, so they are
  // independent; FETCH_CONCURRENCY says why they are still read one at a time.
  let groupsResting = 0;
  await mapLimit(GROUP_URLS, FETCH_CONCURRENCY, async (groupUrl) => {
    try {
      const { skip, streak } = backoffDecision(await recentGroupRuns(groupUrl, 10), runStarted);
      if (skip) {
        console.log(`[fetch] ${groupUrl}\n        resting — ${streak} tomme kørsler i træk`);
        groupsResting += 1;
        return;
      }
      const { posts, markers } = await fetchGroup(groupUrl, runStarted);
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

  // Landlords' own lists (src/landlord-feeds.ts): one plain request each, no
  // proxy, no model. Each is isolated like a group: a landlord's site being
  // down must not fail a run that stored posts, and a failed reading changes
  // nothing — the sync only runs on a full list. A new home's photo is fetched
  // here; the URLs do not expire, but the bucket is what the cards read.
  for (const feed of FEEDS) {
    try {
      const stats = await syncFeed(feed, await readFeed(feed));
      console.log(
        `[feed] ${feed.source}: ${stats.listed} in the metro area, ${stats.added} new, ${stats.updated} changed, ${stats.removed} gone`,
      );
      const needImages = await postsNeedingImages(stats.touched.map((t) => t.id));
      for (const { id, imageUrl } of stats.touched) {
        if (!imageUrl || !needImages.has(id)) continue;
        try {
          await storePostImages(id, { attachments: [{ image: { uri: imageUrl } }] } as unknown as FacebookGroupPost);
        } catch (error) {
          console.error(`[feed] ${id} image: ${describe(error)}`);
        }
      }
    } catch (error) {
      console.error(`[feed] ${describe(error)}`);
    }
  }

  // Before clustering, images and extraction: a purged post must never cost a
  // download or a model call. Not a reason to fail a run that stored posts.
  try {
    const purged = await purgeBlockedPosts();
    if (purged.posts > 0) console.log(`[purge] ${purged.posts} blocked link posts, ${purged.images} images`);
  } catch (error) {
    console.error(`[purge] ${describe(error)}`);
  }

  // Images are fetched before extraction because the CDN URLs expire in days;
  // an extraction failure can be retried tomorrow, a missed image cannot.
  // And before clustering, which compares the photos of one author's posts.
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

  const { groups } = await clusterListings();
  console.log(`[cluster] ${groups} distinct listings`);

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
  const hour = runStarted.getUTCHours();
  if (inDayWindow(hour)) try {
    const notify = await runNotify();
    console.log(
      `[notify] ${notify.digests} digests` +
        (notify.failed ? `, ${notify.failed} failed` : ""),
    );
  } catch (error) {
    console.error(`[notify] ${describe(error)}`);
  }

  // Coordinates for the rent map's kvarterer (/lejekort), after the digests so
  // up to two minutes of polite Nominatim calls never hold a mail back.
  // Isolated like the blocks above: a geocoder being down only leaves a few
  // listings out of the kvarter figures until the next cycle.
  try {
    const geo = await geocodePending();
    if (geo.looked || geo.left) console.log(`[geocode] ${geo.found} of ${geo.looked} found, ${geo.left} left`);
  } catch (error) {
    console.error(`[geocode] ${describe(error)}`);
  }

  // Housekeeping that belongs to the day, not to the cycle. The cron fires
  // every hour and exactly one of those slots is hour 07 UTC, so the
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
  // cannot reach Facebook is no reason to fail a run that stored posts. Only in
  // the day window (inDayWindow), so the night adds no probes.
  if (inDayWindow(hour)) try {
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
// helper — starts a real cycle.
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
