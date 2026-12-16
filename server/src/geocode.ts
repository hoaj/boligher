import { sql } from "./db/pg";
import { addressQuery } from "./lejekort";

/**
 * Koordinater til lejekortets kvarterer, slået op i OpenStreetMaps Nominatim.
 *
 * Kun opslag i København og Frederiksberg med gade og husnummer, og hver
 * adresse kun én gang: et svar gemmes i `geocodes`, også et tomt, så en adresse
 * Nominatim ikke kender ikke bliver spurgt om igen hver time. Dataforsyningens
 * adresse-API ville være det oplagte valg, men kræver nu en nøgle (svarede 401
 * 2026-12-16).
 *
 * Nominatims regler (operations.osmfoundation.org/policies/nominatim): højst ét
 * kald i sekundet, en User-Agent der siger hvem vi er, og svarene gemt. Et
 * afslag (403/429) stopper runden; resten venter til næste time.
 */
const PER_CYCLE = 100;
const GAP_MS = 1100;
/** The whole step's budget: a slow Nominatim must never eat the cycle (Dockerfile.worker kills a run at 45 min). */
const BUDGET_MS = 180_000;
const USER_AGENT = "boligher.dk lejekort (+https://boligher.dk/lejekort)";

export async function geocodePending(): Promise<{ looked: number; found: number; left: number }> {
  const rows = await sql<Array<{ raw: string | null; kommune: string | null }>>`
    SELECT DISTINCT l.data->>'neighborhood_raw' AS raw, l.derived->>'kommune' AS kommune
    FROM listings l
    WHERE l.in_scope
      AND l.derived->>'kommune' IN ('København', 'Frederiksberg')
      AND l.derived->>'rent_per_sqm' IS NOT NULL`;
  const known = new Set((await sql<Array<{ query: string }>>`SELECT query FROM geocodes`).map((r) => r.query));
  const todo = [...new Set(rows.map((r) => addressQuery(r.raw, r.kommune)).filter((q): q is string => q !== null))].filter(
    (q) => !known.has(q),
  );

  const until = Date.now() + BUDGET_MS;
  let asked = 0;
  let looked = 0;
  let found = 0;
  for (const query of todo.slice(0, PER_CYCLE)) {
    if (Date.now() > until) break;
    if (asked++) await Bun.sleep(GAP_MS);
    const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({
      q: query,
      format: "jsonv2",
      limit: "1",
      countrycodes: "dk",
    })}`;
    const response = await fetch(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(10_000) });
    if (response.status === 403 || response.status === 429) break;
    if (!response.ok) continue;
    const body = (await response.json()) as unknown;
    if (!Array.isArray(body)) continue;
    const hit = body[0] as { lat: string; lon: string } | undefined;
    looked++;
    if (hit) found++;
    await sql`
      INSERT INTO geocodes (query, lat, lon)
      VALUES (${query}, ${hit ? Number(hit.lat) : null}, ${hit ? Number(hit.lon) : null})
      ON CONFLICT (query) DO NOTHING`;
  }
  return { looked, found, left: todo.length - looked };
}
