import { sql } from "./db/pg";
import { contentHash, linksToBlockedDomain, normalizeText, resolveListedAt, resolveText } from "./dedup";
import { sha256Hex } from "./runner";
import { SCHEMA_VERSION } from "./schema";
import {
  AUTHOR_SIMILARITY_THRESHOLD,
  SIMILARITY_THRESHOLD,
  UnionFind,
  containedRewrite,
  datedFingerprint,
  jaccard,
  numericFingerprint,
  sameByNumbers,
  sameByPhotos,
  sameSet,
  shingles,
  stripNumericDates,
  wordSet,
} from "./similarity";
import type { FacebookGroupPost } from "./types";

/**
 * Postgres refuses a statement with more than 65535 bind parameters, and the
 * posts upsert binds 18 per row. Chunking keeps a first backfill of thousands
 * of posts from hitting that wall.
 */
const INSERT_CHUNK = 500;

/** Reposts of the same room land within weeks of each other; beyond this
 * window an overlap is far more likely to be recycled boilerplate. */
const WINDOW_DAYS = 60;

/**
 * How far back clustering loads posts. Holding the whole archive — text,
 * shingle sets and an inverted index — is what would eventually OOM the worker,
 * and nothing beyond twice WINDOW_DAYS can still join a new cluster anyway.
 */
const CLUSTER_LOOKBACK_DAYS = 2 * WINDOW_DAYS;

/**
 * A listing the model refused is left alone this long before the same text is
 * sent again. Without it every run re-pays for the same guaranteed failure.
 *
 * Three days, not seven, since FRESH_DAYS came down to a week. At seven the
 * cooldown expired on exactly the day the cluster left the freshness window:
 * the retry was paid for on a post that could no longer be shown whatever the
 * model answered. Three leaves four days of visibility for a retry that works,
 * and still spares six of the eight cycles a day.
 */
const FAILURE_COOLDOWN_DAYS = 3;

/** Enough of the model's complaint to debug from, without pasting a stack trace into the table. */
const MAX_ERROR_CHARS = 2000;

export interface IngestStats {
  seen: number;
  inserted: number;
  alreadyKnown: number;
  skipped: number;
  /** Posts refused for linking to a blocked referral domain. Counted apart from
   *  `skipped` so a blocklist that starts eating the corpus is visible in the
   *  cycle's own log rather than hidden inside "malformed". */
  blocked: number;
  /** Posts that are a fresh copy of a listing already in the database. */
  duplicateListings: number;
}

/**
 * A type alias rather than an interface on purpose: Bun's `sql(rows)` helper
 * requires an implicit index signature, which interfaces do not get.
 */
type PostRow = {
  legacy_id: string;
  graph_id: string | null;
  url: string;
  group_url: string | null;
  group_title: string | null;
  author_name: string | null;
  author_id: string | null;
  posted_at: string;
  listed_at: string | null;
  text: string;
  is_reshare: boolean;
  shared_from_url: string | null;
  comments_count: number;
  likes_count: number;
  content_hash: string;
  first_seen_at: string;
  last_seen_at: string;
  raw: FacebookGroupPost;
};

/**
 * Store every post we were handed, keyed on the numeric Facebook id. Re-seeing
 * a post refreshes only what can legitimately change between scrapes — the
 * counters, the raw payload and the sighting time. Body text and timestamps are
 * left alone so a re-scrape can never quietly rewrite history.
 */
