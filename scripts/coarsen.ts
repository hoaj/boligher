/**
 * The curve's client-side bucket merge, checked against the one thing it must
 * never get wrong: the average.
 *
 * `coarsen()` and `mergeTo()` live in the inline module in public/index.html —
 * the page makes no requests and has no build step, so there is nothing to
 * import. They are lifted out by name and evaluated here rather than copied,
 * because a copy of the arithmetic is a second source of truth that drifts
 * silently, which is the exact failure this file exists to catch.
 *
 *   bun run scripts/coarsen.ts
 */

const SOURCE = await Bun.file(new URL("../public/index.html", import.meta.url)).text();

/** The text of one top-level `function name(...) { ... }`, brace-matched. */
function lift(name: string): string {
  const start = SOURCE.indexOf(`\nfunction ${name}(`);
  if (start < 0) throw new Error(`${name}() is no longer a top-level function in index.html`);
  let depth = 0;
  for (let i = SOURCE.indexOf("{", start); i < SOURCE.length; i += 1) {
    if (SOURCE[i] === "{") depth += 1;
    else if (SOURCE[i] === "}") {
      depth -= 1;
      if (depth === 0) return SOURCE.slice(start, i + 1);
    }
  }
  throw new Error(`${name}() is unbalanced`);
}

type Point = { date: string; avg: number; n: number };

const harness = `
  const DAY = 86_400_000;
  ${lift("parseDay")}
  const MIN_POINT_GAP = 14;
  const BUCKET_DAYS = { day: 1, week: 7, month: 30 };
  const BUCKET_LADDER = ["day", "week", "month"];
  let drawnBucket = null;
  let series = null;
  ${lift("mergeTo")}
  ${lift("coarsen")}
  return {
    run(nextSeries, points, plotWidth) {
      series = nextSeries;
      const out = coarsen(points, plotWidth);
      return { out, drawnBucket };
    },
  };
`;
const api = new Function(harness)() as {
  run(
    series: { from: string; to: string; bucket: string },
    points: Point[],
    plotWidth: number,
  ): { out: Point[]; drawnBucket: string | null };
};

let failures = 0;
function check(what: string, ok: boolean, detail = "") {
  if (!ok) {
    failures += 1;
    console.log(`FAIL  ${what}${detail ? ` — ${detail}` : ""}`);
  } else {
    console.log(`ok    ${what}`);
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const iso = (start: string, offset: number) =>
  new Date(Date.parse(`${start}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

/** 30 daily points with deliberately uneven n, so a mean of means differs. */
const FROM = "2026-07-31";
const TO = "2026-08-29";
const daily: Point[] = Array.from({ length: 30 }, (_, i) => ({
  date: iso(FROM, i),
  // A sawtooth, plus one day that is both an outlier and nearly empty: an
  // unweighted merge would let that single opslag drag the week.
  avg: i === 11 ? 30_000 : 8_000 + (i % 5) * 250,
  n: i === 11 ? 1 : 15 + (i % 4) * 9,
}));
const SERIES = { from: FROM, to: TO, bucket: "day" };

const total = (points: Point[]) => points.reduce((sum, p) => sum + p.avg * p.n, 0);
const rows = (points: Point[]) => points.reduce((sum, p) => sum + p.n, 0);

// --- a desktop plot has room for thirty points, so nothing moves ------------
{
  const { out, drawnBucket } = api.run(SERIES, daily, 1144);
  check("1144px plot keeps daily buckets", out.length === 30 && drawnBucket === null,
    `${out.length} points, bucket ${drawnBucket}`);
  check("1144px plot returns the same array contents", out[0] === daily[0]);
}

// --- a phone plot cannot, so the ladder steps up one rung -------------------
{
  const { out, drawnBucket } = api.run(SERIES, daily, 318);
  check("318px plot steps day -> week", drawnBucket === "week", String(drawnBucket));
  check("318px plot yields five weekly points", out.length === 5, `${out.length} points`);
  check("weekly points are ordered", out.every((p, i) => i === 0 || p.date > out[i - 1]!.date));

  // The whole point: every row still counts, and it counts once.
  check("no row is lost", rows(out) === rows(daily), `${rows(out)} vs ${rows(daily)}`);
  check("the weighted total is preserved", near(total(out), total(daily)),
    `${total(out)} vs ${total(daily)}`);

  // A mean of means would NOT match — this is what makes the check worth having.
  const meanOfMeans = out.reduce((sum, p) => sum + p.avg, 0) / out.length;
  const truth = total(daily) / rows(daily);
  check("the merge is not a mean of means", !near(meanOfMeans, truth),
    `both came out ${truth}`);

  // The 30.000 kr. day carries ONE opslag out of that week's 154. Weighting is
  // what keeps it a rounding error instead of a spike: it may pull the week by
  // a couple of hundred kroner, where averaging the seven daily means would
  // hand a single listing a seventh of the week and pull it by thousands.
  const week = daily.slice(7, 14);
  const spike = out.find((p) => p.date === iso(FROM, 7))!;
  const withoutSpike =
    week.filter((p) => p.n > 1).reduce((sum, p) => sum + p.avg * p.n, 0) /
    week.filter((p) => p.n > 1).reduce((sum, p) => sum + p.n, 0);
  const unweighted = week.reduce((sum, p) => sum + p.avg, 0) / week.length;
  check("a one-opslag outlier only nudges its week",
    spike.avg - withoutSpike < 200, `pulled it ${Math.round(spike.avg - withoutSpike)} kr.`);
  check("an unweighted merge would have wrecked the same week",
    unweighted - withoutSpike > 2_000, `only ${Math.round(unweighted - withoutSpike)} kr.`);

  // Each merged date must land on the slot bucketIndex() will compute for it,
  // or the point is drawn in the wrong column.
  const slotOf = (date: string) =>
    Math.round(Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${FROM}T00:00:00Z`)) / 86_400_000) / 7);
  check("merged dates land on their own slots",
    out.every((p, i) => slotOf(p.date) === i), out.map((p) => slotOf(p.date)).join(","));
}

// --- a long window on a phone needs two rungs ------------------------------
{
  const longFrom = "2025-09-01";
  const longTo = "2026-08-29";
  const weekly: Point[] = Array.from({ length: 52 }, (_, i) => ({
    date: iso(longFrom, i * 7),
    avg: 8_000 + (i % 7) * 120,
    n: 10 + (i % 5),
  }));
  const { out, drawnBucket } = api.run(
    { from: longFrom, to: longTo, bucket: "week" }, weekly, 318);
  check("a year of weeks on a phone steps week -> month", drawnBucket === "month", String(drawnBucket));
  check("a year yields at most thirteen points", out.length <= 13, `${out.length} points`);
  check("a year loses no rows", rows(out) === rows(weekly));
  check("a year keeps its weighted total", near(total(out), total(weekly)));
}

// --- guards ----------------------------------------------------------------
{
  const two = daily.slice(0, 2);
  check("two points are never merged", api.run(SERIES, two, 318).out.length === 2);
  check("a zero-width box changes nothing", api.run(SERIES, daily, 0).out.length === 30);
  check("month never steps further",
    api.run({ from: FROM, to: TO, bucket: "month" }, daily, 100).drawnBucket === null);
  // The flag must not survive a render that needs no merge, or a rotation into
  // a wide window would keep drawing the coarse labels.
  api.run(SERIES, daily, 318);
  check("drawnBucket resets on the next wide render",
    api.run(SERIES, daily, 1144).drawnBucket === null);
}

console.log(failures ? `\n${failures} failed` : "\nall good");
process.exit(failures ? 1 : 0);
