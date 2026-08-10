import { S3Client } from "bun";
import { sql } from "./db/pg";
import { mapLimit } from "./runner";
import type { FacebookGroupPost } from "./types";

/** Enough to show a room; a 30-photo album is someone dumping their camera roll. */
const MAX_IMAGES_PER_POST = 6;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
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

interface DownloadedImage {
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

/** Content type from the bytes themselves, since the CDN's header is a claim, not a fact. */
function detectFormat(bytes: Uint8Array): { contentType: string; ext: string } | null {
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

async function storeOne(legacyId: string, url: string, position: number): Promise<number> {
  const image = await download(url);
  const hash = new Bun.CryptoHasher("sha256").update(image.bytes).digest("hex");

  const known = (await sql`SELECT 1 FROM images WHERE hash = ${hash}`) as unknown[];
  if (known.length > 0) return 0;

  const key = `img/${hash}.${image.ext}`;
  // Object first, row second: a row must never point at a key that isn't there.
  await s3().file(key).write(image.bytes, { type: image.contentType });

  const inserted = (await sql`
    INSERT INTO images (hash, legacy_id, position, key, content_type, bytes)
    VALUES (${hash}, ${legacyId}, ${position}, ${key}, ${image.contentType}, ${image.bytes.byteLength})
    ON CONFLICT (hash) DO NOTHING
    RETURNING hash`) as unknown[];

  return inserted.length;
}

/**
 * Download, verify and archive a post's photos while the CDN links still work —
 * they carry a hex expiry in `oe=` that is under five days out.
 *
 * Returns how many rows were written. Because the key is the sha256 of the
 * bytes, a photo already stored under another post counts zero: it is the same
 * object, and the first post that claimed it keeps it.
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
      console.warn(`  image ${index} of post ${legacyId} failed: ${error instanceof Error ? error.message : error}`);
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
  failed: number;
}

/**
 * Re-download stored photos at full size while their signed URLs still work.
 *
 * Ingest only fetches images for posts that have none (`postsNeedingImages`),
 * so photos stored before the `ctp` upgrade in `download` would stay at 590px
 * forever. This walks every post that already has rows, re-reads the URLs from
 * `posts.raw`, and swaps each row whose full-size bytes hash differently —
 * row first, then the orphaned object, so nothing ever references a missing key.
 */
export async function reimageStoredPosts(): Promise<ReimageStats> {
  const posts = (await sql`
    SELECT p.legacy_id, p.raw
    FROM posts p
    WHERE EXISTS (SELECT 1 FROM images i WHERE i.legacy_id = p.legacy_id)
    ORDER BY p.legacy_id
  `) as Array<{ legacy_id: string; raw: FacebookGroupPost }>;

  const stats: ReimageStats = { posts: posts.length, upgraded: 0, kept: 0, expired: 0, failed: 0 };

  // Images within a post go one at a time, posts DOWNLOAD_CONCURRENCY at a
  // time — the same ceiling as ingest without nesting two limits.
  await mapLimit(posts, DOWNLOAD_CONCURRENCY, async ({ legacy_id: legacyId, raw }) => {
    const rows = (await sql`
      SELECT hash, position, key FROM images WHERE legacy_id = ${legacyId}
    `) as Array<{ hash: string; position: number; key: string }>;

    for (const [position, url] of imageUrlsFrom(raw).entries()) {
      if (urlExpired(url)) {
        stats.expired++;
        continue;
      }

      try {
        const image = await download(url);
        const hash = new Bun.CryptoHasher("sha256").update(image.bytes).digest("hex");
        const replaced = rows.filter((row) => row.position === position && row.hash !== hash);

        const known = (await sql`SELECT 1 FROM images WHERE hash = ${hash}`) as unknown[];
        if (known.length === 0) {
          const key = `img/${hash}.${image.ext}`;
          await s3().file(key).write(image.bytes, { type: image.contentType });
          await sql`
            INSERT INTO images (hash, legacy_id, position, key, content_type, bytes)
            VALUES (${hash}, ${legacyId}, ${position}, ${key}, ${image.contentType}, ${image.bytes.byteLength})
            ON CONFLICT (hash) DO NOTHING`;
        }

        for (const old of replaced) {
          await sql`DELETE FROM images WHERE hash = ${old.hash}`;
          await s3().file(old.key).delete();
        }

        if (replaced.length > 0 || known.length === 0) stats.upgraded += Math.max(replaced.length, 1);
        else stats.kept++;
      } catch (error) {
        stats.failed++;
        console.warn(`  image ${position} of post ${legacyId}: ${error instanceof Error ? error.message : error}`);
      }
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

  const rows = (await sql`SELECT key, content_type FROM images WHERE hash = ${hash}`) as Array<{
    key: string;
    content_type: string;
  }>;
  const row = rows[0];
  if (!row) return null;

  return { body: s3().file(row.key), contentType: row.content_type };
}
