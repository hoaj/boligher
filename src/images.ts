import { S3Client } from "bun";
import { BLOCKED_DOMAINS, FRESH_DAYS } from "./config";
import { sql } from "./db/pg";
import { linksToBlockedDomain } from "./dedup";
import { describe, mapLimit, sha256Hex } from "./runner";
import type { FacebookGroupPost } from "./types";

/** Enough to show a room; a 30-photo album is someone dumping their camera roll.
 * Exported: landlord uploads share both caps with the scrape pipeline. */
export const MAX_IMAGES_PER_POST = 6;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10_000;
const DOWNLOAD_CONCURRENCY = 4;

let cached: S3Client | null = null;

/**
 * Built on first use rather than at import time. The web service imports this
 * module for `getImage` and has credentials; a local script may import it with
 * none, and crashing on import would take the whole script with it.
 */
function s3(): S3Client {
  if (cached) return cached;

  const endpoint = process.env.S3_ENDPOINT;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  const bucket = process.env.S3_BUCKET;
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error(
      "Missing bucket config: set S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_BUCKET.",
    );
  }

  cached = new S3Client({ endpoint, accessKeyId, secretAccessKey, bucket, region: process.env.S3_REGION });
  return cached;
}

/**
 * Facebook serves avatars from the `-1` photo types (`t1.6435-1`,
 * `t39.30808-1`) and marks the profile crop with `cp0_` in `stp`; listing
 * photos come from `t39.30808-6` and video thumbnails from `t15.5256-10`.
 * Without this filter every post gains a 50x50 headshot as its first image.
 */