export async function upsertPosts(posts: FacebookGroupPost[]): Promise<IngestStats> {
  const stats: IngestStats = {
    seen: posts.length,
    inserted: 0,
    alreadyKnown: 0,
    skipped: 0,
    blocked: 0,
    duplicateListings: 0,
  };
  const now = new Date().toISOString();

  // Collapse repeats up front: Postgres rejects an ON CONFLICT DO UPDATE that
  // touches the same row twice within one statement, and the overlap the
  // scraper deliberately re-fetches does hand us the same post twice.
  const batch = new Map<string, PostRow>();
  let repeated = 0;

  for (const post of posts) {
    const text = resolveText(post);
    if (!post.legacyId || !post.time || !text) {
      stats.skipped++;
      continue;
    }
    // Refused at the door rather than filtered later: a post that never lands
    // in `posts` costs no image download, no model call and no cluster slot,
    // and there is nothing left to remember to exclude downstream.
    if (linksToBlockedDomain(post)) {
      stats.blocked++;
      continue;
    }
    if (batch.has(post.legacyId)) repeated++;

    batch.set(post.legacyId, {
      legacy_id: post.legacyId,
      // The base64 id carries viewer context and changes between calls, so it
      // is recorded for debugging and never used as a key.
      graph_id: post.id ?? null,
      url: post.url ?? post.facebookUrl ?? "",
      group_url: post.inputUrl ?? null,
      group_title: post.groupTitle ?? null,
      author_name: post.user?.name ?? null,
      author_id: post.user?.id ?? null,
      posted_at: post.time,
      listed_at: resolveListedAt(post),
      text,
      is_reshare: post.sharedPost != null,
      shared_from_url: post.sharedPost?.url ?? null,
      comments_count: post.commentsCount ?? 0,
      likes_count: post.likesCount ?? 0,
      content_hash: contentHash(post),
      first_seen_at: now,
      last_seen_at: now,
      raw: post,
    });
  }

  const rows = [...batch.values()];
  if (rows.length === 0) return stats;

  await sql.begin(async (tx) => {
    const ids = [...batch.keys()];
    const knownRows = await tx<Array<{ legacy_id: string }>>`
      SELECT legacy_id FROM posts
      WHERE legacy_id IN (SELECT value FROM jsonb_array_elements_text(${ids}::jsonb))
    `;
    const known = new Set(knownRows.map((r) => r.legacy_id));

    const hashes = [...new Set(rows.map((r) => r.content_hash))];
    const hashRows = await tx<Array<{ content_hash: string }>>`
      SELECT DISTINCT content_hash FROM posts
      WHERE content_hash IN (SELECT value FROM jsonb_array_elements_text(${hashes}::jsonb))
    `;
    const seenHashes = new Set(hashRows.map((r) => r.content_hash));

    // Counted against the pre-insert snapshot, or every post would match itself.
    for (const row of rows) {
      if (known.has(row.legacy_id)) stats.alreadyKnown++;
      else {
        stats.inserted++;
        if (seenHashes.has(row.content_hash)) stats.duplicateListings++;
      }
      seenHashes.add(row.content_hash);
    }
    stats.alreadyKnown += repeated;

    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      await tx`
        INSERT INTO posts ${tx(rows.slice(i, i + INSERT_CHUNK))}
        ON CONFLICT (legacy_id) DO UPDATE SET
          last_seen_at   = excluded.last_seen_at,
          comments_count = excluded.comments_count,
          likes_count    = excluded.likes_count,
          raw            = excluded.raw
      `;
    }
  });

  return stats;
}

/**
 * Assign every post a `listing_group`, merging posts that describe the same
 * listing — exact reshares and lightly-edited reposts alike. Idempotent.
 */
