/**
 * What a search engine or an AI agent can read without running a script.
 *
 * The front page and /opslag/:id are shells the browser fills from the API, so
 * a crawler that runs no JavaScript — every AI crawler, and Google on its
 * first pass — saw a header and nothing else. This module renders the pages
 * meant to be FOUND: one per boligtype × område ("Værelser til leje i
 * Nørrebro"), with the current listings written into the HTML.
 *
 * The listing pages themselves are deliberately NOT indexed (X-Robots-Tag in
 * server.ts, and absent from the sitemap): they carry the poster's name and
 * often a phone number or a mail address copied from Facebook, and an index
 * entry for a private person's number is not ours to create. They also vanish
 * after FRESH_DAYS, so an index of them would mostly be dead links. A landing
 * page prints title, rent, size and område — nothing that names a person.
 *
 * Pure functions over listings the caller fetched, for the same reason og.ts
 * is: importing ./query pulls in the database client, and this is the half a
 * test can reach.
 */
import { FRESH_DAYS } from "../config";
import { kommuneFor } from "../derive";
import { t, type Lang } from "../i18n";
import { escapeHtml, PUBLIC_ORIGIN } from "../mail";
import { NEIGHBORHOODS } from "../schema";

/**
 * The stylesheet's cache-busting version. It must equal the one in
 * public/index.html — Cloudflare edge-caches CSS for hours, so a landing page
 * asking for an older ?v= renders against an older palette. seo.test.ts reads
 * index.html and fails when the two part.
 */
export const TOKENS_VERSION = "kbhgroen7";

/** How many listings a landing page prints before pointing at the full list. */
export const LANDING_ROWS = 40;

/**
 * Below this many listings a landing still renders and still links on, but is
 * noindex and out of the sitemap. A page with one room on it is thin by any
 * search engine's measure, and the corpus turns over weekly, so the small
 * places would flicker in and out of the index while dragging the site's
 * quality score down. Measured 2026-10-06: 79 landings had a listing, 61 had
 * three or more.
 */
export const MIN_INDEXED = 3;

export const indexable = (counts: Map<string, number>, path: string) => (counts.get(path) ?? 0) >= MIN_INDEXED;

/** ASCII for a URL: Danish letters spelled out the way Danes type them without. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replaceAll("æ", "ae")
    .replaceAll("ø", "oe")
    .replaceAll("å", "aa")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export interface Place {
  slug: string;
  name: string;
  /** The front page's own filter parameter, so the CTA lands on the same list. */
  param: "neighborhood" | "kommune";
}

/**
 * Every område, plus the kommuner that span several of them ("København").
 * A kommune whose name is also an område is left out: the område page already
 * answers that search, and two pages for one name split its ranking.
 */
export const PLACES: Place[] = (() => {
  const places: Place[] = NEIGHBORHOODS.map((name) => ({ slug: slugify(name), name, param: "neighborhood" as const }));
  const members = new Map<string, number>();
  for (const name of NEIGHBORHOODS) {
    const kommune = kommuneFor(name);
    members.set(kommune, (members.get(kommune) ?? 0) + 1);
  }
  const areas = new Set<string>(NEIGHBORHOODS);
  for (const [kommune, n] of members) {
    if (n > 1 && !areas.has(kommune)) places.push({ slug: slugify(kommune), name: kommune, param: "kommune" });
  }
  return places;
})();

export interface Kind {
  path: "lejemaal" | "vaerelser" | "lejligheder";
  head: "seoHeadAll" | "seoHeadRooms" | "seoHeadFlats";
  /** The front page's `form=` value; null is every boligtype. */
  form: "vaerelse" | "lejlighed" | null;
}

export const KINDS: Kind[] = [
  { path: "lejemaal", head: "seoHeadAll", form: null },
  { path: "vaerelser", head: "seoHeadRooms", form: "vaerelse" },
  { path: "lejligheder", head: "seoHeadFlats", form: "lejlighed" },
];

export interface Landing {
  kind: Kind;
  place: Place | null;
}

/** `/vaerelser/noerrebro` → its landing; anything else, including an unknown slug, is null. */
export function parseLanding(pathname: string): Landing | null {
  const match = /^\/(lejemaal|vaerelser|lejligheder)(?:\/([a-z0-9-]+))?\/?$/.exec(pathname);
  if (!match) return null;
  const kind = KINDS.find((k) => k.path === match[1])!;
  if (!match[2]) return { kind, place: null };
  const place = PLACES.find((p) => p.slug === match[2]);
  return place ? { kind, place } : null;
}

export const landingPath = (l: Landing) => `/${l.kind.path}${l.place ? `/${l.place.slug}` : ""}`;

/** The same search on the front page, where the filters can be changed. */
export function landingQuery(l: Landing): string {
  const params = new URLSearchParams();
  if (l.kind.form) params.set("form", l.kind.form);
  if (l.place) params.set(l.place.param, l.place.name);
  return params.toString();
}

const str = (value: unknown) => (typeof value === "string" && value ? value : null);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const obj = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * Whether a listing from /api/listings' shape belongs on a landing. The same
 * two rules listingWhere() writes in SQL for `form=` and `neighborhood=` /
 * `kommune=` — kept that narrow so the page and the list behind its button
 * count the same homes.
 */
export function belongs(l: Landing, listing: Record<string, unknown>): boolean {
  const derived = obj(listing.derived);
  if (l.kind.form === "vaerelse" && listing.record_type !== "room_offer") return false;
  if (l.kind.form === "lejlighed" && !(listing.record_type === "home_offer" && derived.dwelling === "lejlighed")) {
    return false;
  }
  if (!l.place) return true;
  const area = str(listing.neighborhood);
  if (!area) return false;
  return l.place.param === "neighborhood" ? area === l.place.name : kommuneFor(area as never) === l.place.name;
}

/** Every landing, in sitemap order: the three type pages, then each place under each type. */
export function allLandings(): Landing[] {
  const out: Landing[] = [];
  for (const kind of KINDS) out.push({ kind, place: null });
  for (const kind of KINDS) for (const place of PLACES) out.push({ kind, place });
  return out;
}

