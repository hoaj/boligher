# Ingest cadence — what it costs to run more often

> **Since December 2026 the posts no longer come from Apify** but from the
> facebook-groups CLI (`src/facebook-groups.ts`), through a Webshare residential
> proxy billed by the gigabyte: 13.7 MB a cycle for all ten groups, measured
> 2026-12-06 with an empty Chrome cache, so an extra daily cycle costs at most
> about 0.4 GB a month. The cache is kept on the worker's volume (DEPLOY.md §4),
> where a warm reading measured about 0.5 MB. There is no per-post price
> and no empty-run marker any more; since 2026-12-08 the empty-streak backoff
> counts runs with no post in the window, which rests the quiet groups (and
> the night) to save proxy traffic. In production, with the proxy pinned to
> Denmark, a reading averaged 0.77 MB on 2026-12-08/09 (155 readings, 26% of
> group-cycles resting): about 4 GB a month, the Webshare 5 GB plan. Each
> reading logs its own traffic (`N KB proxy traffic`) since CLI 0.1.1. The
> Apify measurements below are history: they explain the watermark and the
> floor.

Everything here was measured against production in August 2026, not read off a
price list. Read it before changing the worker cron; the numbers decide the
answer and most of the intuitions are wrong.

## Where we are

| | |
|---|---|
| Cron | `0 * * * *` UTC since 2026-12-07 — every hour, 24 cycles a day, all 10 groups every cycle; agent mail and link checks only 07–22 UTC (`inDayWindow`). Until then `0 7-22 * * *`, 16 cycles, which the numbers below are about |
| The window in Danish time | 09–00 in summer, 08–23 in winter |
| Window lower bound | `min(watermark + 1s, last_run_at − FLOOR_MS)`, `FLOOR_MS` = 0 — nothing is re-bought |
| Apify | modelled ~$329/yr, ~$27.4/mo — **measured $1.12/day = $33.6/mo** (22–28 Aug 2026) |
| Apify cap | `maxMonthlyUsageUsd` 41, of which 29 is the plan's credit; cycle runs 11th → 10th, not the calendar month |
| Mean listing age at first appearance | 0.75 h for a post made inside the window, 1.1 h across the whole day — modelled on the real posting histogram until the window has run 48 h |
| Daily jobs (mail, cost, prune) | only on the hour-07 UTC cycle — the window's first slot |

**Railway's cron is UTC and has never heard of summer time, so the window slides
an hour every autumn.** 07–22 UTC is 09–00 Danish from late March to late
October and 08–23 Danish for the rest of the year; the morning agent mail
likewise moves from 09:00 to 08:00. That is not a bug to fix in November, and
fixing it would mean two cron strings and a date to switch them by hand.

## The cost model

Apify bills `$0.005 × posts + $0.001 × runs`. Verified to the cent against the
real invoice: 15 Aug was 186 posts across 9 runs = $0.939, billed $0.9392.
`ACTOR_USD_PER_POST` in `src/config.ts` said 0.007 until 2026-08-15; the
date-filter add-on stopped being charged when the account moved FREE → BRONZE
on 2026-08-12.

Three terms, and only one of them grows with cadence:

```
base    148.5 billed posts/day × $0.005 × 365           = $271/yr   fixed
re-bill (none — FLOOR_MS = 0 since 2026-08-18)          = $0
run fee cycles/day × 10 groups × $0.001 × 365           = $3.65/yr per cycle
```

**One extra daily cycle across all 10 groups costs $3.65/yr.** That is the whole
model. Everything below is arithmetic on that number.