const AVATAR_PATTERNS = [/\/t\d+(?:\.\d+)*-1\//, /[?&]stp=[^&]*cp0/, /\/[sp]\d{2}x\d{2}\//];

/** Read a nested string, tolerating the actor's inconsistent attachment shapes. */
function stringAt(node: unknown, ...path: string[]): string | null {
  let cursor: unknown = node;
  for (const key of path) {
    if (!cursor || typeof cursor !== "object") return null;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return typeof cursor === "string" && cursor.length > 0 ? cursor : null;
}

function isUsableImageUrl(candidate: string): boolean {
  // A video attachment carries its DASH manifest as a plain string field, and
  // one bad field name away it looks exactly like a URL slot.
  if (candidate.trimStart().startsWith("<?xml")) return false;
  if (!/^https?:\/\//i.test(candidate)) return false;
  return !AVATAR_PATTERNS.some((pattern) => pattern.test(candidate));
}

/**
 * The best image URL on one attachment. A Photo's `image.uri` is the full-size
 * render, but a Video's `image.uri` is a letterboxed 296x100 strip — for those
 * the poster lives on `thumbnailImage`, so the order flips.
 */
function pickImageUrl(node: unknown): string | null {
  const isVideo = stringAt(node, "__typename") === "Video" || stringAt(node, "thumbnailImage", "uri") !== null;

  const candidates = isVideo
    ? [
        stringAt(node, "thumbnailImage", "uri"),
        stringAt(node, "preferred_thumbnail", "image", "uri"),
        stringAt(node, "thumbnail"),
        stringAt(node, "thumbnail", "uri"),
      ]
    : [
        stringAt(node, "image", "uri"),
        stringAt(node, "thumbnail"),
        stringAt(node, "thumbnail", "uri"),
        stringAt(node, "thumbnailImage", "uri"),
      ];

  return candidates.find((candidate): candidate is string => candidate !== null && isUsableImageUrl(candidate)) ?? null;
}

function attachmentsOf(node: unknown): unknown[] {
  if (!node || typeof node !== "object") return [];
  const attachments = (node as Record<string, unknown>).attachments;
  return Array.isArray(attachments) ? attachments : [];
}

/**
 * The CDN path is stable for a given photo while the query string carries a
 * fresh signature every scrape, so two attachments pointing at the same file
 * collapse here instead of costing a second download.
 */
function dedupeKey(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * Photo URLs for a post, best-first, capped. A reshare has no attachments of
 * its own — the album hangs off `sharedPost`, so both lists are walked.
 */
export function imageUrlsFrom(post: FacebookGroupPost): string[] {
  const nodes = [...attachmentsOf(post), ...attachmentsOf(post.sharedPost)];
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    const url = pickImageUrl(node);
    if (!url) continue;

    const key = dedupeKey(url);
    if (seen.has(key)) continue;
    seen.add(key);

    urls.push(url);
    if (urls.length >= MAX_IMAGES_PER_POST) break;
  }

  return urls;
}

export interface DownloadedImage {
  bytes: Uint8Array;
  contentType: string;
  ext: string;
}

function startsWith(bytes: Uint8Array, offset: number, ascii: string): boolean {
  for (let index = 0; index < ascii.length; index++) {
    if (bytes[offset + index] !== ascii.charCodeAt(index)) return false;
  }
  return true;
}

/** Content type from the bytes themselves, since the CDN's header is a claim, not a fact.
 * Exported: landlord uploads get the same sniff — a browser's part header is no more trustworthy. */
export function detectFormat(bytes: Uint8Array): { contentType: string; ext: string } | null {
  if (bytes.byteLength < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: "image/jpeg", ext: "jpg" };
  if (bytes[0] === 0x89 && startsWith(bytes, 1, "PNG")) return { contentType: "image/png", ext: "png" };
  if (startsWith(bytes, 0, "RIFF") && startsWith(bytes, 8, "WEBP")) return { contentType: "image/webp", ext: "webp" };
  if (startsWith(bytes, 0, "GIF8")) return { contentType: "image/gif", ext: "gif" };
  return null;
}

/**
 * Read a body to bytes, abandoning it the moment it outgrows the cap. The cap
 * has to hold while reading rather than after: `content-length` is optional and
 * the CDN often omits it, and buffering first would mean up to sixteen
 * unbounded bodies live at once — four downloads per post, four posts at a time.
 */
async function readCapped(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    total += value.byteLength;
    if (total > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error(`over ${MAX_IMAGE_BYTES} bytes`);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * The scraper's CDN URLs carry two size fields: `cstp=mx…` names the largest
 * render the CDN holds and `ctp=s…` the small one this URL actually asks for —
 * typically 590px against a 1500px original. `ctp` sits outside the `oh=`
 * signature, and a URL without it serves the `cstp` maximum, so dropping it
 * upgrades the download for free. Asking for a size above the maximum is a
 * 400, so never invent one.
 */
function fullSizeUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!parsed.searchParams.has("ctp") || !parsed.searchParams.has("cstp")) return null;
    parsed.searchParams.delete("ctp");
    return parsed.toString();
  } catch {
    return null;
  }
}

async function download(url: string): Promise<DownloadedImage> {
  const upgraded = fullSizeUrl(url);
  if (upgraded !== null) {
    try {
      return await fetchImage(upgraded);
    } catch {
      // The no-ctp form is observed CDN behaviour, not documented; if it stops
      // working — or the original outgrows the byte cap — the small render is
      // still better than no photo.
    }
  }
  return fetchImage(url);
}

async function fetchImage(url: string): Promise<DownloadedImage> {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const header = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!header.startsWith("image/")) throw new Error(`content-type ${header || "missing"}`);

  // A missing header is an unknown length, not a zero one, so it must not be
  // compared: `Number(null)` is 0 and would clear every cap it is tested against.
  const lengthHeader = response.headers.get("content-length");
  const declared = lengthHeader === null ? Number.NaN : Number(lengthHeader);
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) throw new Error(`${declared} bytes declared`);

  if (!response.body) throw new Error("no response body");
  const bytes = await readCapped(response.body);

  const format = detectFormat(bytes);
  // An expired link can still answer 200 with an error page labelled image/jpeg,
  // so the header alone would let junk into the bucket.
  if (!format) throw new Error("bytes are not a JPEG, PNG, WebP or GIF");

  return { bytes, ...format };
}

/**
 * The card grid and the detail page's thumbnail strip render at ~320 CSS
 * pixels, where the full-size original spends 5-7x the bytes a screen can
 * resolve. 640px covers that at 2x density; the original stays untouched for
 * the detail page's lead image.
 */
const THUMB_WIDTH = 640;
const THUMB_QUALITY = 75;