const heading = (l: Landing) => t("da", l.kind.head, { place: l.place?.name ?? t("da", "seoPlaceAll") });

/** "8.500 kr. · 45 kvm · Amager" — the og card's facts line, for the same reason it is that line. */
function facts(listing: Record<string, unknown>): string {
  const derived = obj(listing.derived);
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  const rent = num(derived.rent_all_in_dkk);
  // A room's size is the room, never the home it sits in — DISPLAYED_SQM's rule.
  const sqm = listing.record_type === "room_offer" ? num(listing.room_sqm) : (num(listing.room_sqm) ?? num(listing.home_sqm));
  return [
    rent === null ? t("da", "seoNoPrice") : `${nf.format(rent)} ${t("da", "unitKr")}`,
    sqm === null ? null : `${nf.format(sqm)} ${t("da", "unitSqm")}`,
    str(listing.neighborhood),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The page. `listings` are the landing's own, newest first; `counts` holds
 * every landing's size so the links can skip the empty ones — a link to an
 * empty page is a crawl spent on nothing.
 */
export function landingHtml(l: Landing, listings: Array<Record<string, unknown>>, counts: Map<string, number>): string {
  const head = heading(l);
  const n = listings.length;
  const url = `${PUBLIC_ORIGIN}${landingPath(l)}`;
  const lede =
    n === 0 ? t("da", "seoEmpty")
    : n === 1 ? t("da", "seoLedeOne", { days: FRESH_DAYS })
    : t("da", "seoLede", { n, days: FRESH_DAYS });
  const description = t("da", "seoDescription", { head, n });
  const shown = listings.slice(0, LANDING_ROWS);
  const query = landingQuery(l);
  const listUrl = query ? `/?${query}` : "/";

  const titleOf = (listing: Record<string, unknown>) =>
    str(obj(listing.derived).title) ?? str(listing.title) ?? t("da", "digestFallbackTitle");

  const rows = shown
    .map((listing) => {
      const id = encodeURIComponent(String(listing.id));
      return `<li><a href="/opslag/${id}">${escapeHtml(titleOf(listing))}</a><span>${escapeHtml(facts(listing))}</span></li>`;
    })
    .join("\n");

  // Links to the other kinds here and to every place under this kind, each
  // only when it has something on it.
  const link = (target: Landing, label: string) => {
    const size = counts.get(landingPath(target)) ?? 0;
    if (size === 0 || landingPath(target) === landingPath(l)) return null;
    return `<li><a href="${landingPath(target)}">${escapeHtml(label)}</a> <span>${size}</span></li>`;
  };
  const kindLinks = KINDS.map((kind) => link({ kind, place: l.place }, heading({ kind, place: l.place })))
    .filter(Boolean)
    .join("\n");
  const placeLinks = PLACES.map((place) => link({ kind: l.kind, place }, place.name))
    .filter(Boolean)
    .join("\n");

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: head,
    description,
    url,
    inLanguage: "da",
    isPartOf: { "@type": "WebSite", name: "boligher", url: `${PUBLIC_ORIGIN}/` },
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: n,
      itemListElement: shown.map((listing, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: titleOf(listing),
        url: `${PUBLIC_ORIGIN}/opslag/${encodeURIComponent(String(listing.id))}`,
      })),
    },
  };
  const body = `<h1>${escapeHtml(head)}</h1>
<p>${escapeHtml(lede)}</p>
${n ? `<ul class="rows">\n${rows}\n</ul>` : ""}
${n > shown.length ? `<p>${escapeHtml(t("da", "seoMore", { n: n - shown.length }))}</p>` : ""}
<a class="cta" href="${escapeHtml(listUrl)}">${escapeHtml(t("da", "seoOpenAll"))} →</a>
${kindLinks ? `<h2>${escapeHtml(t("da", "seoOtherKinds"))}</h2>\n<ul class="links">\n${kindLinks}\n</ul>` : ""}
${placeLinks ? `<h2>${escapeHtml(t("da", "seoPlaces"))}</h2>\n<ul class="links">\n${placeLinks}\n</ul>` : ""}`;
  return page({ title: head, description, url, noindex: n < MIN_INDEXED, ld: jsonLd, body });
}

/**
 * The head every crawlable page shares: title, canonical, social card,
 * stylesheet and its JSON-LD. Shared by the landings and /huslejer so the two
 * cannot drift apart on the canonical, the og tags or the token version.
 */
function docHead(p: { title: string; description: string; url: string; noindex: boolean; ld: unknown }): string {
  // "</" inside a script element ends it whatever the type; a title cannot be
  // allowed to close the block it is data in.
  const ld = JSON.stringify(p.ld).replaceAll("</", "<\\/");
  return `<!doctype html>
<html lang="da">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(p.title)} · boligher</title>
<meta name="description" content="${escapeHtml(p.description)}">
<link rel="canonical" href="${p.url}">${p.noindex ? '\n<meta name="robots" content="noindex, follow">' : ""}
<meta property="og:type" content="website">
<meta property="og:site_name" content="boligher">
<meta property="og:locale" content="da_DK">
<meta property="og:url" content="${p.url}">
<meta property="og:title" content="${escapeHtml(p.title)}">
<meta property="og:description" content="${escapeHtml(p.description)}">
<meta property="og:image" content="${PUBLIC_ORIGIN}/og.png?v=2">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/logo.svg?v=hus2" type="image/svg+xml">
<link rel="stylesheet" href="/tokens.css?v=${TOKENS_VERSION}">
<script type="application/ld+json">${ld}</script>
`;
}