**The base term hides a second cadence-scaled cost: empty-run markers.** A run
whose window holds nothing new still returns one dataset item — `{"error":
"no_items"}` — and Apify bills it at the full $0.005 post rate (verified against
`usageTotalUsd` per run, 2026-08-21: a marker-only run costs $0.006). One marker
per quiet (group, cycle) pair means an extra daily cycle adds up to 10 markers a
day, ~$18/yr — five times the run fee the model names. Measured 19–21 Aug, the
markers are 63–83 of the daily billed items, roughly $130/yr of the bill.
Genuine re-buys of known posts are zero (measured 19–21 Aug: 1 post in three
days). Any cadence arithmetic must count $0.006, not $0.001, as the price of a
quiet cycle per group. Since 2026-08-21 `ingest_group_runs` carries them in
their own `markers` column and `fetched` holds only real posts (backfilled from
Apify's run archive), so the admin funnel's Hentet is honest and the price
formula reads `fetched + markers`. What can and cannot be done about the
markers is written out in "The marker bill, and every exit that was checked"
below; the answer that shipped is the empty-streak backoff.

There is no re-bill term any more. `FLOOR_MS` was 20 minutes until 2026-08-18
and re-bought the ~6 minutes between itself and the actor's visibility horizon,
about $0.93/yr per daily cycle; at zero the window opens at the watermark and
buys nothing twice. What that gives up is in "Evidence behind the floor" below.

The floor is still measured from `last_run_at` rather than the watermark, so a
future non-zero value cannot re-buy a quiet group's busiest hours. A watermark
can be days old, and subtracting from it is what the old `watermark − 6h`
overlap did, at 40–66 already-known posts a night — that one multiplied with
cadence, which is why the clock anchor matters even at zero.

## What each cadence costs

| Cadence | Cycles/day | $/yr | $/mo | Under the old $29 ceiling? | Mean listing age |
|---|---:|---:|---:|---|---:|
| every 3 h | 8 | $300 | $25.0 | yes | 1.75 h |
| every 2 h — until Aug 2026 | 12 | $315 | $26.2 | yes | 1.21 h |
| every 90 min | 16 | $329 | $27.4 | yes | 1.00 h |
| **every hour, 07–22 UTC — current** | **16** | **$329** | **$27.4** | **yes** | **0.75 h in the window, 1.1 h overall** |
| every hour, flat | 24 | $359 | $29.9 | **no** | 0.75 h |
| every 30 min | 48 | $446 | $37.2 | **no** | 0.50 h |

For a flat cadence mean age is `cycle/2 + 0.25 h`; the quarter hour is the
actor's visibility horizon and no cadence removes it.

**Only one row is not flat, and it is the one we run.** A window buys hourly
freshness at 90-minute money: cost counts cycles, not spacing, so 16 cycles
crammed into 07–22 UTC bill exactly what 16 evenly spread ones do, while flat
hourly needs 24 and lands $11/yr over the ceiling. The price is paid by posts
made at night, which wait for the 07 cycle instead of the next one. Measured
over the last 60 days of `posts`, **7.7% of Facebook posts are stamped between
22 and 06 UTC** and 92.3% fall inside the window — so the window covers where
the corpus actually is, and the 1.1 h overall mean is 0.75 h for nine posts in
ten and a night's wait for the tenth.

Flat 90 min is the other way to spend the same $329: 1.00 h for everyone,
nobody at 0.75 h. Choosing between them is a judgement about who is reading at
03:00, not an arithmetic question — the bill is identical.

## The ceiling is the real constraint

`maxMonthlyUsageUsd` on the Apify account is **41** since 2026-08-29, confirmed
live at `/v2/users/me/limits`. It is a hard cap: runs are rejected once it is
reached, so ingest goes dark for the rest of the billing cycle — silently, from
our side. It was 29 until that day, and the arithmetic in this file still
argues from 29 — none of those numbers changed, only the roof over them.

**The cap is a spend limit, not the plan's credit, and the two are now
different numbers.** `plan.monthlyUsageCreditsUsd` is **29** — what the STARTER
subscription covers — and spend between 29 and 41 is billed on top. A dashboard
that shows only one of them either hides the wall or calls paid usage free;
`/admin/forbrug` names both, and `src/usage.ts` carries `creditUsd` and
`limitUsd` for exactly that reason.

**The billing cycle is NOT the calendar month.** It anchors on the signup day:
11 Aug – 10 Sep, confirmed at `monthlyUsageCycle`. So "will we last the month"
is the wrong question — the one that matters is how many days remain until the
cycle turns, which can be ten days after the month does. Hitting the cap on
31 August means dark until 11 September, and with `FRESH_DAYS` at 7 the front
page empties out around the seventh day of that.

$29/mo is $348/yr. Base data alone is $271/yr ($22.6/mo), so at the old cap
there was only **$6.4/mo of headroom** to spend on cadence.

**That capped the day at 16 cycles** — flat 90 minutes, or hourly inside a
16-hour window, which is the same money for the same count. Anything faster
needs the limit raised, which is real money above the subscription, not a code
change.

**Measured, the cost model above is ~20% light.** Over 22–28 Aug 2026 the
account spent **$1.12/day = $33.6 per 30-day cycle**, against the $27.4/mo this
file computes — ~198 billed items a day where the model assumes 148.5. The cadence
comparisons are still right *relative to each other*; the absolute figures are
not, and a plan that fits $29 on paper does not fit it in practice. That is
what the raise to 41 bought. Re-measure from `/admin/forbrug` before quoting
any $/mo number here.

## Do not tier the groups

The obvious idea — poll the two busiest groups often and let the tail lag — does
not survive the arithmetic. Volume is skewed (LedigeLejlighederKBH 52/day and
boliger.koebenhavn 36/day carry 71% of the corpus; the four quiet groups carry
18/day between them), but the cost is dominated by the base term, which tiering
cannot touch. Tiering only saves run fees, and run fees are $0.001.

Worked example, 30 min on the top two, 2 h on the middle three, 6 h on the tail.
The tiered column was measured at nine groups and is left as measured; the tenth
group only widens the gap in the same direction, because tiering saves run fees
and a tenth group makes run fees larger for the flat schedule too:

| | Tiered 30 min | Flat 90 min |
|---|---:|---:|
| $/yr | $362 | **$329** |
| $/mo | $30.1 | **$27.4** |
| Mean listing age | 1.05 h | **1.00 h** |
| Config surface | a per-group interval table + a modulo test in `fetchGroup` | one cron string |

Flat 90 min is cheaper, fresher and simpler. **Tiering is dominated at every
budget we can actually afford.** It would only start to pay if the run fee rose
or the group count grew several times over.

**Caveat, 2026-08-21: the arithmetic above prices a quiet cycle at $0.001 and
that number is wrong** — the no_items marker makes it $0.006 (see the cost
model). That does not resurrect the interval table: what shipped instead is the
empty-streak backoff below, which is tiering driven by the run log rather than
by configuration, with no table and no modulo test.

## The marker bill, and every exit that was checked

The problem, precisely: **31% of billed items are not posts.** A run whose
window holds nothing new returns exactly one `{"error": "no_items"}` item and
the actor charges its "post" event for it — $0.005, same as a real post —
measured over 48 h on 2026-08-21: 519 billed items = 355 real posts + 163
markers + 1 textless. At 16 cycles × 10 groups that is 63–83 markers a day,
roughly $130–150/yr, and the four quiet groups (empty in 10–11 of 16 cycles)
produce most of them. Every exit was explored the same day; keep this list so
nobody re-walks the dead ends:

- **An actor input that suppresses the marker: does not exist.** The input
  schema holds startUrls, resultsLimit, viewOption, search fields and
  onlyPostsNewerThan — nothing else. Checked against the live build.
- **Complaining to Apify: sanctioned, not a bug.** Apify's own pay-per-event
  documentation tells actor developers to push an error item for an empty
  search *and charge for it*, "to prevent users running your Actor for free" —
  the run did spend resources discovering the emptiness. A polite ask for a
  cheaper error-item tier costs nothing but expect "working as intended".
- **Another actor: nothing wins.** Every Facebook-group actor in the store is
  pay-per-event (checked all 22). The only candidate that beats the current
  bill is memo23 ($0.0015/post, but $0.008/start — 8× ours) and only when all
  10 groups share one run per cycle, ~$210/yr — paid for with a different
  output schema (the whole dedup/bump layer is built on the current one), a
  shared date filter that re-buys the overlap every cycle, and an actor with
  2% of the user base. Judged not worth the migration risk for ~$120/yr.
- **Batching our 10 groups into one run of the current actor: dead.**
  `onlyPostsNewerThan` is one value per run, and the group watermarks are days
  apart — the window would open at the oldest watermark and re-buy every post
  after it, every cycle, for every busier group in the batch. That is the
  `watermark − 6h` disease with a new name.

**What shipped: the empty-streak backoff** (`backoffDecision` in
`src/jobs/ingest.ts`). A group whose last 3 successful runs were all
marker-only is asked every 2 hours instead of every cycle; at 6 straight empty
runs, every 4 hours. The streak is read from `ingest_group_runs` (a failed run
neither counts nor resets; a skipped cycle writes no row, so the streak stands
until a real run settles it), the first real post resets everything, and the
watermark is untouched by a skip — the next run's window still opens at
watermark + 1s, so a post in a resting group is delayed, never lost. The price
is that the quiet groups' 4-9 posts/day can wait up to 2-4 h instead of 1 h.
The knobs (3 -> 2 h, 6 -> 4 h, 10 min slack) live in `backoffRestMs` with the
reasoning; the `[done]` line prints `N grupper hviler`, and a cycle where every
group runs prints nothing new.

**Measured after three days, and it saves a fifth of what was predicted.**
Cycles now log 7-9 group runs instead of 10 — the mechanism does exactly what
it says — but markers only fell from ~82/day to ~70/day: **~$22/yr, not the
$60-90/yr estimated when it was written.** The estimate assumed a quiet group's
empty cycles arrive in long consecutive runs. They do not. Of 204 empty runs in
the three days after it shipped, **81 (40%) were the first empty run after a
run that found posts** — a streak rule can never avoid those, because running
is how the emptiness is discovered — and every streak that does form pays its
first three markers before the rest begins. The four quiet groups each still
buy ~24 markers per three days, against 30-37 before.

Do not "fix" this by dropping the threshold to 1 or 2 without doing the
arithmetic first: at threshold 1 every group rests after any single empty
cycle, which is a 2-hour cadence for the whole site on the days the corpus is
slow, and the 40% first-empty term survives regardless. The remaining marker
bill (~$130/yr, minus this) is best read as the standing price of asking ten
groups sixteen times a day whether anything is new — the honest lever on it is
dropping a group, which the admin funnel's Tomme column now prices.

## Before dropping below one hour

Three things must change, and the first one is silent if you forget it.

### 1. The daily-jobs gate needs the minute

`src/jobs/ingest.ts` gates mail and photo pruning on
`runStarted.getUTCHours() === DAILY_JOBS_UTC_HOUR`. That is exactly one slot a
day only while the cron fires at most hourly. `*/30` hits **both 07:00 and
07:30**, so every agent subscriber gets two digests every morning.

Fix: test the minute too, or keep the cron hourly and add a separate sub-hourly
cron for the fetch alone.

Whatever the cron becomes, it must still contain the gate hour, today **07** —
the constant moved from 05 when the schedule became a window, because 05 is
outside 07–22 and a gate the cron never reaches never opens: no digests, no image
prune, and no error anywhere to notice it by. The cost reading runs every cycle
and is not on the gate. Trimming the
window's front (`0 9-22`) breaks it exactly as `0 */2` would have broken hour 05.
Move the window, move `DAILY_JOBS_UTC_HOUR` with it — the first slot of the new
window, so the mail stays a morning mail. Every cycle logs `[daily] running` or
`[daily] skipped — hour 13 UTC, gate at 7`, which is what a broken binding looks
like in the worker log — the process cannot read its own cron, so a printed
expectation is all the detection there is.

### 2. Raise `maxMonthlyUsageUsd` first

Do it before the cron, not after. Order matters: an over-limit account fails
runs, and a failed run leaves the watermark alone but does not tell anyone.

30-minute cadence needs roughly $40/mo of headroom. Budget ~$450/yr, up from
$329 — a 37% increase for 0.6 h of freshness on listings that stay visible for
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
At one hour that means 20 minutes, at 30 minutes 10, and `FETCH_CONCURRENCY` is
4 against 10 groups, so three waves of Apify calls already eat several of them.

The baseline the hourly window starts from: over the 14 days to 18 Aug 2026, 38
completed runs averaged 2.2 min, p90 5.7 min, worst 12.5 min. The worst case
fits inside 20 minutes with 1.6× to spare — and Railway skips a cron slot
outright while the previous container is still Active, so a cycle that overruns
does not overlap, it silently costs the next hour.

## Do not touch

- **`FETCH_CONCURRENCY = 4`.** It is 4 because the Apify account allows
  16384 MB of actor memory and each run asks for 4096. A fifth simultaneous
  launch is rejected outright, which is how two groups once went silently
  unfetched every night. `src/db/pg.ts` also caps the PG pool at 5.
- **`FLOOR_MS` in response to cadence.** It is zero, and if it is ever raised
  again it should be sized to the actor's visibility horizon — a property of
  Facebook that does not change when the cron does. It costs ~$1.86/yr per
  minute above the horizon. The one reason to raise it is the canary below
  failing, or listings going missing with no trace.
- **The date filter.** Dropping `onlyPostsNewerThan` bills $0.0039/post instead
  of $0.005, but then every cycle pays `resultsLimit` whether or not anything is
  new: $821/yr at 12 cycles, and unlike the base term it multiplies with
  cadence — against $329 today.

## The canary

Run this 48 hours after any cadence change. It is the only detector for the one
failure mode the floor does not cover — a group that holds posts in an approval
queue and stamps them at submission rather than at approval.

```sql
SELECT group_url,
       count(*) AS n,
       count(*) FILTER (WHERE first_seen_at - posted_at > interval '120 minutes') AS late,
       round(extract(epoch FROM min(first_seen_at - posted_at)) / 60) AS freshest_min
FROM posts
WHERE source = 'facebook' AND first_seen_at > now() - interval '48 hours'
  AND extract(hour FROM posted_at AT TIME ZONE 'UTC') BETWEEN 6 AND 21
GROUP BY 1 ORDER BY 2 DESC;
```

The hour clause is not optional under a window: a post stamped at 23 UTC is not
seen until 07 and is late by construction, so without it 7.7% of the corpus
drowns the signal the query exists to find. Posts from 06 to 21 UTC are the ones
the cron can actually catch within its own hour.

**Pass:** `late` is 0, or under 1% of `n`, on every group, and `freshest_min` is
at most 30 on every group with `n >= 20`.

**Fail:** one group's `freshest_min` never drops below ~30 while its peers sit
at 5–25. That group is approval-gated with submit-time stamps. Raise `FLOOR_MS`
(global, ~$1.86/yr per minute) or give that one group a wider window. No other
group needs to change.

Adjust the `120 minutes` threshold to roughly the cycle length plus an hour, and
the hour clause to the window itself, when the cadence changes.

## Evidence behind the floor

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
covered the entire observed spread.

**The floor was set to 0 on 2026-08-18.** The evidence above is why that is
defensible: 0 inversions in 749 warm-run posts, and the single late arrival in
1096 cold-start posts was a 1-minute race at the scrape instant. It saves
$14.9/yr at 16 cycles. What it costs is that the one failure mode left — a post
made visible after a post written later than it — is now silent and permanent
rather than absorbed. Nothing logs a post that was never fetched.

If listings are reported missing with no trace, raise this first: 8 minutes
covers the measured spread, 20 was the old belt-and-braces value. Re-run the
canary before and after, because that is the only instrument that would see it.
