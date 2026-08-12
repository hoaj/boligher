import { ApifyClient } from "apify-client";
import { ACTOR_ID, GROUP_URLS, RESULTS_LIMIT } from "../config";
import { migrate } from "../db/pg";
import { assertBucketConfig, pruneStaleImages, purgeBlockedPosts, storePostImages } from "../images";
import { describe, mapLimit } from "../runner";
import { extractPending } from "../extract-listings";
import { collectUsage } from "../usage";
import { runNotify } from "./notify";
import {
  beginIngestRun,
  clusterListings,
  postsNeedingImages,
  getWatermark,
  recordGroupRun,
  recordIngestRun,
  setWatermark,
  upsertPosts,
} from "../store";
import type { FacebookGroupPost } from "../types";

/**
 * Facebook's feed order is not strictly chronological and a post can surface
 * late, so each run re-asks for a window that overlaps what we already have.
 * A duplicate costs nothing (it loses on the primary key); a missed post costs
 * a whole day.
 */
const OVERLAP_HOURS = 6;

/** First run for a group has no watermark — how far back to reach. */
const COLD_START = "14 days";

/**
 * Concurrent Apify runs. The account allows 16384 MB of actor memory and each
 * run asks for 4096 MB, so a fifth simultaneous launch is rejected outright —
 * which is how two groups silently went unfetched every night once GROUP_URLS
 * grew past four. Raise only together with the Apify plan.
 */
const FETCH_CONCURRENCY = 4;

function sinceFor(watermark: Date | null): string {
  if (!watermark) return COLD_START;
  const from = new Date(watermark.getTime() - OVERLAP_HOURS * 3600_000);
  return from.toISOString();
}

async function fetchGroup(client: ApifyClient, groupUrl: string): Promise<FacebookGroupPost[]> {
  const watermark = await getWatermark(groupUrl);
  const since = sinceFor(watermark);
  console.log(`[fetch] ${groupUrl}\n        since ${since}${watermark ? "" : " (cold start)"}`);

  const run = await client.actor(ACTOR_ID).call({
    startUrls: [{ url: groupUrl }],
    resultsLimit: RESULTS_LIMIT,
    viewOption: "CHRONOLOGICAL",
    onlyPostsNewerThan: since,
  });

  if (run.status !== "SUCCEEDED") {
    throw new Error(`Apify run ${run.id} ended ${run.status}`);
  }

  const { items } = await client.dataset<FacebookGroupPost>(run.defaultDatasetId).listItems();
  console.log(`[fetch] ${items.length} posts returned`);
  return items;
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
  await mapLimit(GROUP_URLS, FETCH_CONCURRENCY, async (groupUrl) => {
    try {
      const posts = await fetchGroup(client, groupUrl);
      const stats = await upsertPosts(posts);
      totalNew += stats.inserted;
      totalFetched += posts.length;
      console.log(
        `[store] ${stats.inserted} new, ${stats.alreadyKnown} known, ` +
          `${stats.duplicateListings} duplicate listings, ${stats.skipped} skipped`,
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

  // Agent digests and stale-listing warnings, right after extraction so the
  // night's new listings go out while they are hours old. Isolated like the
  // usage block below: Resend being down is not a reason to fail an ingest
  // that already stored posts.
  try {
    const notify = await runNotify();
    console.log(
      `[notify] ${notify.digests} digests, ${notify.warnings} stale warnings` +
        (notify.failed ? `, ${notify.failed} failed` : ""),
    );
  } catch (error) {
    console.error(`[notify] ${describe(error)}`);
  }

  // The nightly cost reading for /forbrug. After extraction so the night's own
  // spend is in the numbers; isolated because a billing API being down is not
  // a reason to fail an ingest that already stored posts.
  try {
    const { errors } = await collectUsage();
    const failedProviders = errors.map((e) => e.provider).join(", ");
    console.log(`[usage] reading stored${failedProviders ? ` (${failedProviders} failed)` : ""}`);
  } catch (error) {
    console.error(`[usage] ${describe(error)}`);
  }

  // Retention: drop photos of listings the default view no longer shows.
  // Isolated like usage — a failed cleanup is not a reason to fail an ingest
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

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `\n[done] ${elapsed}s · ${totalNew} new posts · ${storedImages} images · ` +
      `${ok} extracted · ${failed} failed`,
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