/** A landing's document: the shared head, and the logo back to the front page. */
function page(p: { title: string; description: string; url: string; noindex: boolean; ld: unknown; body: string }): string {
  return `${docHead(p)}<style>
  body { margin: 0; background: var(--bg); color: var(--ink); }
  header { border-bottom: 1px solid var(--line); background: var(--panel); }
  header a { display: inline-flex; align-items: center; gap: 8px; padding: 14px 16px; color: var(--accent); font-weight: 700; font-size: var(--fs-title); text-decoration: none; }
  main { max-width: 720px; margin: 0 auto; padding: 24px 16px 48px; }
  h1 { font-size: var(--fs-title); margin: 0 0 8px; }
  h2 { font-size: var(--fs-body); margin: 32px 0 8px; }
  p { color: var(--muted); margin: 0 0 16px; }
  ul { list-style: none; margin: 0; padding: 0; }
  .rows li { padding: 12px 0; border-bottom: 1px solid var(--line); display: grid; gap: 2px; }
  .rows a { color: var(--ink); font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
  .rows span, .links span { color: var(--muted); font-size: var(--fs-meta); }
  .links { display: flex; flex-wrap: wrap; gap: 8px 16px; }
  .links a, .cta { color: var(--accent); }
  .cta { display: inline-block; margin-top: 16px; font-weight: 600; }
</style>
</head>
<body>
<header><a href="/"><img src="/logo.svg?v=hus2" width="24" height="24" alt="">boligher</a></header>
<main>
${p.body}
</main>
<script src="/beacon.js?v=b1" defer></script>
</body>
</html>
`;
}

/**
 * Below this many priced listings a group gets no median on /huslejer, and a
 * month no average. A median of three rents is one listing's price with
 * company; five is still small, so the page prints the count beside every
 * figure and lets the reader weigh it.
 */
export const MIN_MEDIAN = 5;

export interface RentFigure {
  n: number;
  median: number;
  p25: number;
  p75: number;
}

/**
 * Linear interpolation between the nearest ranks — percentile_cont, so the
 * price chart and this page agree — rounded to 50 kr.: "7.038 kr." claims a
 * precision a few hundred posts read by a model do not have.
 */
function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return Math.round((sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo)) / 50) * 50;
}

function figure(listings: Array<Record<string, unknown>>): RentFigure | null {
  const rents = listings
    .map((listing) => num(obj(listing.derived).rent_all_in_dkk))
    .filter((rent): rent is number => rent !== null)
    .sort((a, b) => a - b);
  if (rents.length === 0) return null;
  return { n: rents.length, median: quantile(rents, 0.5), p25: quantile(rents, 0.25), p75: quantile(rents, 0.75) };
}

const atLeast = (f: RentFigure | null) => (f && f.n >= MIN_MEDIAN ? f : null);

export interface RentStats {
  all: RentFigure | { n: 0 };
  rooms: RentFigure | null;
  flats: RentFigure | null;
  /** Places with a median for rooms or flats, the most priced first. */
  places: Array<{ place: Place; rooms: RentFigure | null; flats: RentFigure | null }>;
}

/**
 * What /huslejer prints, over the same current list the landings show: the
 * all-in monthly rent (rent plus the fixed monthly extras the post names), so a
 * figure here is the figure on the cards. Same rooms and flats as /vaerelser and
 * /lejligheder, by belongs().
 */
export function rentStats(listings: Array<Record<string, unknown>>): RentStats {
  const [all, rooms, flats] = KINDS;
  const of = (kind: Kind, place: Place | null) => listings.filter((x) => belongs({ kind, place }, x));
  const places = PLACES.map((place) => ({
    place,
    rooms: atLeast(figure(of(rooms!, place))),
    flats: atLeast(figure(of(flats!, place))),
  }))
    .filter((p) => p.rooms || p.flats)
    .sort((a, b) => (b.rooms?.n ?? 0) + (b.flats?.n ?? 0) - ((a.rooms?.n ?? 0) + (a.flats?.n ?? 0)));
  return {
    all: figure(of(all!, null)) ?? { n: 0 },
    rooms: figure(of(rooms!, null)),
    flats: figure(of(flats!, null)),
    places,
  };
}

export const RENTS_PATH = "/huslejer";

/** A bucket of priceSeries(): the average all-in rent of the `n` priced lejemål first posted in it. */
export interface RentPoint {
  date: string;
  avg: number;
  n: number;
}

/**
 * One boligtype's rent over time as /api/prices answers it for the price view
 * — priceSeries() in query.ts, monthly, from `from` until today. The same
 * function and so the same measure: the AVERAGE, one observation per lejemål,
 * dated by the first time it was posted, expired ones included. That is what
 * makes this page and /?view=priser state the same figure for the same period;
 * a second definition of "rent over time" here would be a number the reader
 * could find contradicted one click away.
 */
export interface RentSeries {
  from: string;
  to: string;
  points: RentPoint[];
  period: { avg: number | null; n: number };
}

export interface RentHistory {
  rooms: RentSeries | null;
  flats: RentSeries | null;
}

/**
 * Where a boligtype's history begins: the first month with MIN_MEDIAN priced
 * lejemål. The archive holds a few reshared posts from long before boligher read
 * the groups, and a curve opening on a one-listing month a year back is a line
 * drawn across nothing.
 */
export function historyStart(points: RentPoint[]): string | null {
  return points.find((p) => p.n >= MIN_MEDIAN)?.date ?? null;
}

const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const asDay = (date: string) => new Date(`${date}T00:00:00Z`);
// The price view's monthFmt: "jul. 2026".
const monthShort = (date: string) =>
  new Intl.DateTimeFormat("da-DK", { month: "short", year: "numeric", timeZone: "UTC" }).format(asDay(date));
const monthLong = (date: string) =>
  new Intl.DateTimeFormat("da-DK", { month: "long", year: "numeric", timeZone: "UTC" }).format(asDay(date));
const dayMonth = (date: string) =>
  new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "long", timeZone: "UTC" }).format(asDay(date));
