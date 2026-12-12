# The website and the worker

Reads Facebook housing posts for greater Copenhagen with the facebook-groups CLI
(https://github.com/hoaj/facebook-groups-plugin) and landlords' own lists of homes with one CLI each
(`../skills/`), dedupes them, extracts a
filterable schema with an LLM, and serves a Danish filtering site.

Live at **https://boligher.dk**. Bun + TypeScript, Postgres and S3 on Railway.
`ARCHITECTURE.md` has the shape, `DEPLOY.md` the infrastructure, `../AGENTS.md` the
traps that cost money or hours.

## Setup

```sh
bun install
cp .env.example .env   # then fill in both keys
```

| Variable | Where from |
| --- | --- |
| `SITE_CLI_PROXY` | the Webshare rotating residential proxy pinned to Denmark, `http://user-DK-rotate:password@p.webshare.io:80` (https://dashboard.webshare.io → Endpoint Generator); Facebook walls a datacenter address, and an exit in another country each reading gets another language's scripts, which the Chrome cache then misses (about 4 MB a miss against 0.5 MB a warm reading) |
| `FACEBOOK_GROUPS_BIN` | optional, the facebook-groups CLI binary from its releases; defaults to `facebook-groups` on the PATH, where `Dockerfile.worker` puts it. Each landlord's CLI has one too (`HEIMSTADEN_BIN`, …), built with `cd ../skills/heimstaden/cli && bun install && bun build.ts bun-darwin-arm64 ../bin/heimstaden` |
| `APIFY_TOKEN` | optional, reads no posts: only the old Apify spend on `/admin/forbrug`, from before December 2026 |
| `DEEPINFRA_API_KEY` | https://deepinfra.com/dash/api_keys |
| `BOLIGHER_MODEL` | optional, defaults to `google/gemma-4-31B-it` |
| `DATABASE_URL` | Railway Postgres; see `../AGENTS.md` for the local proxy |
| `S3_*` | `railway bucket credentials --bucket boligher-images --json` |

## The pipeline

```sh
bun run ingest     # the whole cron job: fetch → dedupe → images → extract
bun run extract    # extraction only, for rows still pending
bun run rederive   # recompute derived from stored extractions — no API calls
bun run seed       # load data/posts-*.json into Postgres — no Facebook reading
bun run dev        # http://localhost:4173
bun run typecheck  # must pass before anything ships
bun run test       # the app's tests; at the repo's root it runs the sources'
```

`ingest` is what the worker runs every hour. Every stage is
independently re-runnable and idempotent: `extract` only calls the model for
listings that are new, whose text changed, or whose `SCHEMA_VERSION` is behind —
bump that constant in `src/schema.ts` to force a full re-extract of the corpus.

Use `seed` and `rederive` while developing. Both are free; `ingest` uses the
proxy (about 0.7 MB a group) and bills DeepInfra on every run.

## How deduplication works

One room reaches the feed several times: the original post, reshares of it by
housemates, and bumps months later. Three layers handle it:

1. **`resolveText`** (`src/dedup.ts`) — a reshare's body lives in
   `sharedPost.text`, and a *bump* carries both a one-line wrapper and the
   original listing. Both are kept, wrapper first, because updated deadlines get
   announced in the wrapper.
2. **`content_hash`** — exact match on normalized text (casing, emoji,
   punctuation and whitespace stripped). Texts under 100 characters are never
   hashed together, so two people posting "Kom og bo med os" stay separate.
3. **`clusterListings`** (`src/store.ts`, with the shingle/Jaccard helpers in
   `src/similarity.ts`) — 5-word shingles + Jaccard ≥ 0.6 over a 60-day
   window, unioned. This is what catches lightly-edited reposts:
   the three copies of the Småland room differ by a typo and a changed viewing
   time, so they are 98.8% similar rather than identical.

Each cluster is named after its **earliest** post — the author who actually has
the room — and the UI shows `slået op 3×`.

## Bumped vs listed

`posts.posted_at` is when a post hit the feed; `posts.listed_at` is when the
listing was originally written. For a bump those differ by weeks — the Placebo
listing in the sample was written 2026-06-28 and bumped 2026-08-07. Sorting and
"days ago" use `listed_at`, so a 40-day-old room can't masquerade as new.

## Extraction

One call per *listing* (not per post), `generateObject` against a Zod schema in
`src/schema.ts`, with the prompt in `src/prompt.ts`. The model never does
arithmetic: it reports parts (`deposit.months`, `monthly_extras[]`,
`rent.covers`) and `src/derive.ts` computes totals, resolves an ambiguous rent
scope by kr/m² plausibility, and flags outliers.

Failures land in the `extraction_failures` table with the error text rather than
disappearing:

```sh
bun -e 'import{sql}from"./src/db/pg";console.log(await sql`SELECT * FROM extraction_failures`)'
```

A post the model cannot parse has a 7-day cooldown, so a permanently unparseable
listing is not re-paid for every night.

## Filtering

`in_scope` gates the UI to actual Copenhagen-area room/home offers — the boat
sailing to Tenerife, the Djursland commune and pure bumps are extracted but
excluded, and remain inspectable in the `listings` table.

Every numeric and date filter has an **"include unknown"** escape hatch, on by
default. With LLM extraction "unstated" is the most common value for half these
fields; without the toggle, setting a max rent silently deletes every listing
whose price the model couldn't read. The inverse exists as an explicit opt-in:
a quality gate that keeps only listings stating a price, a housing form and an
area.

Expiry is never stored — `expires_on` holds the deadline as a value and the
query compares it to today, so a listing lapses the morning its deadline passes
with no re-extraction and no cron.

## Adding more groups

Add URLs to `GROUP_URLS` in `src/config.ts`. Each group adds about 20 seconds and
0.7 MB of proxy traffic to a cycle (`CADENCE.md` has what the plan has room for), plus a fraction of a cent per post for
extraction. Try a new group first with `facebook-groups post list --group <url>`:
the group must be public.
