/**
 * Lejekortet (/lejekort): median husleje pr. m² pr. kvartal, i Københavns
 * bydele og kvarterer og Frederiksbergs otte karrédistrikter.
 *
 * Ren beregning, ingen database: worker'en bruger addressQuery() til at vide,
 * hvad den skal slå op, og web'en giver rentMap() rækkerne og de fundne
 * koordinater. Geometrien er public/lejekort-geo.json, som siden også tegner —
 * ét sæt flader, så et opslag tælles i det kvarter, man ser det i.
 */

/** Et område får et tal fra så mange opslag — samme grænse som Prisudvikling (MIN_MEDIAN). */
export const MIN_AREA = 5;

/**
 * Et kvartal er med, når København og Frederiksberg tilsammen har så mange
 * opslag med m² i det. Arkivet har enkelte genopslag fra før juli 2026, ét eller
 * to pr. kvartal, og et kort over dem ville være et kort over tilfældigheder.
 */
export const MIN_QUARTER = 100;

export type MapType = "alle" | "vaerelse" | "lejlighed" | "hus";
export const MAP_TYPES: MapType[] = ["alle", "vaerelse", "lejlighed", "hus"];

/**
 * Bydel pr. område fra den lukkede liste. Amager Øst og Vest er slået sammen
 * til Amager, fordi listen ikke skelner dem: "Amager" i et opslag er begge.
 */
export const BYDEL: Record<string, string> = {
  "Indre By": "Indre By",
  Christianshavn: "Indre By",
  Vesterbro: "Vesterbro-Kongens Enghave",
  Sydhavn: "Vesterbro-Kongens Enghave",
  "Østerbro": "Østerbro",
  Nordhavn: "Østerbro",
  "Nørrebro": "Nørrebro",
  Amager: "Amager",
  "Islands Brygge": "Amager",
  "Ørestad": "Amager",
  "Bispebjerg / Nordvest": "Bispebjerg",
  Valby: "Valby",
  "Brønshøj-Husum": "Brønshøj-Husum",
  "Vanløse": "Vanløse",
  Frederiksberg: "Frederiksberg",
};

const CITY_KOMMUNER = new Set(["København", "Frederiksberg"]);

/**
 * Gade og husnummer i starten af neighborhood_raw: "Jagtvej 120, 2200 Kbh N" →
 * "Jagtvej 120". Etage og side ("3. tv") er ikke en adresse og afvises, og
 * postnummeret tages med, når det står der, fordi samme gadenavn findes i flere
 * byer.
 */