// The price view's pctSigned: "+7,7 %", "-3,8 %".
const pctSigned = (value: number) =>
  new Intl.NumberFormat("da-DK", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(value);

/** The months of a series that carry a figure: a thinner one is left out of the curve and the table says "for få". */
const solid = (s: RentSeries) => s.points.filter((p) => p.n >= MIN_MEDIAN);

/** gridValues() in index.html: three to five round values inside the band the data occupies. */
function gridValues(lo: number, hi: number): number[] {
  const raw = (hi - lo) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const out: number[] = [];
  for (let value = Math.ceil(lo / step) * step; value <= hi; value += step) out.push(value);
  return out;
}

/**
 * The price view's curve (renderChart in index.html), drawn on the server. The
 * browser draws its svg at the plot's measured pixel width; with no script that
 * width is unknown, so the line lives in a 100×100 box stretched over the plot,
 * its strokes held at screen width by non-scaling-stroke, and the axis text is
 * HTML placed in percent — 11.5px at every width instead of shrinking with the
 * box on a phone.
 */
function curve(points: RentPoint[], to: string, aria: string): string {
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  const idx = points.map((p) => monthIndex(p.date));
  const first = idx[0]!;
  // The axis runs to the end of the period even when the last months carry no
  // figure: silence at the end must look like silence.
  const last = Math.max(monthIndex(to), idx.at(-1)!);
  const x = (i: number) => (last > first ? ((i - first) / (last - first)) * 100 : 50);
  const values = points.map((p) => p.avg);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  // Not anchored at zero, as in the price view: this is a trend, and a floor at
  // 0 kr. presses a 6.000-7.000 kr. corpus into one flat line.
  const air = hi > lo ? (hi - lo) * 0.12 : Math.max(1, hi * 0.06);
  lo -= air;
  hi += air;
  const y = (value: number) => 100 - ((value - lo) / (hi - lo)) * 100;
  const at = (n: number) => n.toFixed(2);

  const grid = gridValues(lo, hi);
  const lines = grid
    .map((v) => `<line x1="0" x2="100" y1="${at(y(v))}" y2="${at(y(v))}" class="grid" vector-effect="non-scaling-stroke"/>`)
    .join("");
  // A month the series leaves out is a hole in the data, so the line breaks there.
  const d = idx
    .map((n, i) => `${i > 0 && n - idx[i - 1]! === 1 ? "L" : "M"}${at(x(n))} ${at(y(points[i]!.avg))}`)
    .join("");
  // A zero-length segment with a round cap is a dot, and under
  // non-scaling-stroke it stays round however far the box is stretched.
  const dots = idx.map((n, i) => `M${at(x(n))} ${at(y(points[i]!.avg))}h0`).join("");

  const yLabels = grid
    .map((v) => `<span class="hy" style="top: ${at(y(v))}%">${nf.format(v)}<span class="u"> kr.</span></span>`)
    .join("\n");
  // One label per ~80px of track, counted back from the newest month so it is
  // always labelled — the price view's stride. Seven fit the 720px column, three
  // a 390px phone; the ones only the wide plot has room for carry .wide.
  const months = last - first + 1;
  const wide = Math.max(1, Math.ceil(months / 7));
  const narrow = wide * Math.max(1, Math.ceil(Math.ceil(months / wide) / 3));
  const xLabels: string[] = [];
  for (let i = last; i >= first; i -= wide) {
    const place = i === last ? " end" : i === first ? " start" : "";
    const only = (last - i) % narrow ? " wide" : "";
    const date = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;
    xLabels.push(`<span class="hx${place}${only}" style="left: ${at(x(i))}%">${escapeHtml(monthShort(date))}</span>`);
  }

  return `<div class="curve" role="img" aria-label="${escapeHtml(aria)}">
<div class="curve-plot">
<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">${lines}<path class="line" d="${d}" vector-effect="non-scaling-stroke"/><path class="ring" d="${dots}" vector-effect="non-scaling-stroke"/><path class="dot" d="${dots}" vector-effect="non-scaling-stroke"/></svg>
${yLabels}
${xLabels.reverse().join("\n")}
</div>
</div>`;
}

// The price view's "rise" glyph; the fall is the same arrow turned by CSS.
const RISE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V6"/><path d="m6 11 6-6 6 6"/></svg>';

/**
 * The page an answer engine can quote: what renting costs in Copenhagen right
 * now, from boligher's own current list, how it has moved month by month, with
 * the question a person asks as a heading and its answer in FAQPage data. `now`
 * is passed in so the date the page states is testable.
 */
export function rentsHtml(stats: RentStats, history: RentHistory, now: Date): string {
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  const kr = (n: number) => `${nf.format(n)} ${t("da", "unitKr")}`;
  // "kr." closing a sentence would print "kr.." — the collapse t() does for its own strings.
  const sentence = (text: string) => text.replace(/\.\.(?=\s|$)/g, ".");
  const date = new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Copenhagen" }).format(now);
  const title = "Huslejer i København og omegn";
  const url = `${PUBLIC_ORIGIN}${RENTS_PATH}`;
  const rooms = atLeast(stats.rooms);
  const flats = atLeast(stats.flats);

  const answer = (what: string, f: RentFigure | null) =>
    f
      ? sentence(`${what} koster typisk ${kr(f.median)} om måneden. Det er medianen af ${f.n} ${what === "Et værelse" ? "værelser" : "lejligheder"} med pris, slået op de sidste ${FRESH_DAYS} dage, og halvdelen af dem ligger mellem ${kr(f.p25)} og ${kr(f.p75)}.`)
      : null;

  // The cheapest and dearest område for a room, over the areas themselves —
  // a kommune spanning several would compare a district with its own parts.
  const areas = stats.places.filter((p) => p.place.param === "neighborhood" && p.rooms);
  const byRoom = [...areas].sort((a, b) => a.rooms!.median - b.rooms!.median);
  const cheapest = byRoom[0];
  const dearest = byRoom.at(-1);

  // A month is labelled by what it covers: the current one is not over yet.
  const monthName = (s: RentSeries, month: string) =>
    monthIndex(month) === monthIndex(s.to) ? `${monthLong(month)} (til og med ${dayMonth(s.to)})` : monthLong(month);
  const trends = [
    { s: history.rooms, kind: KINDS[1]!, what: "Et værelse", noun: "værelser", label: "Værelser" },
    { s: history.flats, kind: KINDS[2]!, what: "En lejlighed", noun: "lejligheder", label: "Lejligheder" },
  ].flatMap(({ s, ...rest }) => (s && s.period.avg !== null && solid(s).length >= 2 ? [{ s, ...rest }] : []));

  const faq: Array<{ q: string; a: string }> = [];
  const roomAnswer = answer("Et værelse", rooms);
  if (roomAnswer) faq.push({ q: "Hvad koster et værelse i København?", a: roomAnswer });
  const flatAnswer = answer("En lejlighed", flats);
  if (flatAnswer) faq.push({ q: "Hvad koster en lejlighed i København?", a: flatAnswer });
  if (cheapest && dearest && byRoom.length >= 2) {
    faq.push({
      q: "Hvor er det billigst at leje et værelse i København?",
      a: sentence(`Lige nu ${cheapest.place.name}, hvor et værelse typisk koster ${kr(cheapest.rooms!.median)} om måneden. Dyrest er ${dearest.place.name} med ${kr(dearest.rooms!.median)}. Tallene er medianer over de områder, der har mindst ${MIN_MEDIAN} værelser med pris.`),
    });
  }
  if (trends.length) {
    const moves = trends.map(({ s, what }) => {
      const kept = solid(s);
      const a = kept[0]!;
      const b = kept.at(-1)!;
      const move = (b.avg - a.avg) / a.avg;
      const change = b.avg === a.avg ? "uændret" : `${pctSigned(move).replace(/^[-+]/, "")} ${move > 0 ? "mere" : "mindre"}`;
      return `${what} kostede i gennemsnit ${kr(a.avg)} om måneden i ${monthName(s, a.date)} og ${kr(b.avg)} i ${monthName(s, b.date)}, ${change}.`;
    });
    faq.push({
      q: "Hvordan har huslejen udviklet sig i København?",
      a: sentence(`${moves.join(" ")} Det er gennemsnittet af alle lejemål med pris, der blev slået op i måneden, også dem der siden er udløbet — det samme tal som Prisudvikling på boligher.`),
    });
  }
  faq.push({
    q: "Hvor kommer tallene fra?",
    a: `Fra boligopslag i de offentlige Facebook-grupper for bolig i København og omegn og fra udlejere, der slår op direkte på boligher. Huslejen er den månedlige leje plus de faste månedlige udgifter, opslaget nævner, fx aconto. En sprogmodel læser opslagene, så et enkelt tal kan være forkert. Tallene for lige nu er medianer, som tåler det bedre end et gennemsnit; udviklingen måned for måned er gennemsnit, det samme mål som Prisudvikling. Hvert lejemål tælles én gang, også når det er slået op i flere grupper, og tallene opdateres hver time.`,
  });

  const description = [
    "Hvad koster det at leje i København?",
    rooms ? `Et værelse koster typisk ${kr(rooms.median)} og` : "",
    flats ? `en lejlighed ${kr(flats.median)} om måneden,` : "",
    `ud fra ${stats.all.n} aktuelle lejemål fordelt på områder${trends.length ? ", og udviklingen måned for måned" : ""}. Opdateret hver time.`,
  ]
    .filter(Boolean)
    .join(" ");

  const ld = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    name: title,
    description,
    url,
    inLanguage: "da",
    dateModified: now.toISOString(),
    isPartOf: { "@type": "WebSite", name: "boligher", url: `${PUBLIC_ORIGIN}/` },
    mainEntity: faq.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };

  const tile = (label: string, path: string, f: RentFigure | null) =>
    f
      ? `<div class="stat"><span class="stat-n">${escapeHtml(kr(f.median))}</span><span class="stat-l"><a href="${path}">${label}</a>, ${escapeHtml(sentence(`median af ${f.n} med pris. Halvdelen ligger mellem ${kr(f.p25)} og ${kr(f.p75)}.`))}</span></div>`
      : "";
  const tiles = tile("Værelser", "/vaerelser", rooms) + tile("Lejligheder", "/lejligheder", flats);

  // The price view's card: caption, the period's figure with its move, the curve.
  const card = ({ s, kind, noun, label }: (typeof trends)[number]) => {
    const kept = solid(s);
    const a = kept[0]!;
    const b = kept.at(-1)!;
    const move = (b.avg - a.avg) / a.avg;
    const badge =
      b.avg === a.avg
        ? ""
        : `<span class="price-change ${move > 0 ? "up" : "down"}">${RISE}<span>${escapeHtml(`${pctSigned(move)} fra ${monthShort(a.date)} til ${monthShort(b.date)}`)}</span></span>`;
    const aria = `${label}: gennemsnitlig husleje pr. måned fra ${monthLong(a.date)} til ${monthLong(b.date)}, fra ${kr(a.avg)} til ${kr(b.avg)}. Tallene står også i tabellen under graferne.`;
    const live = `/?view=priser&form=${kind.form}&from=${s.from}`;
    return `<section class="panel">
<div class="price-head"><h3>${label} · gns. husleje</h3><div class="price-figure"><span class="price-avg">${escapeHtml(kr(s.period.avg!))}</span>${badge}</div></div>
${curve(kept, s.to, aria)}
<p class="hint">${escapeHtml(sentence(`Gennemsnit af ${nf.format(s.period.n)} ${noun} med pris, slået op fra ${dayMonth(s.from)} ${s.from.slice(0, 4)} til i dag. Udløbne lejemål tæller med.`))} <a href="${escapeHtml(live)}">Se kurven i Prisudvikling</a></p>
</section>`;
  };

  // One row per month, from the earliest start to today, both boligtyper side by side.
  const starts = trends.map(({ s }) => monthIndex(s.from));
  const monthRows: string[] = [];
  if (trends.length) {
    const end = monthIndex(trends[0]!.s.to);
    const cellFor = (s: RentSeries | undefined, month: string) => {
      const p = s?.points.find((x) => x.date === month);
      return p && p.n >= MIN_MEDIAN ? `${escapeHtml(kr(p.avg))} <span>${p.n} stk.</span>` : "<span>for få</span>";
    };
    const series = (kind: Kind) => trends.find((x) => x.kind === kind)?.s;
    for (let i = Math.min(...starts); i <= end; i += 1) {
      const month = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;
      monthRows.push(
        `<tr><th scope="row">${escapeHtml(monthName(trends[0]!.s, month))}</th><td class="num">${cellFor(series(KINDS[1]!), month)}</td><td class="num">${cellFor(series(KINDS[2]!), month)}</td></tr>`,
      );
    }
  }

  const cell = (f: RentFigure | null, kind: Kind, place: Place) =>
    f
      ? `<a href="/${kind.path}/${place.slug}">${escapeHtml(kr(f.median))}</a> <span>${f.n} stk.</span>`
      : "<span>for få</span>";
  const rows = stats.places
    .map(
      (p) =>
        `<tr><th scope="row">${escapeHtml(p.place.param === "kommune" ? `${p.place.name} (hele kommunen)` : p.place.name)}</th><td class="num">${cell(p.rooms, KINDS[1]!, p.place)}</td><td class="num">${cell(p.flats, KINDS[2]!, p.place)}</td></tr>`,
    )
    .join("\n");

  const main = `<div class="intro">
<h1>${escapeHtml(title)}</h1>
<p class="lead">Månedlig husleje i de ${stats.all.n} lejemål, der er slået op de sidste ${FRESH_DAYS} dage${trends.length ? ", og hvordan den har udviklet sig" : ""}. Opdateret ${escapeHtml(date)}.</p>
<p class="hint">Huslejen er den månedlige leje plus de faste udgifter, opslaget nævner. Vil du vælge område, boligtype eller periode selv, så brug <a href="/?view=priser">Prisudvikling</a>.</p>
</div>
${tiles ? `<section class="block">\n<h2 class="eyebrow">Lige nu</h2>\n<div class="stats">${tiles}</div>\n</section>` : ""}
${trends.length ? `<section class="block">\n<h2 class="eyebrow">Udvikling</h2>\n${trends.map(card).join("\n")}\n</section>` : ""}
${monthRows.length ? `<section class="block">\n<h2 class="eyebrow">Gennemsnit pr. måned</h2>\n<p class="hint">Det samme mål som kurverne: gennemsnittet af de lejemål med pris, der blev slået op i måneden. En måned med færre end ${MIN_MEDIAN} står som for få.</p>\n<div class="card"><table>\n<thead><tr><th scope="col">Måned</th><th scope="col">Værelse</th><th scope="col">Lejlighed</th></tr></thead>\n<tbody>\n${monthRows.join("\n")}\n</tbody>\n</table></div>\n</section>` : ""}
${rows ? `<section class="block">\n<h2 class="eyebrow">Efter område</h2>\n<p class="hint">Medianen for hvert område med mindst ${MIN_MEDIAN} lejemål med pris, over de sidste ${FRESH_DAYS} dage.</p>\n<div class="card"><table>\n<thead><tr><th scope="col">Område</th><th scope="col">Værelse</th><th scope="col">Lejlighed</th></tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table></div>\n</section>` : ""}
<section class="block">
<h2 class="eyebrow">Spørgsmål og svar</h2>
<dl class="card faq">
${faq.map(({ q, a }) => `<dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("\n")}
</dl>
</section>
<a class="cta" href="/">${escapeHtml(t("da", "seoOpenAll"))} →</a>`;
  return sitePage({ title, description, url, noindex: false, ld, main });
}

/**
 * /huslejer's document: the site's own chrome rather than the landings' bare
 * one, because it is the crawlable twin of Prisudvikling and should read as a
 * page of boligher. Header, card and figure CSS are copied from grupper.html and
 * index.html — the same page-local trade-off those pages make (CLAUDE.md,
 * "The header is copied into all SEVEN pages"). No script but the beacon: the
 * burger is a popover, which opens without one.
 */
function sitePage(p: { title: string; description: string; url: string; noindex: boolean; ld: unknown; main: string }): string {
  return `${docHead(p)}<script>try{const t=localStorage.getItem("boligher-theme");if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}catch{}</script>