/**
 * A crafted small file can decode to gigapixels; capping what sharp will
 * inflate makes a pixel bomb throw (degrading to "no thumbnail") instead of
 * eating the container's memory. Matters since landlords upload directly;
 * scraped Facebook photos never approach 30 MP.
 */
const LIMIT_INPUT_PIXELS = 30_000_000;

/**
 * Loaded on demand: the web service imports this module for `getImage` alone
 * and never resizes, so a native module failing to load in that container must
 * not take the site down with it.
 */
let sharpModule: typeof import("sharp").default | null = null;
async function loadSharp(): Promise<typeof import("sharp").default> {
  if (!sharpModule) sharpModule = (await import("sharp")).default;
  return sharpModule;
}

interface Rendition {
  width: number | null;
  height: number | null;
  thumbHash: string | null;
  thumbKey: string | null;
  thumbBytes: Uint8Array | null;
}

/**
 * Displayed dimensions plus a WebP card rendition, content-addressed under its
 * own hash so `/img/<hash>` serves it unchanged and the immutable cache header
 * stays honest — changed settings mean a new hash, never new bytes behind an
 * old URL. GIFs keep their dimensions but get no rendition: resizing animation
 * frames isn't worth it for a format housing posts practically never use. Any
 * failure here degrades to "no thumbnail", never to a lost original.
 */
async function renditionOf(bytes: Uint8Array, contentType: string): Promise<Rendition> {
  const none: Rendition = { width: null, height: null, thumbHash: null, thumbKey: null, thumbBytes: null };
  try {
    const sharp = await loadSharp();
    const meta = await sharp(bytes, { limitInputPixels: LIMIT_INPUT_PIXELS }).metadata();
    // EXIF orientations 5-8 rotate 90 degrees, so the displayed axes swap.
    const swapped = (meta.orientation ?? 1) >= 5;
    const width = (swapped ? meta.height : meta.width) ?? null;
    const height = (swapped ? meta.width : meta.height) ?? null;
    if (contentType === "image/gif") return { ...none, width, height };

    // rotate() bakes the EXIF orientation in — without it the rendition drops
    // the tag and every phone photo taken upright comes out sideways.
    const thumbBytes = await sharp(bytes, { limitInputPixels: LIMIT_INPUT_PIXELS })
      .rotate()
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: THUMB_QUALITY })
      .toBuffer();
    const thumbHash = sha256Hex(thumbBytes);
    return { width, height, thumbHash, thumbKey: `img/${thumbHash}.webp`, thumbBytes };
  } catch (error) {
    console.warn(`  rendition failed: ${describe(error)}`);
    return none;
  }
}

/**
 * Write one downloaded image — original object, rendition object, then the
 * row, so a row never points at a key that isn't there. Returns the content
 * hash and how many rows were inserted: zero rows means this post already has
 * these bytes. Bytes stored under another post get a row of their own that
 * points at the same objects — a building's one photo shown on every home in
 * it. The hash is handed back so the upload route need not sha256 the same
 * bytes a second time. Exported: landlord uploads reuse the exact same write
 * path.
 */
export async function putImage(
  legacyId: string,
  position: number,
  image: DownloadedImage,
): Promise<{ rows: number; hash: string }> {
  const hash = sha256Hex(image.bytes);

  const known = (await sql`SELECT legacy_id FROM images WHERE hash = ${hash}`) as Array<{ legacy_id: string }>;
  if (known.some((row) => row.legacy_id === legacyId)) return { rows: 0, hash };
  if (known.length > 0) {
    const shared = (await sql`
      INSERT INTO images (hash, legacy_id, position, key, content_type, bytes, width, height, thumb_hash, thumb_key)
      SELECT hash, ${legacyId}, ${position}, key, content_type, bytes, width, height, thumb_hash, thumb_key
      FROM images WHERE hash = ${hash} LIMIT 1
      ON CONFLICT (hash, legacy_id) DO NOTHING
      RETURNING hash`) as unknown[];
    return { rows: shared.length, hash };
  }

  const rendition = await renditionOf(image.bytes, image.contentType);
  const key = `img/${hash}.${image.ext}`;
  await s3().file(key).write(image.bytes, { type: image.contentType });
  if (rendition.thumbKey && rendition.thumbBytes) {
    await s3().file(rendition.thumbKey).write(rendition.thumbBytes, { type: "image/webp" });
  }

  const inserted = (await sql`
    INSERT INTO images (hash, legacy_id, position, key, content_type, bytes, width, height, thumb_hash, thumb_key)
    VALUES (${hash}, ${legacyId}, ${position}, ${key}, ${image.contentType}, ${image.bytes.byteLength},
            ${rendition.width}, ${rendition.height}, ${rendition.thumbHash}, ${rendition.thumbKey})
    ON CONFLICT (hash, legacy_id) DO NOTHING
    RETURNING hash`) as unknown[];

  return { rows: inserted.length, hash };
}

