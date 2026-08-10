import { SQL } from "bun";
const sql = new SQL(process.env.DATABASE_URL!);
const NE = `(l.expires_on IS NULL OR l.expires_on >= to_char(current_date, 'YYYY-MM-DD'))`;
const V = `l.in_scope AND ${NE}`;
const q = async (label: string, text: string) => {
  const r = await sql.unsafe(text);
  console.log("=== " + label);
  console.log(JSON.stringify(r));
};

await q(
  "rent histogram floor 1000, VISIBLE",
  `SELECT (floor(l.rent_all_in / 1000) * 1000)::int lo, count(*)::int n
   FROM listings l WHERE ${V} AND l.rent_all_in IS NOT NULL GROUP BY 1 ORDER BY 1`,
);

await q(
  "step-250 grid coverage: distinct values reachable",
  `SELECT count(*)::int rows,
     count(*) FILTER (WHERE l.rent_all_in <= 15000)::int le15k,
     count(*) FILTER (WHERE l.rent_all_in > 15000)::int gt15k,
     count(*) FILTER (WHERE l.rent_all_in <= 12000)::int le12k,
     count(*) FILTER (WHERE l.rent_all_in > 12000)::int gt12k,
     count(*) FILTER (WHERE l.rent_all_in <= 20000)::int le20k
   FROM listings l WHERE ${V} AND l.rent_all_in IS NOT NULL`,
);

await q(
  "neighborhood, VISIBLE",
  `SELECT l.neighborhood, count(*)::int n FROM listings l WHERE ${V} GROUP BY 1 ORDER BY 2 DESC, 1`,
);

await q(
  "neighborhood, in_scope incl expired",
  `SELECT count(DISTINCT l.neighborhood)::int distinct_hoods FROM listings l WHERE l.in_scope`,
);

await q(
  "furnishing VISIBLE",
  `SELECT l.furnishing, count(*)::int n FROM listings l WHERE ${V} GROUP BY 1 ORDER BY 2 DESC`,
);

await q(
  "gender VISIBLE",
  `SELECT l.gender, count(*)::int n FROM listings l WHERE ${V} GROUP BY 1 ORDER BY 2 DESC`,
);

await q(
  "available_from + size coverage VISIBLE",
  `SELECT count(*)::int rows,
     count(l.available_from)::int with_available,
     count(COALESCE(l.room_sqm, l.home_sqm))::int with_sqm,
     count(l.room_sqm)::int with_room_sqm,
     count(l.home_sqm)::int with_home_sqm,
     count(l.expires_on)::int with_expiry
   FROM listings l WHERE ${V}`,
);

await q(
  "displayed sqm distribution VISIBLE",
  `SELECT min(COALESCE(l.room_sqm,l.home_sqm))::int min,
     percentile_disc(0.25) WITHIN GROUP (ORDER BY COALESCE(l.room_sqm,l.home_sqm))::int p25,
     percentile_disc(0.50) WITHIN GROUP (ORDER BY COALESCE(l.room_sqm,l.home_sqm))::int median,
     percentile_disc(0.90) WITHIN GROUP (ORDER BY COALESCE(l.room_sqm,l.home_sqm))::int p90,
     max(COALESCE(l.room_sqm,l.home_sqm))::int max
   FROM listings l WHERE ${V}`,
);

await q(
  "derived keys present",
  `SELECT k, count(*)::int n FROM listings l, jsonb_object_keys(l.derived) k WHERE l.in_scope GROUP BY 1 ORDER BY 2 DESC`,
);

await q(
  "data keys present",
  `SELECT k, count(*)::int n FROM listings l, jsonb_object_keys(l.data) k WHERE l.in_scope GROUP BY 1 ORDER BY 2 DESC`,
);

await sql.end();
