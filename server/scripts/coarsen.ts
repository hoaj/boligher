/**
 * The curve's client-side step down the bucket ladder, checked against the one
 * thing it must never do: compute a figure. A median cannot be folded from the
 * medians of its buckets, so /api/prices measures every coarser step on the rows
 * (`coarser`) and coarsen() may only pick one of them.
 *
 * `coarsen()` lives in the inline module in public/index.html —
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

type Point = { date: string; median: number; n: number };
type Series = { from: string; to: string; bucket: string; coarser?: { week?: Point[]; month?: Point[] } };

const harness = `
  const DAY = 86_400_000;
  ${lift("parseDay")}
  const MIN_POINT_GAP = 14;
  const BUCKET_DAYS = { day: 1, week: 7, month: 30 };
  const BUCKET_LADDER = ["day", "week", "month"];
  let drawnBucket = null;
  let series = null;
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
  run(series: Series, points: Point[], plotWidth: number): { out: Point[]; drawnBucket: string | null };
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

const iso = (start: string, offset: number) =>
  new Date(Date.parse(`${start}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

const FROM = "2026-07-31";
const TO = "2026-08-29";
const daily: Point[] = Array.from({ length: 30 }, (_, i) => ({ date: iso(FROM, i), median: 8_000 + (i % 5) * 250, n: 15 }));
// What the server sends beside them: its own measurements, not a fold of `daily`.
const week: Point[] = Array.from({ length: 5 }, (_, i) => ({ date: iso(FROM, i * 7), median: 8_111 + i, n: 105 }));
const month: Point[] = [{ date: "2026-07-01", median: 8_001, n: 15 }, { date: "2026-08-01", median: 8_222, n: 435 }];
const SERIES: Series = { from: FROM, to: TO, bucket: "day", coarser: { week, month } };

// --- a desktop plot has room for thirty points, so nothing moves ------------
{
  const { out, drawnBucket } = api.run(SERIES, daily, 1144);
  check("1144px plot keeps daily buckets", out === daily && drawnBucket === null, `${out.length} points, bucket ${drawnBucket}`);
}

// --- a phone plot cannot, so the ladder steps up one rung -------------------
{
  const { out, drawnBucket } = api.run(SERIES, daily, 318);
  check("318px plot steps day -> week", drawnBucket === "week", String(drawnBucket));
  check("the week step is the server's own, untouched", out === week);
}

// --- a long window on a phone needs two rungs ------------------------------
{
  const longFrom = "2025-09-01";
  const weekly: Point[] = Array.from({ length: 52 }, (_, i) => ({ date: iso(longFrom, i * 7), median: 8_000, n: 10 }));
  const months: Point[] = Array.from({ length: 12 }, (_, i) => ({ date: iso("2025-09-01", i * 30), median: 8_000, n: 40 }));
  const { out, drawnBucket } = api.run({ from: longFrom, to: "2026-08-29", bucket: "week", coarser: { month: months } }, weekly, 318);
  check("a year of weeks on a phone steps week -> month", drawnBucket === "month", String(drawnBucket));
  check("the month step is the server's own", out === months);
}

// --- guards ----------------------------------------------------------------
{
  check("two points are never merged", api.run(SERIES, daily.slice(0, 2), 318).out.length === 2);
  check("a zero-width box changes nothing", api.run(SERIES, daily, 0).out === daily);
  check("month never steps further", api.run({ from: FROM, to: TO, bucket: "month" }, daily, 100).drawnBucket === null);
  // The flag must not survive a render that needs no merge, or a rotation into
  // a wide window would keep drawing the coarse labels.
  api.run(SERIES, daily, 318);
  check("drawnBucket resets on the next wide render", api.run(SERIES, daily, 1144).drawnBucket === null);
}

console.log(failures ? `\n${failures} failed` : "\nall good");
process.exit(failures ? 1 : 0);