/**
 * Ingest calls this before spending anything on Apify: a run without bucket
 * config still exits 0, but every photo it should have archived expires with
 * its CDN link a few days later, unrecoverable.
 */
export function assertBucketConfig(): void {
  s3();
}

async function storeOne(legacyId: string, url: string, position: number): Promise<number> {
  const image = await download(url);
  return (await putImage(legacyId, position, image)).rows;
}

/**
 * Download, verify and archive a post's photos while the CDN links still work —
 * they carry a hex expiry in `oe=` that is under five days out.
 *
 * Returns how many rows were written. Because the key is the sha256 of the
 * bytes, a photo already stored under another post is not written again: the
 * post gets a row pointing at the same object.
 */
export async function storePostImages(legacyId: string, post: FacebookGroupPost): Promise<number> {
  const urls = imageUrlsFrom(post);
  if (urls.length === 0) return 0;

  // Ingest hands us every scraped post, including the photo-only ones upsertPosts
  // dropped for having no resolvable text. Without a parent row the INSERT below
  // dies on images_legacy_id_fkey — but only after the download and the bucket
  // write, leaving an object nothing references and re-paying the bandwidth every run.
  const parent = (await sql`SELECT 1 FROM posts WHERE legacy_id = ${legacyId}`) as unknown[];
  if (parent.length === 0) return 0;

  const stored = await mapLimit(urls, DOWNLOAD_CONCURRENCY, async (url, index) => {
    try {
      return await storeOne(legacyId, url, index);
    } catch (error) {
      // One dead link must not cost us the other five photos, or the post.
      console.warn(`  image ${index} of post ${legacyId} failed: ${describe(error)}`);
      return 0;
    }
  });

  return stored.reduce((total, count) => total + count, 0);
}

/** `oe=` is a hex unix expiry; a link past it answers an error page, not bytes. */
function urlExpired(url: string): boolean {
  try {
    const oe = new URL(url).searchParams.get("oe");
    if (!oe) return false;
    const expiry = Number.parseInt(oe, 16);
    return Number.isFinite(expiry) && expiry * 1000 < Date.now();
  } catch {
    return true;
  }
}

interface ReimageStats {
  posts: number;
  upgraded: number;
  kept: number;
  expired: number;
  thumbed: number;
  failed: number;
}

/**
 * Bring stored photos to their best form, in two passes.
 *
 * First: re-download at full size while the signed URLs still work. Ingest
 * only fetches images for posts that have none (`postsNeedingImages`), so
 * photos stored before the `ctp` upgrade in `download` would stay at 590px
 * forever. Each row whose full-size bytes hash differently is swapped — row
 * first, then the orphaned objects, so nothing ever references a missing key.
 *
 * Second: generate the card rendition for rows that lack one, from our own
 * stored originals — no CDN expiry applies, so this pass can be re-run for
 * the whole corpus at any time.
 */
