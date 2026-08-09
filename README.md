# boligher

Buys Facebook housing posts for greater Copenhagen via Apify, dedupes them,
extracts a filterable schema with an LLM, and serves a local filtering UI.

## Setup

```sh
bun install
cp .env.example .env   # then fill in both keys
```

| Variable | Where from |
| --- | --- |
| `APIFY_TOKEN` | https://console.apify.com/settings/integrations |
| `DEEPINFRA_API_KEY` | https://deepinfra.com/dash/api_keys |
| `BOLIGHER_MODEL` | optional, defaults to `zai-org/GLM-5.2` |

## The pipeline

```sh
bun run scrape     # buy the latest posts from Apify  → data/posts-*.json
bun run backfill   # load dumps into SQLite, dedupe   → data/boligher.sqlite
bun run extract    # LLM → structured listings
bun run dev        # http://localhost:4173

bun run pipeline   # all three, in order
```

Each stage is independently re-runnable and idempotent. `extract` only calls the
model for listings that are new, whose text changed, or whose `SCHEMA_VERSION`
is behind — bump that constant in `src/schema.ts` to force a full re-extract.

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
3. **`clusterListings`** (`src/cluster.ts`) — 5-word shingles + Jaccard ≥ 0.6
   over a 60-day window, unioned. This is what catches lightly-edited reposts:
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
bun -e 'import{db}from"./src/db";console.log(db.query("SELECT * FROM extraction_failures").all())'
```

## Filtering

`in_scope` gates the UI to actual Copenhagen-area room/home offers — the boat
sailing to Tenerife, the Djursland commune and pure bumps are extracted but
excluded, and remain inspectable in SQLite.

Every numeric and date filter has an **"include unknown"** escape hatch, on by
default. With LLM extraction "unstated" is the most common value for half these
fields; without the toggle, setting a max rent silently deletes every listing
whose price the model couldn't read.

## Adding more groups

Add URLs to `GROUP_URLS` in `src/config.ts`. Cost is roughly $2.60 per 1,000
posts at Apify plus a fraction of a cent per post for extraction.