export async function clusterListings(): Promise<{ posts: number; groups: number }> {
  // Kept on the post because pruneStaleImages() deletes the images rows after a
  // week while clustering re-reads 120 days: read from `images`, a cluster held
  // together by its photos would split again the night they are pruned.
  await sql`
    UPDATE posts p SET photo_hashes = i.hashes
    FROM (SELECT legacy_id, jsonb_agg(hash) AS hashes FROM images GROUP BY legacy_id) i
    WHERE i.legacy_id = p.legacy_id AND p.photo_hashes IS NULL AND p.source = 'facebook'
  `;

  // Bounded on purpose: the write-back only touches ids present in the
  // assignment map, so posts outside the window keep the group they were given.
  const rows = await sql<
    Array<{
      legacy_id: string;
      author_id: string | null;
      posted_at: Date;
      text: string;
      photo_hashes: string[] | null;
    }>
  >`
    SELECT legacy_id, author_id, posted_at, text, photo_hashes FROM posts
    WHERE posted_at > now() - make_interval(days => ${CLUSTER_LOOKBACK_DAYS}::int)
      -- Manual (landlord-authored) posts stay self-canonical: shingled into a
      -- Facebook cluster they could be re-keyed, which would orphan their
      -- user_listings row and hand the listing to the cleanup DELETE below.
      AND source = 'facebook'
  `;
  if (rows.length === 0) return { posts: 0, groups: 0 };

  const uf = new UnionFind();
  const prints = new Map<
    string,
    {
      at: number;
      author: string | null;
      grams: Set<string>;
      words: Set<string>;
      nums: Set<string>;
      dated: Set<string>;
      photos: Set<string>;
    }
  >();
  for (const row of rows) {
    const normalized = normalizeText(row.text);
    prints.set(row.legacy_id, {
      at: row.posted_at.getTime(),
      author: row.author_id,
      grams: shingles(normalized),
      words: wordSet(normalized),
      // Numeric dates are stripped from the raw text: after normalization
      // they are indistinguishable from a real number the fingerprint must
      // keep. See NUMERIC_DATE in similarity.ts.
      nums: numericFingerprint(normalizeText(stripNumericDates(row.text))),
      dated: datedFingerprint(normalized),
      photos: new Set(row.photo_hashes ?? []),
    });
  }

  // Only compare posts that share at least one shingle, so this stays linear
  // in practice instead of quadratic in the number of posts.
  const index = new Map<string, string[]>();
  for (const [id, { grams }] of prints) {
    for (const gram of grams) {
      const bucket = index.get(gram);
      if (bucket) bucket.push(id);
      else index.set(gram, [id]);
    }
  }

  // A short draft rewritten with interleaved words shares NO shingle with its
  // rewrite, so the shingle index never proposes the pair and the same-author
  // gate below never runs on it — the Vesterbro case. Same-author posts are
  // always candidates; the gates still decide.
  const byAuthor = new Map<string, string[]>();
  for (const [id, { author }] of prints) {
    if (author === null) continue;
    const bucket = byAuthor.get(author);
    if (bucket) bucket.push(id);
    else byAuthor.set(author, [id]);
  }

  const compared = new Set<string>();
  const windowMs = WINDOW_DAYS * 24 * 60 * 60 * 1000;

  for (const bucket of [...index.values(), ...byAuthor.values()]) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        const [a, b] = bucket[i]! < bucket[j]! ? [bucket[i]!, bucket[j]!] : [bucket[j]!, bucket[i]!];
        const key = `${a}|${b}`;
        if (compared.has(key)) continue;
        compared.add(key);
        if (uf.find(a) === uf.find(b)) continue;

        const pa = prints.get(a)!;
        const pb = prints.get(b)!;
        if (Math.abs(pa.at - pb.at) > windowMs) continue;
        if (jaccard(pa.grams, pb.grams) >= SIMILARITY_THRESHOLD) {
          uf.union(a, b);
          continue;
        }
        // Same author cross-posting one listing to several groups: short texts
        // fail the shingle bar on a single edited word. Word overlap plus an
        // unchanged numeric fingerprint separates that from the same author's
        // agency template, where the differing number *is* the listing.
        // Containment catches the draft⊂rewrite shape word Jaccard cannot: a
        // short first version reposted with lines added scores well under the
        // bar on the additions alone. The unchanged fingerprint stays the
        // guard either way.
        if (
          pa.author !== null &&
          pa.author === pb.author &&
          sameSet(pa.nums, pb.nums) &&
          (jaccard(pa.words, pb.words) >= AUTHOR_SIMILARITY_THRESHOLD ||
            containedRewrite(pa.words, pb.words))
        ) {
          uf.union(a, b);
        }
        // A translation shares neither words nor shingles with itself: the
        // Danish and English copies of the Nordhavn flat score 0.07 on words
        // and exactly 0.00 on 5-grams, so both gates above are blind to it
        // however they are tuned. The numbers survive being translated;
        // sameByNumbers() decides when there are enough of them to mean
        // anything. Union on an already-joined pair is a no-op.
        if (pa.author !== null && pa.author === pb.author && sameByNumbers(pa.nums, pb.nums)) {
          uf.union(a, b);
        }
        // A translation with too few numbers for that rule, posted with the
        // same photos.
        if (pa.author !== null && pa.author === pb.author && sameByPhotos(pa, pb)) {
          uf.union(a, b);
        }
      }
    }
  }

  // Name each cluster after its earliest post — the original author. Ties break
  // on the id, so a re-run over unchanged data always picks the same canonical
  // post; the whole extraction layer hangs off that choice.
  const earliest = new Map<string, { id: string; at: number }>();
  for (const row of rows) {
    const root = uf.find(row.legacy_id);
    const at = prints.get(row.legacy_id)!.at;
    const current = earliest.get(root);
    if (!current || at < current.at || (at === current.at && row.legacy_id < current.id)) {
      earliest.set(root, { id: row.legacy_id, at });
    }
  }

  // One statement for the whole write-back. A VALUES list would need two bind
  // parameters per post and run into the parameter ceiling; a single jsonb
  // document has no such limit.
  const assignments = rows.map((row) => ({
    id: row.legacy_id,
    grp: earliest.get(uf.find(row.legacy_id))!.id,
  }));
  await sql.begin(async (tx) => {
    await tx`
      -- last_seen_at too: dataVersion() (the ETag) reads it, and a regrouping
      -- moves nothing else it reads.
      UPDATE posts p SET listing_group = v.grp, last_seen_at = now()
      -- Pass the array RAW. Bun already JSON-encodes a parameter bound to a
      -- ::jsonb cast, so JSON.stringify()-ing it first double-encodes: the
      -- value arrives as a jsonb *string* and Postgres answers "cannot call
      -- jsonb_to_recordset on a non-array". This is also why the Dockerfiles
      -- pin Bun — 1.2.23 serialises the raw array differently and fails here.
      FROM jsonb_to_recordset(${assignments}::jsonb) AS v(id text, grp text)
      WHERE p.legacy_id = v.id AND p.listing_group IS DISTINCT FROM v.grp
    `;

    // A late-arriving original renames its group to the older post, and the
    // extraction keyed on the previous canonical id would otherwise survive as
    // a second copy of the same listing forever.
    await tx`
      DELETE FROM listings l WHERE NOT EXISTS (
        SELECT 1 FROM posts p
        WHERE p.legacy_id = l.listing_group AND p.listing_group = l.listing_group)
    `;
  });

  return { posts: rows.length, groups: earliest.size };
}

