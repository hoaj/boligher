import { readdirSync } from "node:fs";
import { migrate } from "../db/pg";
import { storePostImages } from "../images";
import { mapLimit } from "../runner";
import { clusterListings, upsertPosts } from "../store";
import type { FacebookGroupPost } from "../types";

/**
 * Load the already-purchased Apify dumps in data/ into Postgres, so the
 * pipeline can be exercised end to end without paying for another scrape.
 * Idempotent — re-running costs nothing.
 */
await migrate();

const files = readdirSync("data").filter((f) => f.startsWith("posts-") && f.endsWith(".json")).sort();
if (files.length === 0) {
  console.error("No data/posts-*.json found.");
  process.exit(1);
}

const all: FacebookGroupPost[] = [];
for (const file of files) {
  const posts: FacebookGroupPost[] = await Bun.file(`data/${file}`).json();
  const stats = await upsertPosts(posts);
  all.push(...posts);
  console.log(
    `${file}: ${stats.seen} seen, ${stats.inserted} new, ${stats.alreadyKnown} known, ` +
      `${stats.duplicateListings} duplicate listings, ${stats.skipped} skipped`,
  );
}

const { posts, groups } = await clusterListings();
console.log(`clustered ${posts} posts into ${groups} listings`);

if (process.env.S3_ACCESS_KEY_ID) {
  let stored = 0;
  await mapLimit(all, 4, async (post) => {
    if (!post.legacyId) return;
    try {
      stored += await storePostImages(post.legacyId, post);
    } catch (error) {
      console.error(`  image ${post.legacyId}: ${error instanceof Error ? error.message : error}`);
    }
  });
  console.log(`stored ${stored} images`);
} else {
  console.log("skipping images (no S3 credentials in env)");
}

process.exit(0);