const STREET = /^\s*(?:[A-Za-z]+:\s*)?([A-ZÆØÅa-zæøåé.' -]{3,}?\s\d{1,3}[A-Za-z]?)\b/;
const NOT_STREET = /\b(tv|th|sal)\b/i;
/** "Amager 2 vær", "Nordvest nær 4 minutter": a number that counts something, not a house. */
const NOT_HOUSE = /^\s*(vær|v\.|rum|min|m2|m²|kvm|km|etage|sal)/i;
const POSTCODE = /\b([12]\d{3})\b/;

/** Søgestrengen til geokodning, eller null når teksten ikke er en adresse i byen. */
export function addressQuery(raw: string | null | undefined, kommune: string | null | undefined): string | null {
  if (!raw || !kommune || !CITY_KOMMUNER.has(kommune)) return null;
  const first = raw.split(",")[0]!;
  const match = STREET.exec(first);
  if (!match || NOT_STREET.test(match[1]!) || NOT_HOUSE.test(first.slice(match.index + match[0].length))) return null;
  const postcode = POSTCODE.exec(raw);
  return `${match[1]!.trim()}${postcode ? `, ${postcode[1]}` : ""}, ${kommune}, Danmark`;
}

export interface Geo {
  w: number;
  h: number;
  proj: { x0: number; y1: number; C: number; s: number; ox: number; oy: number };
  ctx: string[];
  l2: Array<{ id: string; name: string; d: string; c: [number, number]; bb: [number, number, number, number] }>;
  l3: Array<{ id: string; name: string; d: string; c: [number, number]; parent: string }>;
}

/** Længde/bredde til kortets koordinater — samme projektion som fladerne er tegnet i. */
export function project(geo: Geo, lat: number, lon: number): [number, number] {
  const p = geo.proj;
  return [p.ox + (lon - p.x0) * p.C * p.s, p.oy + (p.y1 - lat) * p.s];
}

type Ring = Array<[number, number]>;

export function rings(d: string): Ring[] {
  return d
    .split("M")
    .filter(Boolean)
    .map((part) => {
      const nums = part.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      const ring: Ring = [];
      for (let i = 0; i + 1 < nums.length; i += 2) ring.push([nums[i]!, nums[i + 1]!]);
      return ring;
    })
    .filter((ring) => ring.length >= 3);
}

function inside(x: number, y: number, ring: Ring): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function edgeDistance(x: number, y: number, ring: Ring): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j]!;
    const [bx, by] = ring[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}

/**
 * Et punkt på en gade mellem to kvarterer kan falde i sprækken mellem fladerne,
 * der er forenklede til tegningen. Inden for så mange kortpunkter (ca. 100 m)
 * tæller det til det nærmeste kvarter; længere ude er det uden for byen.
 */
const NEAR = 5;

export function kvarterLocator(geo: Geo): (x: number, y: number) => string | null {
  const shapes = geo.l3.map((a) => ({ id: a.id, rings: rings(a.d) }));
  return (x, y) => {
    for (const shape of shapes) if (shape.rings.some((ring) => inside(x, y, ring))) return shape.id;
    let best: { id: string; d: number } | null = null;
    for (const shape of shapes) {
      for (const ring of shape.rings) {
        const d = edgeDistance(x, y, ring);
        if (d <= NEAR && (!best || d < best.d)) best = { id: shape.id, d };
      }
    }
    return best?.id ?? null;
  };
}

/** Linear interpolation between closest ranks — the same as Postgres' percentile_cont. */
export function percentile(sorted: number[], p: number): number {
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

export interface Stat {
  n: number;
  med: number | null;
  lo: number | null;
  hi: number | null;
  /** Distinct addresses behind a kvarter's figure; 0 above kvarter level. */
  a: number;
}

function stat(values: number[], addresses?: Set<string>): Stat {
  const sorted = [...values].sort((x, y) => x - y);
  const solid = sorted.length >= MIN_AREA;
  return {
    n: sorted.length,
    med: solid ? Math.round(percentile(sorted, 0.5)) : null,
    lo: solid ? Math.round(percentile(sorted, 0.25)) : null,
    hi: solid ? Math.round(percentile(sorted, 0.75)) : null,
    a: addresses?.size ?? 0,
  };
}

export interface MapRow {
  /** "2026K4" */
  quarter: string;
  record_type: string;
  dwelling: string | null;
  neighborhood: string | null;
  kommune: string | null;
  rent_per_sqm: number;
  neighborhood_raw: string | null;
}

export function typeOf(row: Pick<MapRow, "record_type" | "dwelling">): MapType | null {
  if (row.record_type === "room_offer") return "vaerelse";
  if (row.record_type === "home_offer" && row.dwelling === "lejlighed") return "lejlighed";
  if (row.record_type === "home_offer" && row.dwelling === "hus") return "hus";
  return null;
}

export type Stats = Record<MapType, Stat>;

export interface RentMap {
  quarters: string[];
  /** København og Frederiksberg samlet, pr. kvartal. */
  city: Record<string, Stats>;
  /**
   * Pr. kvartal: område-id → tal, bydele og kvarterer hver for sig. Id'erne er
   * geometriens, og de to niveauer deler navne: Bispebjerg er både bydel og kvarter.
   */
  bydele: Record<string, Record<string, Stats>>;
  kvarterer: Record<string, Record<string, Stats>>;
  /** Fire grænser pr. type: fem farvetrin, fælles for alle kvartaler. */
  breaks: Record<MapType, number[]>;
}

/**
 * Fem lige brede farvetrin mellem 10. og 90. percentil af områdernes medianer,
 * rundet til 10 kr. Ud fra områderne og ikke fra opslagene: et kort skal skelne
 * områder, og opslagenes spredning inden for ét område er langt større end
 * forskellen mellem dem. Er der for få områder med tal, bruges opslagene.
 */
export function breaksFor(areaMedians: number[], values: number[]): number[] {
  const base = areaMedians.length >= 8 ? areaMedians : values;
  if (base.length < MIN_AREA) return [];
  const sorted = [...base].sort((x, y) => x - y);
  const lo = percentile(sorted, 0.1);
  const hi = Math.max(percentile(sorted, 0.9), lo + 50);
  return [1, 2, 3, 4].map((i) => Math.round((lo + ((hi - lo) * i) / 5) / 10) * 10);
}

export function rentMap(rows: MapRow[], coords: Map<string, [number, number]>, geo: Geo): RentMap {
  const locate = kvarterLocator(geo);
  type Bucket = { values: number[]; addresses: Set<string> };
  const buckets = new Map<string, Bucket>();
  const put = (key: string, value: number, address: string | null) => {
    let bucket = buckets.get(key);
    if (!bucket) buckets.set(key, (bucket = { values: [], addresses: new Set() }));
    bucket.values.push(value);
    if (address) bucket.addresses.add(address);
  };

  const perQuarter = new Map<string, number>();
  for (const row of rows) {
    if (!row.kommune || !CITY_KOMMUNER.has(row.kommune)) continue;
    perQuarter.set(row.quarter, (perQuarter.get(row.quarter) ?? 0) + 1);
    const type = typeOf(row);
    const bydel = row.kommune === "Frederiksberg" ? "Frederiksberg" : row.neighborhood ? BYDEL[row.neighborhood] : undefined;
    const query = addressQuery(row.neighborhood_raw, row.kommune);
    const point = query ? coords.get(query) : undefined;
    let kvarter: string | null = null;
    if (point) {
      const [x, y] = project(geo, point[0], point[1]);
      kvarter = locate(x, y);
    }
    for (const t of type ? (["alle", type] as const) : (["alle"] as const)) {
      put(`${row.quarter}|city|${t}`, row.rent_per_sqm, null);
      if (bydel) put(`${row.quarter}|bydel:${bydel}|${t}`, row.rent_per_sqm, null);
      if (kvarter) put(`${row.quarter}|kvarter:${kvarter}|${t}`, row.rent_per_sqm, query);
    }
  }

  const quarters = [...perQuarter].filter(([, n]) => n >= MIN_QUARTER).map(([q]) => q).sort();
  const statsFor = (quarter: string, id: string, kvarter: boolean): Stats =>
    Object.fromEntries(
      MAP_TYPES.map((t) => {
        const bucket = buckets.get(`${quarter}|${id}|${t}`);
        return [t, stat(bucket?.values ?? [], kvarter ? (bucket?.addresses ?? new Set()) : undefined)];
      }),
    ) as Stats;

  const city: RentMap["city"] = {};
  const bydele: RentMap["bydele"] = {};
  const kvarterer: RentMap["kvarterer"] = {};
  for (const q of quarters) {
    city[q] = statsFor(q, "city", false);
    bydele[q] = Object.fromEntries(geo.l2.map((a) => [a.id, statsFor(q, `bydel:${a.id}`, false)]));
    kvarterer[q] = Object.fromEntries(geo.l3.map((a) => [a.id, statsFor(q, `kvarter:${a.id}`, true)]));
  }

  const breaks = Object.fromEntries(
    MAP_TYPES.map((t) => {
      const medians = quarters.flatMap((q) =>
        [...Object.values(bydele[q]!), ...Object.values(kvarterer[q]!)].map((s) => s[t].med).filter((m): m is number => m !== null),
      );
      const values = quarters.flatMap((q) => buckets.get(`${q}|city|${t}`)?.values ?? []);
      return [t, breaksFor(medians, values)];
    }),
  ) as Record<MapType, number[]>;

  return { quarters, city, bydele, kvarterer, breaks };
}
