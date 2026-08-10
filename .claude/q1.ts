import { SQL } from "bun";
const sql = new SQL(process.env.DATABASE_URL!);
const NE = `(l.expires_on IS NULL OR l.expires_on >= to_char(current_date, 'YYYY-MM-DD'))`;
const q = async (label: string, text: string) => {
  const r = await sql.unsafe(text);
  console.log("=== " + label);
  console.log(JSON.stringify(r, null, 1));
};

await q(
  "scope+expiry counts",
  `SELECT count(*)::int total,
    count(*) FILTER (WHERE l.in_scope)::int in_scope,
    count(*) FILTER (WHERE l.in_scope AND ${NE})::int visible,
    count(*) FILTER (WHERE l.in_scope AND NOT ${NE})::int expired
   FROM listings l`,
);

await q(
  "record_type",
  `SELECT l.record_type, count(*)::int n, count(*) FILTER (WHERE l.in_scope AND ${NE})::int visible
   FROM listings l GROUP BY 1 ORDER BY 2 DESC`,
);

await q(
  "rent distribution VISIBLE",
  `SELECT count(*)::int rows,
    count(l.rent_all_in)::int with_rent,
    count(*) FILTER (WHERE l.rent_all_in IS NULL)::int no_rent,
    min(l.rent_all_in)::int min,
    percentile_disc(0.10) WITHIN GROUP (ORDER BY l.rent_all_in)::int p10,
    percentile_disc(0.25) WITHIN GROUP (ORDER BY l.rent_all_in)::int p25,
    percentile_disc(0.50) WITHIN GROUP (ORDER BY l.rent_all_in)::int median,
    percentile_disc(0.75) WITHIN GROUP (ORDER BY l.rent_all_in)::int p75,
    percentile_disc(0.90) WITHIN GROUP (ORDER BY l.rent_all_in)::int p90,
    percentile_disc(0.95) WITHIN GROUP (ORDER BY l.rent_all_in)::int p95,
    percentile_disc(0.99) WITHIN GROUP (ORDER BY l.rent_all_in)::int p99,
    max(l.rent_all_in)::int max
   FROM listings l WHERE l.in_scope AND ${NE}`,
);

await q(
  "rent distribution IN_SCOPE incl expired",
  `SELECT count(*)::int rows, count(l.rent_all_in)::int with_rent,
    count(*) FILTER (WHERE l.rent_all_in IS NULL)::int no_rent,
    min(l.rent_all_in)::int min,
    percentile_disc(0.50) WITHIN GROUP (ORDER BY l.rent_all_in)::int median,
    percentile_disc(0.90) WITHIN GROUP (ORDER BY l.rent_all_in)::int p90,
    percentile_disc(0.99) WITHIN GROUP (ORDER BY l.rent_all_in)::int p99,
    max(l.rent_all_in)::int max
   FROM listings l WHERE l.in_scope`,
);

await q(
  "rent by record_type VISIBLE",
  `SELECT l.record_type, count(*)::int rows, count(l.rent_all_in)::int with_rent,
    min(l.rent_all_in)::int min,
    percentile_disc(0.25) WITHIN GROUP (ORDER BY l.rent_all_in)::int p25,
    percentile_disc(0.50) WITHIN GROUP (ORDER BY l.rent_all_in)::int median,
    percentile_disc(0.75) WITHIN GROUP (ORDER BY l.rent_all_in)::int p75,
    percentile_disc(0.90) WITHIN GROUP (ORDER BY l.rent_all_in)::int p90,
    max(l.rent_all_in)::int max
   FROM listings l WHERE l.in_scope AND ${NE} GROUP BY 1 ORDER BY 2 DESC`,
);

await q(
  "rent histogram VISIBLE, 2000 buckets",
  `SELECT (l.rent_all_in / 2000) * 2000 AS bucket_low, count(*)::int n
   FROM listings l WHERE l.in_scope AND ${NE} AND l.rent_all_in IS NOT NULL
   GROUP BY 1 ORDER BY 1`,
);

await q(
  "rent histogram VISIBLE, 1000 buckets",
  `SELECT (l.rent_all_in / 1000) * 1000 AS bucket_low, count(*)::int n
   FROM listings l WHERE l.in_scope AND ${NE} AND l.rent_all_in IS NOT NULL
   GROUP BY 1 ORDER BY 1`,
);

await q(
  "cumulative share below thresholds VISIBLE",
  `SELECT t.v AS threshold,
     count(*) FILTER (WHERE l.rent_all_in <= t.v)::int at_or_below,
     count(l.rent_all_in)::int with_rent
   FROM listings l
   CROSS JOIN (VALUES (3000),(4000),(5000),(6000),(7000),(8000),(9000),(10000),(12000),(15000),(18000),(20000),(25000),(30000)) t(v)
   WHERE l.in_scope AND ${NE}
   GROUP BY t.v ORDER BY t.v`,
);

await sql.end();
