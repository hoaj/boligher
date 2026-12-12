# Ingest cadence — what it costs to run more often

The worker reads each Facebook group with our own scraper, the
[facebook-groups CLI](https://github.com/hoaj/facebook-groups-plugin)
(`src/facebook-groups.ts`): Google Chrome, signed out, through a Webshare
residential proxy. The proxy's plan is sold by the gigabyte, so a cycle costs
traffic, not money per post. Read this before changing the worker cron.

## Where we are

| | |
|---|---|
| Cron | `0 * * * *` UTC since 2026-12-07: every hour, 24 cycles a day. Agent mail and link checks only 07–22 UTC (`inDayWindow`) |
| Groups | 12, read one at a time; a quiet group rests (below) |
| Window lower bound | `min(watermark + 1s, last_run_at − FLOOR_MS)`, `FLOOR_MS` = 0: nothing is read twice |
| A reading | 0.70 MB on average, at most 100 posts |
| Traffic | 148 MB a day, **about 4.4 GB a month of the plan's 5 GB** |
| A cycle | 5.4 min on average, p90 7.7, worst 9.1 |
| Photo prune | only on the hour-07 UTC cycle |

Measured in the worker's log over 10–11 December 2026: 48 cycles, 422 readings,
28% of the group-cycles resting. Each reading logs its own `N KB proxy traffic`,
so measure again from there before quoting a number from this file.

**Railway's cron is UTC and has never heard of summer time**, so the morning's
agent mail moves from 09:00 to 08:00 Danish time every autumn. That is not a bug
to fix in November: fixing it would mean two cron strings and a date to switch
them by hand.

## The cost model

```
traffic = groups × cycles × share not resting × MB per reading
        = 12 × 24 × 0.72 × 0.70 MB ≈ 145 MB a day, plus a few second readings
```

- **A reading costs about the same whether or not the group has anything new.**
  The night's readings average the same as the day's, so traffic grows with the
  number of readings, not with the number of posts. The median is 0.53 MB; one
  in ten is over 1.2 MB.
- **One extra daily cycle** costs at most 12 × 0.70 = 8.4 MB, about 0.25 GB a
  month.
- **One extra group** costs at most 24 × 0.70 = 17 MB a day, about 0.5 GB a
  month, if it never rests. There is room for one, not two.
- **The Chrome cache halves it.** The CLI keeps Facebook's scripts in a
  disk cache on the worker's volume (`DEPLOY.md` §4). With an empty cache, ten
  groups cost 13.7 MB a cycle (2026-12-06). An exit in another country gets
  another language's scripts and misses the cache, about 4 MB a time, so the
  proxy is pinned to Denmark.

The plan is the ceiling. When it is used up, expect every group to fail
with exit 5 until the plan renews or is raised. `pipeline-watch`
reports that as a broken pipeline (`fixer/README.md`).

## The empty-streak backoff

`backoffDecision` in `src/jobs/ingest.ts` rests a group that keeps coming back
empty: after 3 straight ok runs with no post in the window it is read every
2 hours, after 6 every 4 hours. The first post resets it. A failed run neither
counts nor resets, and a skipped cycle writes no `ingest_group_runs` row, so the
streak stands until a real run settles it. The watermark is untouched by a skip:
a post in a resting group is delayed by up to 4 hours, never lost.

**It is what keeps the hourly cron inside the plan**: without it, 288 readings a
day would be about 6 GB a month.

It replaces the obvious idea of a table with an interval per group. The run log
already knows which groups are quiet, and when.

## Before dropping below one hour

Three things must change, and the first one is silent if you forget it.

### 1. The daily-jobs gate needs the minute

`src/jobs/ingest.ts` gates the photo prune on
`runStarted.getUTCHours() === DAILY_JOBS_UTC_HOUR`. That is exactly one slot a
day only while the cron fires at most hourly: `*/30` hits both 07:00 and 07:30.

Whatever the cron becomes, it must still contain the gate hour, today **07**. A
gate the cron never reaches never opens: no prune, and no error anywhere to
notice it by. `inDayWindow` starts at the same constant, so the morning's mail
moves with it. Every cycle logs `[daily] running` or
`[daily] skipped — hour 13 UTC, gate at 7`, which is what a broken binding looks
like in the worker log: the process cannot read its own cron, so a printed
expectation is all the detection there is.

### 2. Raise the Webshare plan first

Every 30 minutes is up to twice the readings, so up to about 9 GB a month. Raise
the plan before the cron, not after.

### 3. The cycle must fit its interval

Railway skips a cron slot outright while the previous container is still active,
so a cycle that overruns does not overlap, it silently costs the next one. Rule
of thumb: a cycle must never take more than a third of its own interval. At one
hour that means 20 minutes, against a worst of 9. At 30 minutes it means 10.

`clusterListings()` is the term that will surprise you: it re-shingles the whole
120-day window on every run, so it grows with the archive and multiplies with
cadence (deliberate debt, see `AGENTS.md`). Watch it with:

```sql
SELECT started_at, finished_at - started_at AS duration
FROM ingest_runs ORDER BY started_at DESC LIMIT 20;
```

## Do not touch

- **`FETCH_CONCURRENCY = 1`.** The first reading of a cycle fills the Chrome
  cache and the rest reuse it. Four at once would load four cold caches through
  the proxy, and run four Chromes in the container.
- **`FLOOR_MS` in response to cadence.** It is zero, and if it is ever raised it
  should be sized to how late Facebook shows a post, which does not change when
  the cron does. The one reason to raise it is the canary below failing, or
  listings going missing with no trace.

## The canary

Run this 48 hours after any cadence change. It is the only detector for the one
failure mode the floor does not cover: a group that holds posts in an approval
queue and stamps them at submission rather than at approval.

```sql
SELECT group_url,
       count(*) AS n,
       count(*) FILTER (WHERE first_seen_at - posted_at > interval '120 minutes') AS late,
       round(extract(epoch FROM min(first_seen_at - posted_at)) / 60) AS freshest_min
FROM posts
WHERE source = 'facebook' AND first_seen_at > now() - interval '48 hours'
GROUP BY 1 ORDER BY 2 DESC;
```

**Pass:** `freshest_min` is at most 30 on every group with `n >= 20`, and `late`
is 0, or under 1% of `n`, on the groups that never rest. A group that rests has
late posts by construction, up to 4 hours.

**Fail:** one group's `freshest_min` never drops below ~30 while its peers sit
at 5–25. That group is approval-gated with submit-time stamps. Raise `FLOOR_MS`
or give that one group a wider window. No other group needs to change.

Adjust the `120 minutes` threshold to roughly the cycle length plus an hour when
the cadence changes.

## Evidence behind the floor

Measured in August 2026, with the scraper used before ours. The order and the
stamps are Facebook's; the delay has not been measured again with the CLI.

- Posts come **strictly newest first**: 0 inversions in 200 posts read with no
  date filter, and 0 in 549 posts from runs with a watermark.
- The newest visible post trails real time by **12–16 min**; the freshest ever
  caught was 8.8 minutes old.
- A 14-day cold start found **1 late arrival in 1096 posts**, a 1-minute race at
  the moment of reading.
- The one provably approval-gated group (`903433176531524`: 6 posts from 6
  authors stamped within 24 seconds) has **never** produced an inversion.
  Facebook stamps a post when it becomes visible, not when it was written.

That is why the floor is 0 since 2026-08-18. What it costs is that the one
failure mode left, a post made visible after a post written later than it, is
silent and permanent. Nothing logs a post that was never read.

If listings are reported missing with no trace, raise the floor first: 8 minutes
covers the measured spread, 20 was the old belt-and-braces value. No post has a
price any more, but a post read again counts as `fetched`, so it can keep a quiet
group from resting. Run the canary before and after, because that is the only
instrument that would see it.

## Before December 2026

Until 2026-12-06 the posts came from Apify, billed per post and per run, and the
cadence was a question of its monthly spend limit. The numbers from then are in
[this file's earlier version](https://github.com/hoaj/boligher/blob/74bf8ab/server/CADENCE.md).
