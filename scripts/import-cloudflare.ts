/**
 * One-off backfill of the behaviour log from Cloudflare, on request
 * (2026-10-13): the 30 days Cloudflare still holds from before the log
 * existed. It writes ONLY what Cloudflare saw — a page loaded, a Facebook press
 * went through the redirect — tagged `props.imported = "cloudflare"`, so the
 * admin page can draw it lighter and keep it out of the funnel (see
 * behaviourOverview in src/events-db.ts and the canvas page "Adfærd").
 *
 * Same privacy line as the live log: the user agent is read to drop bots and
 * then thrown away, and Cloudflare's client IP is never asked for. Bots are the
 * same rule as live — isBot() — plus Cloudflare's own verified-bot label.
 *
 * Re-runnable: it deletes the rows it wrote before, and stops where the log's
 * own first page view begins, so nothing is ever counted twice.
 *
 *   CF_API_TOKEN=… DATABASE_URL=… bun run scripts/import-cloudflare.ts
 *
 * The token needs Zone → Analytics → Read on boligher.dk and nothing else.
 */
import { sql } from "../src/db/pg";
import { isBot, pageOf } from "../src/events";

const ZONE = process.env.CF_ZONE_ID ?? "e3d0641ff24c0acc70342d3cab28d414";
const TOKEN = process.env.CF_API_TOKEN;
if (!TOKEN) {
  console.error("Missing CF_API_TOKEN.");
  process.exit(1);
}

type Group = {
  count: number;
  dimensions: {
    datetimeMinute: string;
    clientRequestPath: string;
    userAgent: string;
    verifiedBotCategory: string;
    clientDeviceType: string;
    sampleInterval: number;
  };
};

async function query(filter: string, from: Date, to: Date): Promise<Group[]> {
  const q = `query($z:String!,$f:Time!,$t:Time!){viewer{zones(filter:{zoneTag:$z}){
    httpRequestsAdaptiveGroups(limit:10000,filter:{datetime_geq:$f,datetime_lt:$t,${filter}}){
      count dimensions{datetimeMinute clientRequestPath userAgent verifiedBotCategory clientDeviceType sampleInterval}}}}}`;
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query: q, variables: { z: ZONE, f: from.toISOString(), t: to.toISOString() } }),
  });
  const body = (await res.json()) as { data?: { viewer: { zones: Array<{ httpRequestsAdaptiveGroups: Group[] }> } }; errors?: unknown };
  if (body.errors || !body.data) throw new Error(`Cloudflare: ${JSON.stringify(body.errors)}`);
  const groups = body.data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? [];
  // A full page means rows were cut off; the caller's slices are small enough
  // that this should never fire, and a silent undercount is the one result
  // this script must not produce.
  if (groups.length >= 10000) throw new Error(`Cloudflare returned a full page for ${from.toISOString()}; use smaller slices`);
  return groups;
}

const device = (type: string) => (type === "mobile" || type === "tablet" ? type : "desktop");

const [first] = await sql<Array<{ at: Date | null }>>`
  SELECT min(at) AS at FROM events WHERE name = 'view' AND (props->>'imported') IS NULL`;
if (!first?.at) {
  console.error("The log has no page view of its own yet; nothing to import up to.");
  process.exit(1);
}
const until = new Date(first.at);
// Cloudflare keeps 31 days and answers at most 30 per query; an hour of margin.
const since = new Date(Math.max(until.getTime() - 30 * 86_400_000, Date.now() - 31 * 86_400_000 + 3_600_000));

type Row = { at: string; name: string; page: string; device: string; props: Record<string, string> };
const rows: Row[] = [];
let sampled = 0;
let bots = 0;

for (let from = since; from < until; ) {
  const to = new Date(Math.min(from.getTime() + 2 * 86_400_000, until.getTime()));
  const pages = await query('edgeResponseContentTypeName:"html",edgeResponseStatus:200', from, to);
  const presses = await query('clientRequestPath_like:"/opslag/%/facebook",edgeResponseStatus:302', from, to);
  for (const [name, groups] of [["view", pages], ["facebook", presses]] as const) {
    for (const g of groups) {
      const d = g.dimensions;
      if (d.verifiedBotCategory || isBot(d.userAgent || null)) {
        bots += g.count;
        continue;
      }
      if (d.sampleInterval > 1) sampled++;
      // `count` is already Cloudflare's estimate for the sampled group — do
      // NOT multiply by sampleInterval. Checked 2026-10-13 against the
      // unsampled daily pageViews: raw counts 627 and 132 against 641 and 140,
      // scaled 861 and 154.
      const n = g.count;
      const id = name === "facebook" ? /^\/opslag\/([^/]+)\/facebook$/.exec(d.clientRequestPath)?.[1] : undefined;
      const page = name === "facebook" ? "opslag" : pageOf(d.clientRequestPath);
      // /admin and anything unnamed is not a public page; the live log refuses
      // it too.
      if (!page) continue;
      for (let i = 0; i < n; i++) {
        rows.push({
          at: d.datetimeMinute,
          name,
          page,
          device: device(d.clientDeviceType),
          props: { imported: "cloudflare", ...(id ? { id: decodeURIComponent(id).slice(0, 64) } : {}) },
        });
      }
    }
  }
  from = to;
}

await sql`DELETE FROM events WHERE props->>'imported' = 'cloudflare'`;
// Arrays go to ::jsonb raw — Bun encodes them; stringifying first
// double-encodes (CLAUDE.md, "Pass arrays to ::jsonb raw").
for (let i = 0; i < rows.length; i += 1000) {
  const batch = rows.slice(i, i + 1000);
  await sql`
    INSERT INTO events (at, name, page, device, props)
    SELECT r.at, r.name, r.page, r.device, r.props
      FROM jsonb_to_recordset(${batch}::jsonb) AS r(at timestamptz, name text, page text, device text, props jsonb)`;
}

const views = rows.filter((r) => r.name === "view").length;
console.log(
  `[import] ${since.toISOString()} → ${until.toISOString()}: ${views} page views, ${rows.length - views} Facebook presses` +
    ` · ${bots} bot requests dropped` + (sampled ? ` · ${sampled} groups came from Cloudflare's sampling (estimates)` : ""),
);
process.exit(0);
