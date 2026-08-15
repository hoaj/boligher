# Ingest cadence — what it costs to run more often

Everything here was measured against production in August 2026, not read off a
price list. Read it before changing the worker cron; the numbers decide the
answer and most of the intuitions are wrong.

## Where we are

| | |
|---|---|
| Cron | `0 1-23/2 * * *` UTC — 12 cycles a day, all 9 groups every cycle |
| Window lower bound | `min(watermark + 1s, last_run_at − FLOOR_MS)`, `FLOOR_MS` = 20 min |
| Apify | ~$325/yr, ~$27.1/mo |
| Mean listing age at first appearance | 1.2 h |
| Daily jobs (mail, cost, prune) | only on the hour-05 UTC cycle |

## The cost model

Apify bills `$0.005 × posts + $0.001 × runs`. Verified to the cent against the
real invoice: 15 Aug was 186 posts across 9 runs = $0.939, billed $0.9392.
`ACTOR_USD_PER_POST` in `src/config.ts` said 0.007 until 2026-08-15; the
date-filter add-on stopped being charged when the account moved FREE → BRONZE
on 2026-08-12.

Three terms, and only one of them grows with cadence:

```
base    148.5 billed posts/day × $0.005 × 365           = $271/yr   fixed
re-bill cycles/day × 0.51 posts × $0.005 × 365          = $0.93/yr per cycle
run fee cycles/day × 9 groups × $0.001 × 365            = $3.29/yr per cycle
```

**One extra daily cycle across all 9 groups costs $4.20/yr.** That is the whole
model. Everything below is arithmetic on that number.

The re-bill term stays flat per cycle because `FLOOR_MS` is measured from
`last_run_at`, not from the watermark. The re-bought slice is the ~6 minutes
between the floor (20 min) and the actor's visibility horizon (12–16 min), and
it does not care how often the cron fires. Under the old `watermark − 6h`
overlap it was 40–66 posts a night and would have multiplied by cadence — the
2-hourly schedule is cheaper than the old daily one for exactly this reason.

## What each cadence costs

| Flat cadence | Cycles/day | $/yr | $/mo | Under the $29 ceiling? | Mean listing age |
|---|---:|---:|---:|---|---:|
| every 3 h | 8 | $305 | $25.4 | yes | 1.75 h |
| **every 2 h — current** | **12** | **$325** | **$27.1** | **yes** | **1.21 h** |
| every 90 min | 16 | $338 | $28.2 | yes, barely | 1.00 h |
| every hour | 24 | $372 | $31.0 | **no** | 0.75 h |
| every 30 min | 48 | $473 | $39.4 | **no** | 0.50 h |

Mean age is `cycle/2 + 0.25 h`; the quarter hour is the actor's visibility
horizon and no cadence removes it.

## The ceiling is the real constraint

`maxMonthlyUsageUsd` on the Apify account is **29**, confirmed live at
`/v2/users/me/limits`. It is a hard cap: runs are rejected once it is reached,
so ingest goes dark for the rest of the billing cycle — silently, from our side.

$29/mo is $348/yr. Base data alone is $271/yr ($22.6/mo), so there is only
**$6.4/mo of headroom** to spend on cadence.

**That caps a flat schedule at 90 minutes.** Anything faster needs the limit
raised, which is real money above the subscription, not a code change.

## Do not tier the groups

The obvious idea — poll the two busiest groups often and let the tail lag — does
not survive the arithmetic. Volume is skewed (LedigeLejlighederKBH 52/day and
boliger.koebenhavn 36/day carry 71% of the corpus; the four quiet groups carry
18/day between them), but the cost is dominated by the base term, which tiering
cannot touch. Tiering only saves run fees, and run fees are $0.001.

Worked example, 30 min on the top two, 2 h on the middle three, 6 h on the tail:

| | Tiered 30 min | Flat 90 min |
|---|---:|---:|
| $/yr | $362 | **$338** |
| $/mo | $30.1 | **$28.2** |
| Mean listing age | 1.05 h | **1.00 h** |
| Config surface | a per-group interval table + a modulo test in `fetchGroup` | one cron string |

Flat 90 min is cheaper, fresher and simpler. **Tiering is dominated at every
budget we can actually afford.** It would only start to pay if the run fee rose
or the group count grew several times over.

## Before dropping below one hour

Three things must change, and the first one is silent if you forget it.

### 1. The daily-jobs gate needs the minute

`src/jobs/ingest.ts` gates mail, cost collection and photo pruning on
`runStarted.getUTCHours() === DAILY_JOBS_UTC_HOUR`. That is exactly one slot a
day only while the cron fires at most hourly. `*/30` hits **both 05:00 and
05:30**, so every agent subscriber gets two digests every morning.

