import { SQL } from "bun";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Missing DATABASE_URL. Locally: run under `railway run`, or export the TCP-proxy URL.");
  process.exit(1);
}

/**
 * Bun's native Postgres client — no driver dependency. `max` is deliberately
 * small: the worker is a single process and the web service is read-mostly, so
 * a big pool only burns Postgres connection slots.
 */
export const sql = new SQL({
  url,
  max: Number(process.env.PG_POOL_MAX ?? 5),
  idleTimeout: 20,
  connectionTimeout: 15,
});

/**
 * Schema, applied on boot by both services. Every statement is idempotent, so
 * this doubles as the migration story — there is no separate migration table to
 * drift out of sync at this size.
 *
 * A deploy boots the web container and the cron worker at the same time, and
 * `CREATE TABLE IF NOT EXISTS` is not safe against a concurrent creator: the
 * loser dies on a duplicate key in pg_type. The advisory lock serialises the
 * whole thing, and because DDL is transactional the loser wakes up to a schema
 * that already exists and every statement no-ops.
 */
export async function migrate(): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${"boligher_migrate"}))`;

    await tx`
      CREATE TABLE IF NOT EXISTS posts (
        legacy_id       text PRIMARY KEY,
        graph_id        text,
        url             text NOT NULL,
        group_url       text,
        group_title     text,
        author_name     text,
        author_id       text,
        posted_at       timestamptz NOT NULL,
        listed_at       timestamptz,
        text            text NOT NULL,
        is_reshare      boolean NOT NULL DEFAULT false,
        shared_from_url text,
        comments_count  int NOT NULL DEFAULT 0,
        likes_count     int NOT NULL DEFAULT 0,
        content_hash    text NOT NULL,
        listing_group   text,
        first_seen_at   timestamptz NOT NULL DEFAULT now(),
        last_seen_at    timestamptz NOT NULL DEFAULT now(),
        raw             jsonb NOT NULL
      )`;

    await tx`CREATE INDEX IF NOT EXISTS idx_posts_hash ON posts(content_hash)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_posts_group ON posts(listing_group)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_posts_posted ON posts(posted_at DESC)`;

    await tx`
      CREATE TABLE IF NOT EXISTS listings (
        listing_group  text PRIMARY KEY REFERENCES posts(legacy_id) ON DELETE CASCADE,
        extracted_at   timestamptz NOT NULL DEFAULT now(),
        model          text NOT NULL,
        schema_version int NOT NULL,
        text_hash      text NOT NULL,
        data           jsonb NOT NULL,
        derived        jsonb NOT NULL
      )`;

    // An asap row's stored available_from is the model echoing the post's own
    // date (see derive.ts), so it must reach neither the move-in filter nor
    // expiry — before this rule, every "med det samme" listing expired the
    // morning after it was posted. Discarding it happens in the projection.
    const soberFrom = "CASE WHEN (derived->>'move_in_asap')::boolean THEN NULL ELSE data->>'available_from' END";

    // Generated columns keep exactly one write path: the extractor writes `data`
    // and `derived`, every filter reads a projection of them.
    const generated: Array<[string, string, string]> = [
      ["record_type", "text", "data->>'record_type'"],
      ["neighborhood", "text", "data->>'neighborhood'"],
      ["room_sqm", "double precision", "(data->>'room_sqm')::double precision"],
      ["home_sqm", "double precision", "(data->>'home_sqm')::double precision"],
      ["furnishing", "text", "data->>'furnishing'"],
      ["gender", "text", "data->>'seeking_gender'"],
      ["available_from", "text", soberFrom],
      // False until the first rederive backfills move_in_asap; until then the
      // pair above keeps its old meaning, so the window is harmless.
      ["move_in_asap", "boolean", "COALESCE((derived->>'move_in_asap')::boolean, false)"],
      ["rent_all_in", "double precision", "(derived->>'rent_all_in_dkk')::double precision"],
      // The date a listing stops being actionable. Stored as a value, never as a
      // verdict: whether it has passed depends on when you ask, and the old
      // stored `is_expired` froze that answer at extraction time — a listing
      // whose move-in date passed the next day stayed "not expired" forever,
      // because nothing re-derives a row whose text never changed. An asap
      // listing has no move-in date to lapse on: it expires by deadline or,
      // failing that, leaves the default view via the 14-day freshness rule.
      ["expires_on", "text", `COALESCE(data->>'application_deadline', ${soberFrom})`],
      ["in_scope", "boolean", "(derived->>'in_scope')::int::boolean"],
      // NULL until the first rederive after this column ships; the filter's
      // includeUnknown escape covers NULL, so the window is harmless.
      ["dwelling", "text", "derived->>'dwelling'"],
    ];

    // available_from and expires_on changed expression when move_in_asap
    // shipped, and a generated expression cannot be altered in place. The new
    // column arrives in the same change, so its absence marks a database still
    // holding the old pair: drop them once and let the loop re-add all three.
    const hasAsap = await tx`
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'listings' AND column_name = 'move_in_asap'`;
    if (hasAsap.length === 0) {
      await tx`ALTER TABLE listings DROP COLUMN IF EXISTS available_from`;
      await tx`ALTER TABLE listings DROP COLUMN IF EXISTS expires_on`;
    }

    for (const [name, type, expr] of generated) {
      await tx.unsafe(
        `ALTER TABLE listings ADD COLUMN IF NOT EXISTS ${name} ${type} GENERATED ALWAYS AS (${expr}) STORED`,
      );
    }

    // Retired projections nothing ever queried: `is_expired` froze the expiry
    // verdict at extraction time (expires_on + the query's notExpired() replaced
    // it) and `deposit_dkk` never grew a filter. Dropping is_expired also takes
    // the old idx_listings_scope with it, so the index is rebuilt on the pair
    // the visible-listings WHERE actually reads.
    await tx`ALTER TABLE listings DROP COLUMN IF EXISTS is_expired`;
    await tx`ALTER TABLE listings DROP COLUMN IF EXISTS deposit_dkk`;
    await tx`CREATE INDEX IF NOT EXISTS idx_listings_visible ON listings(in_scope, expires_on)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_listings_hood ON listings(neighborhood)`;

    await tx`
      CREATE TABLE IF NOT EXISTS images (
        hash        text PRIMARY KEY,
        legacy_id   text NOT NULL REFERENCES posts(legacy_id) ON DELETE CASCADE,
        position    int NOT NULL,
        key         text NOT NULL,
        content_type text NOT NULL,
        bytes       int NOT NULL,
        width       int,
        height      int,
        stored_at   timestamptz NOT NULL DEFAULT now()
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_images_post ON images(legacy_id, position)`;
    // The card rendition, content-addressed like the original so /img/<hash>
    // serves either from the same table. Nullable: GIFs and pre-rendition rows
    // have none, and the frontend falls back to the full-size hash.
    await tx`ALTER TABLE images ADD COLUMN IF NOT EXISTS thumb_hash text`;
    await tx`ALTER TABLE images ADD COLUMN IF NOT EXISTS thumb_key text`;
    await tx`CREATE INDEX IF NOT EXISTS idx_images_thumb ON images(thumb_hash)`;

    await tx`
      CREATE TABLE IF NOT EXISTS ingest_state (
        group_url       text PRIMARY KEY,
        last_post_at    timestamptz,
        last_run_at     timestamptz,
        last_run_status text,
        posts_seen      int NOT NULL DEFAULT 0
      )`;

    await tx`
      CREATE TABLE IF NOT EXISTS extraction_failures (
        listing_group text PRIMARY KEY,
        failed_at     timestamptz NOT NULL DEFAULT now(),
        model         text NOT NULL,
        error         text NOT NULL
      )`;

    // A failure only earns its cooldown against the exact input that failed, so
    // the row has to carry what was attempted. Nullable: rows written before
    // this existed read as "unknown" and are retried once.
    await tx`ALTER TABLE extraction_failures ADD COLUMN IF NOT EXISTS schema_version int`;
    await tx`ALTER TABLE extraction_failures ADD COLUMN IF NOT EXISTS text_hash text`;

    // Provider cost readings for /forbrug — append-only, one row per provider
    // per collection. Kept as raw jsonb: the shape is each provider's own and
    // the dashboard is the only reader.
    await tx`
      CREATE TABLE IF NOT EXISTS usage_snapshots (
        id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        provider    text NOT NULL,
        captured_at timestamptz NOT NULL DEFAULT now(),
        data        jsonb NOT NULL
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_usage_snapshots ON usage_snapshots(provider, captured_at DESC)`;

    // One row per nightly ingest run, for /admin/indhentning's history.
    // ingest_state only keeps the latest outcome per group; this is the log.
    await tx`
      CREATE TABLE IF NOT EXISTS ingest_runs (
        id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        started_at     timestamptz NOT NULL,
        finished_at    timestamptz NOT NULL DEFAULT now(),
        ok             boolean NOT NULL,
        new_posts      int NOT NULL DEFAULT 0,
        images         int NOT NULL DEFAULT 0,
        extracted      int NOT NULL DEFAULT 0,
        extract_failed int NOT NULL DEFAULT 0,
        groups_ok      int NOT NULL DEFAULT 0,
        groups_failed  int NOT NULL DEFAULT 0,
        error          text
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_ingest_runs_started ON ingest_runs(started_at DESC)`;
    // Everything Apify returned, not just what was new — the paid-for number.
    await tx`ALTER TABLE ingest_runs ADD COLUMN IF NOT EXISTS fetched int NOT NULL DEFAULT 0`;
    // NULL means the run never finished: the marker row is written before any
    // work and finalized at the end, so a kill the process cannot catch — OOM,
    // a redeploy — still leaves a visible trace instead of a missing night.
    await tx`ALTER TABLE ingest_runs ALTER COLUMN finished_at DROP NOT NULL`;

    // Per group per run: what Apify returned and what was new, so the admin
    // page can draw cost and yield per group per day. posts(first_seen_at)
    // covers stored/usable history; only the paid fetch count needs a log.
    await tx`
      CREATE TABLE IF NOT EXISTS ingest_group_runs (
        id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        run_started_at timestamptz NOT NULL,
        group_url      text NOT NULL,
        ok             boolean NOT NULL,
        fetched        int NOT NULL DEFAULT 0,
        new_posts      int NOT NULL DEFAULT 0,
        error          text
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_group_runs ON ingest_group_runs(group_url, run_started_at DESC)`;

    // Apify's own run log, copied home by the usage collector. The usage API
    // meters the scraper in dollars, not posts, so the billed post count only
    // exists per run — and Apify forgets runs after its retention window.
    // This table is what lets /forbrug price a post for an arbitrary period.
    await tx`
      CREATE TABLE IF NOT EXISTS apify_runs (
        run_id     text PRIMARY KEY,
        started_at timestamptz NOT NULL,
        status     text NOT NULL,
        posts      int NOT NULL DEFAULT 0,
        usd        double precision NOT NULL DEFAULT 0
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_apify_runs_started ON apify_runs(started_at DESC)`;
  });
}