export interface Candidate {
  listing_group: string;
  text: string;
  posted_at: string;
  listed_at: string | null;
}

/**
 * Listings needing extraction: never extracted, or extracted against an older
 * schema, or whose text changed since (an edited or newly-bumped post).
 *
 * The text a cluster is extracted from is its *newest* copy's, not the
 * canonical post's own: the latest repost is where an edited date or deadline
 * lives, so it overwrites what the older copies said. The canonical id still
 * names the cluster — only the input text follows the newest copy.
 *
 * Minus anything that failed recently on exactly this input — a post the model
 * cannot parse would otherwise be re-sent on every run for the rest of time. A
 * schema bump or an edit makes it a different question, so those retry at once.
 *
 * The text comparison happens in JS rather than SQL so `textHash` stays the one
 * definition of what a listing's text identity is.
 */
export async function pendingExtractions(): Promise<Candidate[]> {
  const rows = await sql<
    Array<{
      listing_group: string;
      text: string;
      posted_at: Date;
      listed_at: Date | null;
      schema_version: number | null;
      text_hash: string | null;
      failed_recently: boolean;
      failed_schema_version: number | null;
      failed_text_hash: string | null;
    }>
  >`
    SELECT n.listing_group, n.text, n.posted_at, n.listed_at,
           l.schema_version, l.text_hash,
           f.schema_version AS failed_schema_version,
           f.text_hash      AS failed_text_hash,
           (f.failed_at IS NOT NULL
              AND f.failed_at > now() - make_interval(days => ${FAILURE_COOLDOWN_DAYS}::int))
             AS failed_recently
    FROM (
      SELECT DISTINCT ON (p.listing_group)
             p.listing_group, p.text, p.posted_at, p.listed_at
      FROM posts p
      WHERE p.listing_group IS NOT NULL
        -- Manual listings are landlord-typed structured data, not model output:
        -- a future SCHEMA_VERSION bump must never send their text to the LLM
        -- and overwrite what the landlord actually entered.
        AND p.source = 'facebook'
      ORDER BY p.listing_group, p.posted_at DESC, p.legacy_id DESC
    ) n
    LEFT JOIN listings l ON l.listing_group = n.listing_group
    LEFT JOIN extraction_failures f ON f.listing_group = n.listing_group
    ORDER BY n.posted_at DESC
  `;

  return rows
    .filter((r) => {
      const hash = textHash(r.text);
      const pending =
        r.text_hash === null || (r.schema_version ?? 0) < SCHEMA_VERSION || r.text_hash !== hash;
      if (!pending || !r.failed_recently) return pending;
      // A failure row from before this was recorded reads as unknown, and gets
      // one retry that then writes the version and hash it failed on.
      return (r.failed_schema_version ?? 0) < SCHEMA_VERSION || r.failed_text_hash !== hash;
    })
    .map((r) => ({
      listing_group: r.listing_group,
      text: r.text,
      posted_at: r.posted_at.toISOString(),
      listed_at: r.listed_at?.toISOString() ?? null,
    }));
}