export async function reimageStoredPosts(): Promise<ReimageStats> {
  const posts = (await sql`
    SELECT p.legacy_id, p.raw
    FROM posts p
    WHERE EXISTS (SELECT 1 FROM images i WHERE i.legacy_id = p.legacy_id)
    ORDER BY p.legacy_id
  `) as Array<{ legacy_id: string; raw: FacebookGroupPost }>;

  const stats: ReimageStats = { posts: posts.length, upgraded: 0, kept: 0, expired: 0, thumbed: 0, failed: 0 };

  // Images within a post go one at a time, posts DOWNLOAD_CONCURRENCY at a
  // time — the same ceiling as ingest without nesting two limits.
  await mapLimit(posts, DOWNLOAD_CONCURRENCY, async ({ legacy_id: legacyId, raw }) => {
    const rows = (await sql`
      SELECT hash, position, key, thumb_key FROM images WHERE legacy_id = ${legacyId}
    `) as Array<{ hash: string; position: number; key: string; thumb_key: string | null }>;

    for (const [position, url] of imageUrlsFrom(raw).entries()) {
      if (urlExpired(url)) {
        stats.expired++;
        continue;
      }

      try {
        const image = await download(url);
        const hash = sha256Hex(image.bytes);
        const replaced = rows.filter((row) => row.position === position && row.hash !== hash);
        const { rows: inserted } = await putImage(legacyId, position, image);
        if (replaced.length === 0 && inserted === 0) {
          stats.kept++;
          continue;
        }

        for (const old of replaced) {
          await sql`DELETE FROM images WHERE hash = ${old.hash} AND legacy_id = ${legacyId}`;
          // An object is only orphaned if no surviving row still points at it.
          const shared = (await sql`SELECT 1 FROM images WHERE hash = ${old.hash}`) as unknown[];
          if (shared.length === 0) await s3().file(old.key).delete();
          if (old.thumb_key) {
            const sharedThumb = (await sql`SELECT 1 FROM images WHERE thumb_key = ${old.thumb_key}`) as unknown[];
            if (sharedThumb.length === 0) await s3().file(old.thumb_key).delete();
          }
        }

        stats.upgraded += Math.max(replaced.length, inserted);
      } catch (error) {
        stats.failed++;
        console.warn(`  image ${position} of post ${legacyId}: ${describe(error)}`);
      }
    }
  });

  // GIFs never get a rendition, so gate on them having measured dimensions
  // instead — otherwise every run re-reads the same objects for nothing.
  const missing = (await sql`
    SELECT hash, key, content_type FROM images
    WHERE (thumb_key IS NULL AND content_type <> 'image/gif') OR width IS NULL
  `) as Array<{ hash: string; key: string; content_type: string }>;

  await mapLimit(missing, DOWNLOAD_CONCURRENCY, async (row) => {
    try {
      const bytes = new Uint8Array(await s3().file(row.key).arrayBuffer());
      const rendition = await renditionOf(bytes, row.content_type);
      if (rendition.thumbKey && rendition.thumbBytes) {
        await s3().file(rendition.thumbKey).write(rendition.thumbBytes, { type: "image/webp" });
      }
      await sql`
        UPDATE images SET
          width      = COALESCE(${rendition.width}, width),
          height     = COALESCE(${rendition.height}, height),
          thumb_hash = COALESCE(${rendition.thumbHash}, thumb_hash),
          thumb_key  = COALESCE(${rendition.thumbKey}, thumb_key)
        WHERE hash = ${row.hash}`;
      if (rendition.thumbHash || rendition.width) stats.thumbed++;
    } catch (error) {
      stats.failed++;
      console.warn(`  rendition for ${row.key}: ${describe(error)}`);
    }
  });

  return stats;
}

/**
 * Look up a stored image by content hash. Null when no row claims that hash.
 *
 * The handle is returned unread so the caller can hand it straight to
 * `Response`, which streams it: a results page pulls up to 200 of these, and
 * reading each one into the heap first put dozens of full-size photos in memory
 * before a byte reached the client. The cost is that an object missing from the
 * bucket can no longer be reported here — the row looks fine, and the failure
 * surfaces once the body starts streaming.
 */
export async function getImage(hash: string): Promise<{ body: Bun.S3File; contentType: string } | null> {
  // The hash reaches us straight off a URL path; reject anything that isn't one.
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;

  // A hash names either an original or a card rendition; renditions are
  // always WebP, so the row's content_type only describes the original.
  const rows = (await sql`
    SELECT key, content_type FROM images WHERE hash = ${hash}
    UNION ALL
    SELECT thumb_key AS key, 'image/webp' AS content_type FROM images
    WHERE thumb_hash = ${hash} AND thumb_key IS NOT NULL
    LIMIT 1`) as Array<{ key: string; content_type: string }>;
  const row = rows[0];
  if (!row) return null;

  return { body: s3().file(row.key), contentType: row.content_type };
}

