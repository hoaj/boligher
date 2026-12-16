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
    // The post's photo hashes, kept after the photos are pruned: clusterListings()
    // fills and reads it.
    await tx`ALTER TABLE posts ADD COLUMN IF NOT EXISTS photo_hashes jsonb`;
    await tx`CREATE INDEX IF NOT EXISTS idx_posts_group ON posts(listing_group)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_posts_posted ON posts(posted_at DESC)`;
    // /admin/indhentning runs one correlated scan over posts per ingest_runs
    // row; at twelve cycles a day a 30-day view is 360 scans, not 30.
    await tx`CREATE INDEX IF NOT EXISTS idx_posts_first_seen ON posts(first_seen_at)`;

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
      // double precision, not int: "3,5 værelses" is a reading the schema allows
      // (src/prompt.ts). NULL for every row extracted before rooms existed,
      // which the filter's own "Ikke oplyst i opslaget" tick counts — the same
      // window cpr_registration opened, and no SCHEMA_VERSION bump buys
      // anything a fortnight of turnover does not.
      ["rooms", "double precision", "(data->>'rooms')::double precision"],
      ["furnishing", "text", "data->>'furnishing'"],
      // NULL for every row extracted before the field existed. The filter reads
      // NULL as "Ikke oplyst", which is what an unread post is, so the corpus
      // needs no re-extraction to be honest — only time.
      ["cpr_registration", "text", "data->>'cpr_registration'"],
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
      // The period filter's two bounds, in months. NULL on the minimum means
      // the post said nothing and the includeUnknown escape covers the row;
      // NULL on the maximum means no upper bound was stated. Both stay NULL
      // until the first rederive after this column ships, which reads as
      // "nothing stated" — the harmless direction.
      ["stay_min_months", "double precision", "(derived->>'stay_min_months')::double precision"],
      ["stay_max_months", "double precision", "(derived->>'stay_max_months')::double precision"],
      // Only the "Ubegrænset" tick reads this: an unstated upper bound is not
      // the same claim as "ubegrænset lejeperiode", and the bounds alone cannot
      // tell them apart.
      ["lease_term", "text", "derived->>'lease_term_resolved'"],
      // NULL until the first rederive after this column ships. The Boligform
      // filter no longer carries an includeUnknown escape, so during that window
      // every whole home reads as "Ikke oplyst" rather than staying invisible —
      // visible, wrong, and one free `bun run rederive` from correct.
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
    // One row per post per photo, not per photo: landlord feeds use one picture
    // for a whole building, and with the hash alone as the key only the first
    // home got it. The object stays one per hash; a delete only removes it when
    // no row is left pointing at it.
    await tx`
      DO $$ BEGIN
        IF (SELECT count(*) FROM pg_index WHERE indrelid = 'images'::regclass AND indisprimary AND indnatts = 1) > 0 THEN
          ALTER TABLE images DROP CONSTRAINT images_pkey;
          ALTER TABLE images ADD PRIMARY KEY (hash, legacy_id);
        END IF;
      END $$`;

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
    // Billed no_items markers, kept apart from fetched so "Hentet" can mean
    // real posts while the price still counts every billed item.
    await tx`ALTER TABLE ingest_group_runs ADD COLUMN IF NOT EXISTS markers int NOT NULL DEFAULT 0`;

    // Accounts. Ids are text ('u' + 16 hex, generated in JS) like every other
    // key here — a malformed id in a URL must 404, never 500 on a uuid cast.
    await tx`
      CREATE TABLE IF NOT EXISTS users (
        id             text PRIMARY KEY,
        email          text,
        email_verified boolean NOT NULL DEFAULT false,
        name           text,
        -- 'lejer' | 'udlejer' | null. A UI preference for /konto's sections,
        -- NEVER authorization: no API grants anything on it.
        role           text,
        created_at     timestamptz NOT NULL DEFAULT now(),
        last_login_at  timestamptz
      )`;
    // Unique only among VERIFIED emails: unverified duplicates are harmless —
    // nothing mail-bearing works unverified, and verification enforces the claim.
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_verified ON users(lower(email)) WHERE email_verified`;
    // argon2id from Bun.password — NULL for every OAuth-only account. Password
    // login additionally demands email_verified, so this column alone lets nobody in.
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text`;
    // Login by address needs the same case-folding the partial unique index uses.
    await tx`CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email))`;

    // One row per provider account; a user may hold both a Google and a
    // Facebook identity. Linking rules live in src/auth.ts.
    await tx`
      CREATE TABLE IF NOT EXISTS auth_identities (
        provider         text NOT NULL,
        provider_user_id text NOT NULL,
        user_id          text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at       timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, provider_user_id)
      )`;

    // Only the sha256 of the cookie token is stored: a database leak must not
    // hand out working sessions.
    await tx`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash text PRIMARY KEY,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`;

    await tx`
      CREATE TABLE IF NOT EXISTS email_tokens (
        token_hash text PRIMARY KEY,
        user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email      text NOT NULL,
        -- Drives the send caps; never derive it from expires_at.
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`;
    // 'verify' (signed-in address change) | 'signup' (anonymous, confirms a new
    // password account) | 'reset'. EVERY lookup must filter on it: a reset token
    // pasted into /konto/bekraeft would otherwise verify an address, and a
    // verification token would otherwise set a password 24 hours after it was sent.
    // It also splits the send caps, so the two anonymous flows cannot spend the
    // signed-in flow's daily budget.
    await tx`ALTER TABLE email_tokens ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'verify'`;

    await tx`
      CREATE TABLE IF NOT EXISTS agents (
        id                text PRIMARY KEY,
        user_id           text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name              text NOT NULL,
        -- The canonical /api/listings query string, so the digest job and the
        -- site filter with the exact same parser.
        query             text NOT NULL,
        active            boolean NOT NULL DEFAULT true,
        created_at        timestamptz NOT NULL DEFAULT now(),
        last_run_at       timestamptz,
        unsubscribe_token text NOT NULL
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id)`;
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_unsub ON agents(unsubscribe_token)`;

    // What each agent has already been mailed, so the digest diff happens in
    // SQL and a bump never re-notifies.
    await tx`
      CREATE TABLE IF NOT EXISTS agent_notified (
        agent_id      text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        listing_group text NOT NULL,
        sent_at       timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (agent_id, listing_group)
      )`;

    // Moderation state for landlord-authored listings. dataVersion() reads
    // max(updated_at) and Postgres does not auto-touch it, so EVERY update on
    // this table must set updated_at = now() itself.
    await tx`
      CREATE TABLE IF NOT EXISTS user_listings (
        listing_group   text PRIMARY KEY REFERENCES posts(legacy_id) ON DELETE CASCADE,
        user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        -- 'live' | 'flagged' | 'rejected' | 'deactivated'
        status          text NOT NULL,
        spam_verdict    jsonb,
        -- Last "your listing is hidden" warning, so the worker mails once per
        -- staleness, not once per night.
        stale_warned_at timestamptz,
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now()
      )`;
    await tx`CREATE INDEX IF NOT EXISTS idx_user_listings_user ON user_listings(user_id)`;

    // Manual listings share posts/listings with the scraper; `source` is how
    // extraction, clustering and rederive keep their hands off landlord rows.
    await tx`ALTER TABLE posts ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'facebook'`;
    await tx`ALTER TABLE listings ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'facebook'`;

    // A post Facebook no longer serves logged-out. `deleted_at` is terminal —
    // nothing ever clears it, because the check only ever asks a question whose
    // yes is permanent — and the row itself stays for the archive: hiding
    // happens in the query, so priceSeries and every later analysis still count
    // the rent a since-deleted post asked.
    await tx`ALTER TABLE posts ADD COLUMN IF NOT EXISTS deleted_at timestamptz`;
    await tx`ALTER TABLE posts ADD COLUMN IF NOT EXISTS checked_at timestamptz`;
    // Partial: a dead post is never re-probed and a landlord's row never is at
    // all, so the index carries only the rows the checker actually queues.
    await tx`CREATE INDEX IF NOT EXISTS idx_posts_link_check ON posts(checked_at NULLS FIRST)
             WHERE source = 'facebook' AND deleted_at IS NULL`;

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

    // Facebook groups suggested by visitors on /grupper. Deliberately NOT wired
    // to GROUP_URLS: that array is code, a new entry needs a deploy, and it buys
    // a ~14-day cold start of up to 300 posts against a hard $29/month Apify
    // cap (src/config.ts). /admin/grupper only marks a row; a human adds the
    // line. No index — the admin list is the only reader and it caps at 200.
    await tx`
      CREATE TABLE IF NOT EXISTS group_suggestions (
        id         text PRIMARY KEY,
        -- Canonicalised to https://www.facebook.com/groups/<id> at the boundary,
        -- so counting how often one group was suggested is an equality test.
        url        text NOT NULL,
        note       text,
        -- Only set when the suggester happened to be logged in; the box works
        -- without an account, so most rows have none.
        user_id    text REFERENCES users(id) ON DELETE SET NULL,
        -- 'new' | 'handled' | 'rejected'
        status     text NOT NULL DEFAULT 'new',
        created_at timestamptz NOT NULL DEFAULT now()
      )`;

    // Problems visitors report on a listing — "opslaget findes ikke længere"
    // and friends. Rows are never deleted: 'hidden' is what takes the lejemål
    // out of the grid (queryListings reads it; the price series deliberately
    // does not), and 'dismissed' is the admin saying the report changed
    // nothing — which is also the undo for a hide.
    //
    // updated_at is part of the ETag basis, exactly like user_listings: Postgres
    // does not auto-touch it, so EVERY update here must set it by hand or a hide
    // never busts the /api/listings cache and the listing stays in every warm one.
    await tx`
      CREATE TABLE IF NOT EXISTS listing_reports (
        id            text PRIMARY KEY,
        -- The cluster, resolved from whatever copy id the reporter was looking
        -- at. Cascades with the canonical post, the way listings does.
        listing_group text NOT NULL REFERENCES posts(legacy_id) ON DELETE CASCADE,
        -- One of the allowlist in server.ts; anything free-form is the note.
        reason        text NOT NULL,
        note          text,
        -- Only set when the reporter happened to be logged in; the form works
        -- without an account, so most rows have none.
        user_id       text REFERENCES users(id) ON DELETE SET NULL,
        -- 'new' | 'hidden' | 'dismissed'
        status        text NOT NULL DEFAULT 'new',
        created_at    timestamptz NOT NULL DEFAULT now(),
        updated_at    timestamptz NOT NULL DEFAULT now()
      )`;
    // Every listings request asks whether this cluster has a 'hidden' report.
    await tx`CREATE INDEX IF NOT EXISTS idx_listing_reports ON listing_reports(listing_group, status)`;

    // 'da' | 'en' | null. On the row and not in localStorage because the SERVER
    // writes in it too: 70-odd error strings and every mail, and a mail cannot
    // read a browser. NULL means "not chosen yet" — a welcome step that was
    // skipped — and falls back to Accept-Language; a NOT NULL DEFAULT would
    // claim a choice the user never made.
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS lang text`;

    // Mail om nye lejemål is the one paid thing on boligher, and ONE column
    // answers for it: has this account mail to and including today? No
    // is_trialing, no plan, no status enum that can drift from what Stripe
    // thinks. Only Stripe's webhook writes it, a month at a time; NULL means
    // the account has never paid, and a date in the past is a lapsed one.
    // The digest gates on it, and so does turning a bell on (server.ts).
    //
    // There was a 14-day trial until 2026-09-02, started here by the cron at
    // the first saved search with mail on. Removed on request: mail is paid
    // from the first day, and the bell is the teaser.
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS mail_paid_until timestamptz`;
    // Set once, when a Checkout session first completes, so the portal can
    // find the customer again. It is also the answer to "has this account ever
    // paid", which is what tells a lapsed subscriber from one that never did.
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id text`;
    await tx`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_customer
      ON users(stripe_customer_id) WHERE stripe_customer_id IS NOT NULL`;
    // Left behind by the trial's lapse mail, which went with the trial.
    // Nothing reads it; dropping a column is not worth a migration.
    await tx`ALTER TABLE users ADD COLUMN IF NOT EXISTS mail_lapse_mailed_at timestamptz`;

    // Whether the landlord wants to be written to through boligher. It sits
    // HERE and not in listings.data on purpose: the LLM is never asked about
    // it, so it needs no schema entry, no prompt clause and no SCHEMA_VERSION
    // question — and a scraped row can never accidentally carry it, because
    // only a row in this table can. The same rule as every other column here
    // applies: an UPDATE must set updated_at = now() by hand, or the ETag
    // never busts and the old contact block stays in every warm cache.
    await tx`ALTER TABLE user_listings ADD COLUMN IF NOT EXISTS contact_chat boolean NOT NULL DEFAULT false`;

    // A conversation between one lejer and the udlejer of one lejemål.
    //
    // owner_id is denormalised off user_listings so "my threads" is one index
    // hit rather than a join through it for every render; it is written once,
    // at creation, and a listing does not change hands.
    //
    // Read state is TWO TIMESTAMPS rather than a flag per message: unread is
    // "messages newer than my stamp that I did not send myself", which is one
    // range scan and needs no row written per message read. It is also what
    // makes the mail rule free — see sendMessage() in src/messages.ts.
    //
    // The cascade off posts is deliberate: deleting a lejemål deletes the
    // conversations about it. An inbox full of threads about homes that no
    // longer exist is worse than no history, and the owner has "deaktivér",
    // which keeps both. FRESH_DAYS never deletes a posts row, so this only
    // ever fires on an explicit delete.
    await tx`
      CREATE TABLE IF NOT EXISTS conversations (
        id              text PRIMARY KEY,
        listing_group   text NOT NULL REFERENCES posts(legacy_id) ON DELETE CASCADE,
        owner_id        text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tenant_id       text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at      timestamptz NOT NULL DEFAULT now(),
        -- Not derived from messages: the list sorts on it, and a max()
        -- subquery per row is free at thirty threads and not at thirty thousand.
        last_message_at timestamptz NOT NULL DEFAULT now(),
        owner_read_at   timestamptz,
        tenant_read_at  timestamptz
      )`;
    // One thread per (lejemål, lejer). Writing about a second lejemål is a
    // second thread: the subject is the home, not the person.
    await tx`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_pair ON conversations(listing_group, tenant_id)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations(owner_id, last_message_at DESC)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_conversations_tenant ON conversations(tenant_id, last_message_at DESC)`;

    await tx`
      CREATE TABLE IF NOT EXISTS messages (
        id              text PRIMARY KEY,
        conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        sender_id       text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body            text NOT NULL,
        -- (3) — MILLISECONDS, and the only column here that is pinned. This
        -- value leaves as an ISO string and comes back as the poll's ?efter=,
        -- and an ISO string carries milliseconds while the default timestamptz
        -- stores microseconds. At full precision every poll re-fetched the
        -- message it had just been given: .857922 is greater than the .857 it
        -- was told about. Truncating in the WHERE would work and would cost the
        -- index; storing what the wire can carry costs nothing.
        created_at      timestamptz(3) NOT NULL DEFAULT now()
      )`;
    // Serves both the thread read and the "?efter=" poll, which is the same
    // scan with a tighter lower bound.
    await tx`CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(conversation_id, created_at)`;

    // The behaviour log behind /admin/adfaerd — see src/events.ts for what a row
    // may hold and, more to the point, what it may not: no IP, no user id, no
    // search text, no full referrer. view_id lives one page load in the
    // browser's memory and links nothing across pages.
    await tx`
      CREATE TABLE IF NOT EXISTS events (
        id       bigserial PRIMARY KEY,
        at       timestamptz NOT NULL DEFAULT now(),
        name     text NOT NULL,
        page     text NOT NULL,
        view_id  text,
        device   text NOT NULL,
        source   text,
        host     text,
        props    jsonb NOT NULL DEFAULT '{}'
      )`;
    // Every panel bounds by day and most filter by name; the funnel groups the
    // front page's rows by view_id inside that bound.
    await tx`CREATE INDEX IF NOT EXISTS idx_events_name_at ON events(name, at)`;
    await tx`CREATE INDEX IF NOT EXISTS idx_events_at ON events(at)`;
    // Option B (2026-10-14): two random numbers the browser keeps ONLY after
    // the visitor says yes — see public/track.js. Null for everyone else.
    await tx`ALTER TABLE events ADD COLUMN IF NOT EXISTS visit_id text`;
    await tx`ALTER TABLE events ADD COLUMN IF NOT EXISTS visitor_id text`;
    await tx`CREATE INDEX IF NOT EXISTS idx_events_visit ON events(visit_id) WHERE visit_id IS NOT NULL`;
    // Cloudflare's country code on page views (2026-10-19). The code, never
    // the IP it was worked out from.
    await tx`ALTER TABLE events ADD COLUMN IF NOT EXISTS country text`;

    // Messages from the closing notice; see src/feedback.ts. No user_id on
    // purpose: the notice says the message is anonymous.
    await tx`
      CREATE TABLE IF NOT EXISTS feedback (
        id         text PRIMARY KEY,
        text       text NOT NULL,
        -- 'da' | 'en': the language the notice stood in when it was sent.
        lang       text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`;

    // Each production service's latest Railway deployment event, from the
    // webhook; see src/deploy-health.ts. One row a service, only ever moved to
    // a newer event: Railway does not deliver them in order.
    await tx`
      CREATE TABLE IF NOT EXISTS deploy_status (
        service text PRIMARY KEY,
        status  text NOT NULL,
        at      timestamptz NOT NULL
      )`;

    // Street addresses the rent map has looked up; see src/geocode.ts. A NULL
    // lat is Nominatim's "not found", kept so the address is not asked again.
    await tx`
      CREATE TABLE IF NOT EXISTS geocodes (
        query        text PRIMARY KEY,
        lat          double precision,
        lon          double precision,
        looked_up_at timestamptz NOT NULL DEFAULT now()
      )`;
  });
}