/**
 * `data` and `derived` are written as objects, not strings — Bun serialises a
 * JS value straight into the jsonb column, and handing it JSON text instead
 * would store a quoted string.
 */
export async function saveListing(
  group: string,
  data: unknown,
  derived: unknown,
  model: string,
  textHash: string,
): Promise<void> {
  // The insert and the failure cleanup have to land together: a listing saved
  // without clearing its old failure row reads as broken forever after.
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO listings (listing_group, extracted_at, model, schema_version, text_hash, data, derived)
      VALUES (${group}, now(), ${model}, ${SCHEMA_VERSION}, ${textHash}, ${data}::jsonb, ${derived}::jsonb)
      ON CONFLICT (listing_group) DO UPDATE SET
        extracted_at   = excluded.extracted_at,
        model          = excluded.model,
        schema_version = excluded.schema_version,
        text_hash      = excluded.text_hash,
        data           = excluded.data,
        derived        = excluded.derived
    `;
    await tx`DELETE FROM extraction_failures WHERE listing_group = ${group}`;
  });
}

/**
 * Posts the pipeline refused, with the reason. The schema version and text hash
 * pin the failure to the input it happened on, which is what lets
 * `pendingExtractions` hold off on a retry without hiding a changed post.
 *
 * The caller hands over the text it actually sent — re-reading the canonical
 * post here would hash a different string than the newest-copy text
 * `pendingExtractions` selects, and a hash that never matches turns the
 * cooldown into a nightly re-payment for the same failure.
 */
export async function saveExtractionFailure(
  group: string,
  model: string,
  error: string,
  text: string,
): Promise<void> {
  await sql`
    INSERT INTO extraction_failures (listing_group, failed_at, model, error, schema_version, text_hash)
    VALUES (${group}, now(), ${model}, ${error.slice(0, MAX_ERROR_CHARS)}, ${SCHEMA_VERSION},
            ${textHash(text)})
    ON CONFLICT (listing_group) DO UPDATE SET
      failed_at      = excluded.failed_at,
      model          = excluded.model,
      error          = excluded.error,
      schema_version = excluded.schema_version,
      text_hash      = excluded.text_hash
  `;
}

export interface IngestState {
  /** Newest post time we have for this group, or null before the first run. */
  lastPostAt: Date | null;
  /** Wall clock of the last attempt, successful or not. Null before the first. */
  lastRunAt: Date | null;
}

/**
 * Both anchors the fetch window needs. `last_run_at` is written on every path
 * including failures, so it is always the clock of the last time this group's
 * feed was actually looked at — which is what the floor in sinceFor measures
 * back from.
 */
export async function getWatermark(groupUrl: string): Promise<IngestState> {
  const [row] = await sql<Array<{ last_post_at: Date | null; last_run_at: Date | null }>>`
    SELECT last_post_at, last_run_at FROM ingest_state WHERE group_url = ${groupUrl}
  `;
  return { lastPostAt: row?.last_post_at ?? null, lastRunAt: row?.last_run_at ?? null };
}

export async function setWatermark(
  groupUrl: string,
  lastPostAt: Date | null,
  status: string,
  seen: number,
): Promise<void> {
  // GREATEST ignores NULLs, so it covers both cases at once. A null
  // `lastPostAt` means "this run saw no posts" — a failed or empty run still
  // records its status, but must not blank the watermark and send the next run
  // back to Apify for a fresh two weeks. And the watermark must never move
  // backwards: a manual `bun run ingest` finishing after the cron would
  // otherwise rewind it, which widens the next paid window.
  await sql`
    INSERT INTO ingest_state (group_url, last_post_at, last_run_at, last_run_status, posts_seen)
    VALUES (${groupUrl}, ${lastPostAt}, now(), ${status}, ${seen})
    ON CONFLICT (group_url) DO UPDATE SET
      last_post_at    = GREATEST(ingest_state.last_post_at, excluded.last_post_at),
      last_run_at     = excluded.last_run_at,
      last_run_status = excluded.last_run_status,
      posts_seen      = excluded.posts_seen
  `;
}

/** Identity of the text an extraction was made from; half a sha256 is plenty. */
export function textHash(text: string): string {
  return sha256Hex(text, 32);
}

/**
 * Of the given posts, the ones we have no image for yet. The ingest window
 * deliberately overlaps the last run by twenty minutes, so without this every
 * re-seen post re-downloads its photos and throws them away after hashing —
 * egress per run, multiplied by every group and now by twelve cycles a day.
 */
export async function postsNeedingImages(legacyIds: string[]): Promise<Set<string>> {
  if (legacyIds.length === 0) return new Set();
  const rows = (await sql`
    SELECT DISTINCT p.legacy_id
    FROM posts p
    LEFT JOIN images i ON i.legacy_id = p.legacy_id
    WHERE p.legacy_id IN (SELECT value FROM jsonb_array_elements_text(${legacyIds}::jsonb))
      AND i.legacy_id IS NULL
  `) as Array<{ legacy_id: string }>;
  return new Set(rows.map((r) => r.legacy_id));
}

/** One row per ingest run — the history behind /admin/indhentning. */
export async function recordIngestRun(run: {
  startedAt: Date;
  ok: boolean;
  fetched: number;
  newPosts: number;
  images: number;
  extracted: number;
  extractFailed: number;
  groupsOk: number;
  groupsFailed: number;
  error?: string;
}): Promise<void> {
  const finalized = (await sql`
    UPDATE ingest_runs SET
      finished_at    = now(),
      ok             = ${run.ok},
      fetched        = ${run.fetched},
      new_posts      = ${run.newPosts},
      images         = ${run.images},
      extracted      = ${run.extracted},
      extract_failed = ${run.extractFailed},
      groups_ok      = ${run.groupsOk},
      groups_failed  = ${run.groupsFailed},
      error          = ${run.error ?? null}
    WHERE started_at = ${run.startedAt}
    RETURNING id`) as unknown[];
  if (finalized.length > 0) return;

  // No marker to finalize — beginIngestRun failed or never ran. Insert whole.
  await sql`
    INSERT INTO ingest_runs
      (started_at, ok, fetched, new_posts, images, extracted, extract_failed, groups_ok, groups_failed, error)
    VALUES
      (${run.startedAt}, ${run.ok}, ${run.fetched}, ${run.newPosts}, ${run.images}, ${run.extracted},
       ${run.extractFailed}, ${run.groupsOk}, ${run.groupsFailed}, ${run.error ?? null})`;
}

/**
 * The marker recordIngestRun() finalizes, written before any work starts. The
 * job's own catch records a thrown error, but a kill — OOM, a redeploy — runs
 * no catch; only a row that already exists can survive it. Until finalized the
 * row reads ok=false with no finished_at, which the admin page renders as
 * "kører" while recent and "afbrudt" once it cannot still be running.
 */
export async function beginIngestRun(startedAt: Date): Promise<void> {
  await sql`
    INSERT INTO ingest_runs (started_at, finished_at, ok)
    VALUES (${startedAt}, NULL, false)`;
}

/** Per-group outcome of one run — cost and yield per group per day. */
/**
 * The newest successful runs for one group, newest first — what the ingest
 * backoff reads to decide whether this cycle is worth paying for. Failed runs
 * are excluded: an error says nothing about whether the group was empty.
 */
export async function recentGroupRuns(
  groupUrl: string,
  limit: number,
): Promise<Array<{ runStartedAt: Date; fetched: number; markers: number }>> {
  const rows = await sql<Array<{ run_started_at: Date; fetched: number; markers: number }>>`
    SELECT run_started_at, fetched, markers FROM ingest_group_runs
    WHERE group_url = ${groupUrl} AND ok
    ORDER BY run_started_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({ runStartedAt: r.run_started_at, fetched: r.fetched, markers: r.markers }));
}

export async function recordGroupRun(entry: {
  runStartedAt: Date;
  groupUrl: string;
  ok: boolean;
  fetched: number;
  newPosts: number;
  markers?: number;
  error?: string;
}): Promise<void> {
  await sql`
    INSERT INTO ingest_group_runs (run_started_at, group_url, ok, fetched, new_posts, markers, error)
    VALUES (${entry.runStartedAt}, ${entry.groupUrl}, ${entry.ok}, ${entry.fetched},
            ${entry.newPosts}, ${entry.markers ?? 0}, ${entry.error ?? null})`;
}