<style>
  .site-header {
    position: sticky; top: 0; z-index: 20;
    display: flex; align-items: center; gap: 10px 12px; flex-wrap: wrap;
    padding: 12px clamp(16px, 3vw, 28px);
    background: var(--panel); border-bottom: 1px solid var(--line);
  }
  .brand { color: inherit; text-decoration: none; }
  .wordmark { display: flex; align-items: center; gap: 7px; padding: 4px 2px; font-size: 19px; line-height: 1; font-weight: 600; letter-spacing: -0.025em; }
  .wordmark .mark { flex: none; width: 24px; height: 24px; }
  .wordmark i { color: var(--accent); font-style: normal; }
  .user-nav { display: flex; align-items: center; gap: 8px; }
  .nav-sep { flex: none; width: 1px; height: 20px; background: var(--line); }
  /* Undoes the UA's [popover] sheet above 860px; see grupper.html. */
  #userNav { display: flex; position: static; inset: auto; width: auto; height: auto; margin: 0 0 0 auto; padding: 0; border: 0; background: none; color: inherit; overflow: visible; }
  .user-nav a { display: inline-flex; align-items: center; height: 32px; padding: 3px 10px; white-space: nowrap; font-size: 13px; color: var(--muted); text-decoration: none; }
  .user-nav a:hover { color: var(--ink); }
  .burger { display: none; align-items: center; justify-content: center; min-width: 44px; height: 44px; margin-block: -6px; padding: 0; border: 0; background: none; color: var(--muted); font: inherit; font-size: 26px; line-height: 1; cursor: pointer; }
  .burger:hover { color: var(--ink); }
  @media (max-width: 860px) {
    .burger { display: inline-flex; margin-left: auto; }
    #userNav:not(:popover-open) { display: none; }
    @supports not selector(:popover-open) { .burger { display: none; } }
    .nav-sep { width: auto; height: 1px; margin: 5px 8px; }
    #userNav:popover-open {
      display: grid; position: fixed; inset: auto;
      top: calc(var(--header-h) + 6px); right: clamp(16px, 3vw, 28px);
      width: auto; height: auto; min-width: 210px; gap: 0; margin: 0; padding: 6px;
      border: 1px solid var(--line-strong); border-radius: var(--radius-sm);
      background: var(--panel); color: var(--ink); overflow: visible; box-shadow: var(--shadow);
    }
    .site-header #userNav a { width: 100%; height: 44px; justify-content: flex-start; padding: 0 12px; border-radius: var(--radius-sm); font-size: 14px; color: var(--ink); }
    .site-header #userNav a:hover { background: var(--accent-soft); color: var(--accent); }
  }

  main { display: flex; flex-direction: column; gap: 24px; max-width: 720px; margin: 0 auto; padding: clamp(16px, 3vw, 28px) clamp(16px, 3vw, 24px) 72px; }
  main:focus { outline: none; }
  .intro, .block { display: flex; flex-direction: column; gap: 8px; }
  .block { gap: 12px; }
  h1 { margin: 0; font-size: clamp(22px, 4vw, 26px); line-height: 1.2; font-weight: 600; letter-spacing: -0.02em; }
  .lead { margin: 0; font-size: 15px; line-height: 1.55; text-wrap: pretty; }
  .hint { margin: 0; font-size: 13px; line-height: 1.5; color: var(--muted); }
  a { color: var(--accent); }
  .eyebrow { margin: 0; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--faint); }
  .stats { display: flex; gap: 12px; }
  .stat { flex: 1 1 0; display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); }
  .stat-n { font-size: 21px; line-height: 1.2; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .stat-l { font-size: 13px; line-height: 1.5; color: var(--faint); }
  @media (max-width: 520px) { .stats { flex-direction: column; } }
  .card { border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); overflow-x: auto; }
  .cta { font-weight: 600; }

  /* The price view's card, from index.html. */
  :root { --series-avg: #0f6d45; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --series-avg: #43a072; } }
  :root[data-theme="dark"] { --series-avg: #43a072; }
  .panel { display: flex; flex-direction: column; gap: 18px; padding: 20px 20px 22px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); box-shadow: var(--shadow); }
  .panel h3 { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  .price-head { display: flex; flex-direction: column; gap: 8px 12px; }
  .price-figure { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; }
  .price-avg { font-size: 30px; font-weight: 600; letter-spacing: -0.02em; color: var(--ink); font-variant-numeric: tabular-nums; }
  .price-change { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }
  .price-change.up { color: var(--warn); }
  .price-change svg { flex: none; width: 14px; height: 14px; }
  .price-change.down svg { transform: rotate(180deg); }

  /* The curve: renderChart's 68px left gutter, 30px under the plot for the
     months and its min(340, max(220, 45% of the width)) height. */
  .curve { position: relative; height: clamp(220px, 40vw, 300px); }
  .curve-plot { position: absolute; inset: 16px 14px 30px 68px; }
  .curve svg { display: block; width: 100%; height: 100%; overflow: visible; }
  .curve .grid { stroke: var(--line); stroke-width: 1; }
  .curve .line { fill: none; stroke: var(--series-avg); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .curve .ring { fill: none; stroke: var(--panel); stroke-width: 11; stroke-linecap: round; }
  .curve .dot { fill: none; stroke: var(--series-avg); stroke-width: 7; stroke-linecap: round; }
  .hy, .hx { position: absolute; font-size: 11.5px; line-height: 1; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .hy { right: calc(100% + 8px); transform: translateY(-50%); }
  .hx { top: calc(100% + 12px); transform: translateX(-50%); }
  .hx.start { transform: none; }
  .hx.end { transform: translateX(-100%); }
  /* The tight axis: the number alone, and every other month label. */
  @media (max-width: 560px) {
    .curve-plot { left: 48px; }
    .hy .u, .hx.wide { display: none; }
  }

  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 10px 14px; border-top: 1px solid var(--line); vertical-align: top; font-weight: 400; }
  thead th { border-top: 0; font-size: 13px; font-weight: 600; color: var(--muted); }
  tbody th { font-weight: 600; }
  td.num { white-space: nowrap; }
  td span { color: var(--faint); font-size: 12px; }
  /* A 390px phone has no room for the count beside the figure: three columns of
     "6.888 kr. 21 stk." scrolled the card sideways and cut the counts off. */
  @media (max-width: 560px) {
    th, td { padding: 10px; }
    td span { display: block; }
  }
  .faq { margin: 0; padding: 4px 14px 14px; }
  .faq dt { margin-top: 12px; font-weight: 600; }
  .faq dd { margin: 4px 0 0; font-size: 14px; line-height: 1.55; color: var(--muted); }

  .site-foot { max-width: 1460px; margin: 0 auto; padding: 20px clamp(16px, 3vw, 28px) 40px; border-top: 1px solid var(--line); color: var(--muted); }
  .site-foot p { margin: 0; max-width: 78ch; font-size: 13px; line-height: 1.55; }
  .site-foot p + p { margin-top: 8px; }
</style>
</head>
<body>
<a class="skip" href="#main">Spring til indholdet</a>
<header class="site-header">
  <a class="brand wordmark" href="/">
    <svg class="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
      <path d="M16 3.5 4.5 12.4v14.3a1.8 1.8 0 0 0 1.8 1.8h19.4a1.8 1.8 0 0 0 1.8-1.8V12.4Z"
            stroke="var(--accent)" stroke-width="2.3" stroke-linejoin="round"/>
      <circle cx="16" cy="17.6" r="3.2" fill="var(--accent)"/>
    </svg><span class="wm-text"><i>bo</i>lig<i>her</i></span>
  </a>
  <p class="tagline">Lejemål fra Facebook-opslag samlet ét sted</p>
  <button type="button" class="burger" popovertarget="userNav" aria-controls="userNav" aria-label="Menu">☰</button>
  <nav class="user-nav" id="userNav" popover aria-label="Menu">
    <a href="/">Lejemål</a>
    <a href="/?view=priser">Prisudvikling</a>
    <span class="nav-sep" aria-hidden="true"></span>
    <a href="/opret">Opret lejemål</a>
    <a href="/beskeder">Beskeder</a>
    <a href="/konto">Konto</a>
  </nav>
</header>
<main id="main" tabindex="-1">
${p.main}
</main>
<footer class="site-foot">
  <p>Vi henter de fleste opslag automatisk fra offentlige boliggrupper på Facebook, og en sprogmodel læser dem igennem. Modellen kan tage fejl. Pris, størrelse og område på kortene er modellens læsning af teksten, ikke udlejerens ord. Tjek altid det originale opslag på Facebook, før du handler på et tal. <a href="/grupper">Se hvilke Facebook-grupper opslagene kommer fra</a>.</p>
  <p>Se også: <a href="/lejemaal">Alle lejemål</a> · <a href="/vaerelser">Værelser til leje</a> · <a href="/lejligheder">Lejligheder til leje</a></p>
</footer>
<script src="/beacon.js?v=b1" defer></script>
</body>
</html>
`;
}

/** Size of every landing over one fetch of the current list. */
export function landingCounts(listings: Array<Record<string, unknown>>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const l of allLandings()) counts.set(landingPath(l), listings.filter((x) => belongs(l, x)).length);
  return counts;
}

/**
 * The private and per-person routes stay out of every crawler. /opslag/:id is
 * deliberately NOT disallowed: a crawler has to fetch the page to read its
 * noindex, and a disallowed URL can still be indexed from links alone.
 */
export function robotsTxt(): string {
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin",
    "Disallow: /konto",
    "Disallow: /beskeder",
    "Disallow: /auth/",
    "Disallow: /agent/",
    "Disallow: /api/me",
    "Disallow: /api/mine",
    "Disallow: /api/agents",
    "Disallow: /api/beskeder",
    "Disallow: /opslag/*/facebook",
    "",
    `Sitemap: ${PUBLIC_ORIGIN}/sitemap.xml`,
    "",
  ].join("\n");
}

/** The front page in both languages, the group list and every landing that holds something. */
export function sitemapXml(counts: Map<string, number>): string {
  // /?lang=en is the front page's English alternate (hreflang), with its own canonical.
  const paths = ["/", "/?lang=en", "/grupper", RENTS_PATH, ...allLandings().map(landingPath).filter((p) => indexable(counts, p))];
  const urls = paths.map((p) => `  <url><loc>${PUBLIC_ORIGIN}${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

/**
 * The llms.txt convention (llmstxt.org): what the site is and where its
 * readable pages are, in Markdown, for an agent deciding what to fetch.
 */
export function llmsTxt(counts: Map<string, number>): string {
  const total = counts.get("/lejemaal") ?? 0;
  const line = (l: Landing) => {
    const size = counts.get(landingPath(l)) ?? 0;
    return size >= MIN_INDEXED ? `- [${heading(l)}](${PUBLIC_ORIGIN}${landingPath(l)}): ${size} lejemål` : null;
  };
  const kinds = KINDS.map((kind) => line({ kind, place: null })).filter(Boolean);
  const places = PLACES.map((place) => line({ kind: KINDS[0]!, place })).filter(Boolean);
  return [
    "# boligher",
    "",
    `> Lejeboliger i København og omegn, samlet fra de offentlige Facebook-grupper for bolig. Værelser, lejligheder, huse og kollektiver fra de sidste ${FRESH_DAYS} dage — i alt ${total} lejemål lige nu. Hvert lejemål står én gang, også når det er slået op i flere grupper, og listen opdateres hver time. Gratis at bruge, uden login.`,
    "",
    "Siden er på dansk og engelsk. Priser er månedlig husleje i danske kroner.",
    "",
    "## Boligtyper",
    "",
    ...kinds,
    "",
    ...(places.length ? ["## Områder", "", ...places, ""] : []),
    "## Huslejer",
    "",
    `- [Huslejer i København og omegn](${PUBLIC_ORIGIN}${RENTS_PATH}): medianhusleje for værelser og lejligheder, i alt og efter område, over de aktuelle lejemål, og gennemsnittet måned for måned`,
    "",
    "## Søgning",
    "",
    `- [Forsiden med filtre](${PUBLIC_ORIGIN}/): filtrér på pris, størrelse, område, boligtype, møblering, lejeperiode og indflytning. Filtrene står i adressen, fx ${PUBLIC_ORIGIN}/?form=vaerelse&neighborhood=N%C3%B8rrebro&rentMax=6000`,
    `- [Facebook-grupperne](${PUBLIC_ORIGIN}/grupper): hvilke grupper boligher læser`,
    "",
  ].join("\n");
}

/**
 * The front page as Google should index it in each language. public/index.html
 * is the Danish page; /?lang=en is its English alternate (hreflang in the
 * head), so its title, description, canonical and `lang` must say English in
 * the HTML itself — a crawler that runs no script would otherwise index the
 * English URL as a Danish page, and one that does would see the canonical
 * pointing away from the URL it was told is the English version.
 * seo.test.ts runs this against the real file, so a markup change that stops
 * a pattern matching fails there rather than silently serving Danish.
 */
export function frontPage(html: string, lang: Lang): string {
  if (lang === "da") return html;
  return html
    .replace('<html lang="da">', '<html lang="en">')
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(t("en", "frontTitle"))}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeHtml(t("en", "frontDescription"))}">`)
    .replace('<link rel="canonical" href="https://boligher.dk/">', `<link rel="canonical" href="${PUBLIC_ORIGIN}/?lang=en">`);
}