export interface PruneStats {
  images: number;
  bytes: number;
  thumbs: number;
  orphans: number;
  failed: number;
}

/**
 * Delete the photos of SCRAPED listings the default view no longer shows:
 * clusters with no post in FRESH_DAYS. A landlord's own listing is exempt here
 * exactly as it is in isFresh(), and the two must stay in step — see the
 * source gate in the statement below. The predicate mirrors the web's — the
 * cluster's newest copy, never the owning post's own age — because a bump
 * restarts the visibility clock and must keep the older copies' photos with
 * it. Photo-only posts that never joined a cluster gate on their own age; no
 * card can reach their images either way.
 *
 * Once the CDN links have expired an original cannot come back, so this is
 * the pipeline's one deliberately destructive step. A bumped listing regains
 * photos anyway: the bump is a fresh post whose attachments carry new signed
 * URLs, and the next ingest downloads them again.
 */
export async function pruneStaleImages(): Promise<PruneStats> {
  const rows = (await sql`
    SELECT i.hash, i.legacy_id, i.key, i.thumb_key, i.bytes
    FROM images i
    JOIN posts p ON p.legacy_id = i.legacy_id
    -- Scraped posts only. A landlord's listing no longer lapses on a clock, so
    -- its photos have no clock either: they are theirs until they deactivate
    -- it, and unlike a Facebook bump there is no next ingest to fetch them
    -- again — the originals only ever existed here. Without this line the
    -- freshness exemption in isFresh() would be undone a week later by the
    -- prune, and silently: the card would still be on the site, holding
    -- nothing.
    WHERE (p.source = 'facebook'
      AND p.posted_at < current_date - ${FRESH_DAYS}
      AND NOT EXISTS (
        SELECT 1 FROM posts fp
        WHERE fp.listing_group = p.listing_group
          AND fp.posted_at >= current_date - ${FRESH_DAYS}))
    -- A landlord feed's home has no clock either: it is on the site while it is
    -- on the landlord's list. Its photos go a week after it left the list — the
    -- detail page still opens on an old link and shows it was let.
       OR (p.source NOT IN ('facebook', 'manual')
      AND p.deleted_at < current_date - ${FRESH_DAYS})
  `) as ImageRow[];

  const stats = await deleteImages(rows);
  stats.orphans = await sweepOrphanObjects();
  return stats;
}

/**
 * Objects no row points at. Every delete path writes the row first, so a crash
 * between the two statements strands the object — permanently, and the leak
 * only grows. An object nothing references is litter whoever wrote it.
 *
 * This is also what collects a landlord's photos: their listing is exempt from
 * the prune, so nothing deletes those objects on a clock — but deleting the
 * listing cascades the `images` rows away, and the sweep takes the objects the
 * next night. Retention promises a scraped photo is gone from the bucket after
 * FRESH_DAYS; a landlord's is theirs until they delete the listing.
 *
 * The age gate is what makes deleting an unreferenced object safe: putImage
 * writes the object before its row, so a fresh key may simply be a write in
 * flight. Objects older than FRESH_DAYS have no such excuse.
 */
export function isOrphanObject(
  object: { key: string; lastModified?: string },
  referenced: Set<string>,
  cutoff: number,
): boolean {
  if (referenced.has(object.key)) return false;
  // No timestamp means no way to tell a leak from a write in flight. Leaving
  // an object costs storage; deleting a live one costs the photo.
  const age = object.lastModified ? new Date(object.lastModified).getTime() : Number.NaN;
  return age <= cutoff;
}

