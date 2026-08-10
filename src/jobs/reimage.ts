import { migrate } from "../db/pg";
import { reimageStoredPosts } from "../images";

/**
 * Upgrade already-stored photos to the CDN's full-size render while their
 * signed URLs still work — about 4.5 days from scrape. Idempotent: a photo
 * already at full size hashes identically and is left alone, so re-running
 * costs bandwidth but no writes.
 */
await migrate();

const stats = await reimageStoredPosts();
console.log(
  `${stats.posts} posts · ${stats.upgraded} upgraded · ${stats.kept} already full size · ` +
    `${stats.expired} expired links · ${stats.thumbed} renditions · ${stats.failed} failed`,
);
process.exit(0);