Fix: test the minute too, or keep the cron on odd hours and add a separate
sub-hourly cron for the fetch alone.

Whatever the cron becomes, it must still contain hour 05 — `0 */2 * * *` fires
on **even** hours only and would mean the gate never opens at all, silently
stopping every digest, the cost snapshot and the image prune. This is why the
cron is `0 1-23/2`, not `0 */2`.

### 2. Raise `maxMonthlyUsageUsd` first

Do it before the cron, not after. Order matters: an over-limit account fails
runs, and a failed run leaves the watermark alone but does not tell anyone.

30-minute cadence needs roughly $40/mo of headroom. Budget ~$480/yr, up from
$325 — a 48% increase for 0.7 h of freshness on listings that stay visible for
14 days. Decide whether that trade is worth it before spending an evening on
the code.

### 3. `clusterListings()` becomes the bottleneck, not Apify

It re-shingles the whole 120-day window on every run — already noted as
deliberate debt in `CLAUDE.md`. Sub-second today, but it grows with the archive
and it multiplies by cadence. Apify cost is linear and predictable; this is the
term that will surprise you.

Watch it with:

```sql
SELECT started_at, finished_at - started_at AS duration
FROM ingest_runs ORDER BY started_at DESC LIMIT 20;
```

Rule of thumb: a cycle must never take more than a third of its own interval.
At 30 minutes that means 10 minutes, and `FETCH_CONCURRENCY` is 4 against 9
groups, so three waves of Apify calls already eat several of them.

## Do not touch

- **`FETCH_CONCURRENCY = 4`.** It is 4 because the Apify account allows
  16384 MB of actor memory and each run asks for 4096. A fifth simultaneous
  launch is rejected outright, which is how two groups once went silently
  unfetched every night. `src/db/pg.ts` also caps the PG pool at 5.
- **`FLOOR_MS` in response to cadence.** It is sized to the actor's visibility
  horizon, which is a property of Facebook and does not change when the cron
  does. It costs ~$1.86/yr per minute above the horizon. The one reason to
  raise it is the canary below failing.
- **The date filter.** Dropping `onlyPostsNewerThan` bills $0.0039/post instead
  of $0.005, but then every cycle pays `resultsLimit` whether or not anything is
  new: $821/yr against $325.

## The canary

Run this 48 hours after any cadence change. It is the only detector for the one
failure mode the floor does not cover — a group that holds posts in an approval
queue and stamps them at submission rather than at approval.

```sql
SELECT group_url,
       count(*) AS n,
       count(*) FILTER (WHERE first_seen_at - posted_at > interval '150 minutes') AS late,
       round(extract(epoch FROM min(first_seen_at - posted_at)) / 60) AS freshest_min
FROM posts
WHERE source = 'facebook' AND first_seen_at > now() - interval '48 hours'
GROUP BY 1 ORDER BY 2 DESC;
```

**Pass:** `late` is 0, or under 1% of `n`, on every group, and `freshest_min` is
at most 30 on every group with `n >= 20`.

**Fail:** one group's `freshest_min` never drops below ~30 while its peers sit
at 5–25. That group is approval-gated with submit-time stamps. Raise `FLOOR_MS`
(global, ~$1.86/yr per minute) or give that one group a wider window. No other
group needs to change.

Adjust the `150 minutes` threshold to roughly the cycle length plus an hour when
the cadence changes.

## Evidence behind the 20-minute floor

- The actor returns posts **strictly newest-first**: 0 inversions in 200 posts
  fetched with no date filter, 15 Aug 2026.
- Visibility horizon trails real time by **12–16 min**; the freshest post ever
  caught was 8.8 minutes old.
- **0 chronological inversions in 549** warm-run posts. Because the old buffer
  was 6 h, this rules out inversions of any depth up to 6 h, not just small ones.
- The 14-day cold start — uncensored by any buffer — found **1 late arrival in
  1096 posts**, and that one was a 1-minute race at the scrape instant.
- The one provably approval-gated group (`903433176531524`: 6 posts from 6
  authors stamped within 24 seconds, at 7.2 posts/day) has **never** produced an
  inversion. Facebook stamps `post.time` when a post becomes visible, not when
  it was written.

An inversion can never exceed the spread of the indexing delay, and 20 minutes
covers the entire observed spread. Setting `FLOOR_MS = 0` would save $11/yr and
would probably never lose a post; it is kept because the loss is silent and
permanent and $11 is below the noise in the bill.