async function sweepOrphanObjects(): Promise<number> {
  const rows = (await sql`SELECT key, thumb_key FROM images`) as Array<{ key: string; thumb_key: string | null }>;
  const referenced = new Set(rows.flatMap((row) => (row.thumb_key ? [row.key, row.thumb_key] : [row.key])));
  const cutoff = Date.now() - FRESH_DAYS * 24 * 60 * 60 * 1000;

  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await s3().list({ maxKeys: 1000, continuationToken: token });
    for (const object of page.contents ?? []) {
      if (!isOrphanObject(object, referenced, cutoff)) continue;
      try {
        await s3().file(object.key).delete();
        deleted += 1;
      } catch (error) {
        console.warn(`  sweep of ${object.key}: ${describe(error)}`);
      }
    }
    token = page.nextContinuationToken;
  } while (token);

  return deleted;
}

type ImageRow = { hash: string; legacy_id: string; key: string; thumb_key: string | null; bytes: number };

async function deleteImages(rows: ImageRow[]): Promise<PruneStats> {
  const stats: PruneStats = { images: 0, bytes: 0, thumbs: 0, orphans: 0, failed: 0 };
  await mapLimit(rows, DOWNLOAD_CONCURRENCY, async (row) => {
    try {
      // Row first, object second: a crash between the two leaves an orphaned
      // object in the bucket, never a row pointing at missing bytes.
      await sql`DELETE FROM images WHERE hash = ${row.hash} AND legacy_id = ${row.legacy_id}`;
      stats.images += 1;
      // An object is only orphaned if no surviving row still points at it: a
      // building's one photo stays while another home in it is listed.
      const sharedKey = (await sql`SELECT 1 FROM images WHERE hash = ${row.hash}`) as unknown[];
      if (sharedKey.length === 0) {
        await s3().file(row.key).delete();
        stats.bytes += row.bytes;
      }
      if (row.thumb_key) {
        // A rendition is only orphaned if no surviving row still points at it.
        const shared = (await sql`SELECT 1 FROM images WHERE thumb_key = ${row.thumb_key}`) as unknown[];
        if (shared.length === 0) {
          await s3().file(row.thumb_key).delete();
          stats.thumbs += 1;
        }
      }
    } catch (error) {
      stats.failed += 1;
      console.warn(`  prune of ${row.key}: ${describe(error)}`);
    }
  });

  return stats;
}

/**
 * Delete every stored post that names a blocked domain — the same verdict the
 * ingest door gives new posts, applied retroactively: adding a domain to
 * BLOCKED_DOMAINS cleans the archive on the next ingest, not just future
 * fetches. Runs before image download and extraction, so a blocked post never
 * costs a model call.
 *
 * Image objects go first because the posts DELETE cascades the images rows
 * that name them; listings cascade with the posts.
 */
export async function purgeBlockedPosts(): Promise<{ posts: number; images: number }> {
  if (BLOCKED_DOMAINS.length === 0) return { posts: 0, images: 0 };

  // source = 'facebook' like clusterListings and pendingExtractions: manual
  // listings are never purged. The SQL is only a coarse prefilter; the verdict
  // is linksToBlockedDomain, the exact predicate the ingest door uses, so the
  // two can never drift apart (domain-boundary match, comments excluded).
  const candidates = (await sql`
    SELECT p.legacy_id, p.raw FROM posts p
    WHERE p.source = 'facebook' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(${BLOCKED_DOMAINS}::jsonb) AS d(domain)
      WHERE p.raw::text ILIKE '%' || d.domain || '%')
  `) as Array<{ legacy_id: string; raw: FacebookGroupPost }>;
  const ids = candidates.filter((c) => linksToBlockedDomain(c.raw)).map((c) => c.legacy_id);
  if (ids.length === 0) return { posts: 0, images: 0 };

  const imageRows = (await sql`
    SELECT hash, legacy_id, key, thumb_key, bytes FROM images
    WHERE legacy_id IN (SELECT value FROM jsonb_array_elements_text(${ids}::jsonb))
  `) as ImageRow[];
  const { images } = await deleteImages(imageRows);

  await sql`
    DELETE FROM extraction_failures
    WHERE listing_group IN (SELECT value FROM jsonb_array_elements_text(${ids}::jsonb))
  `;
  await sql`
    DELETE FROM posts
    WHERE legacy_id IN (SELECT value FROM jsonb_array_elements_text(${ids}::jsonb))
  `;

  return { posts: ids.length, images };
}
