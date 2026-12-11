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
import { FRESH_DAYS, SOURCES } from "../config";
import { kommuneFor } from "../derive";
import { t, type Lang } from "../i18n";
import { escapeHtml, PUBLIC_ORIGIN } from "../mail";
import { NEIGHBORHOODS } from "../schema";
import type { MedianRow } from "./query";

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

/**
 * A link that keeps the reader's language: the English pages are the Danish
 * paths with ?lang=en, the front page's own pattern, and an English page that
 * linked on to Danish ones would hand the reader back to the other language
 * one click in.
 */
export function withLang(href: string, lang: Lang): string {
  return lang === "da" ? href : `${href}${href.includes("?") ? "&" : "?"}lang=en`;
}

/**
 * The DA/EN switch on the landings and /huslejer: plain links between the
 * page's two versions, so it works without script and names the pair the way
 * hreflang does. Every other parameter rides along — a utm tag should survive a
 * change of language. The look is /konto's segmented language picker, smaller.
 */
function langSwitch(path: string, search: string, lang: Lang): string {
  const href = (to: Lang) => {
    const params = new URLSearchParams(search);
    params.delete("lang");
    if (to === "en") params.set("lang", "en");
    const query = params.toString();
    return escapeHtml(query ? `${path}?${query}` : path);
  };
  const link = (to: Lang, label: string) =>
    `<a href="${href(to)}" hreflang="${to}" lang="${to}"${to === lang ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<nav class="lang" aria-label="${escapeHtml(t(lang, "siteLanguage"))}">${link("da", "DA")}${link("en", "EN")}</nav>`;
}

/** /konto's .seg, at header height: the lit half is the page's own language. */
const LANG_SWITCH_CSS = `
  .lang { display: inline-flex; flex: none; gap: 2px; padding: 3px; border-radius: var(--radius-pill); background: var(--line); }
  .lang a { display: inline-flex; align-items: center; min-height: 28px; padding: 0 10px; border-radius: var(--radius-pill); color: var(--muted); font-size: var(--fs-meta); font-weight: 600; text-decoration: none; }
  .lang a:hover { color: var(--ink); }
  .lang a[aria-current] { background: var(--panel); color: var(--ink); box-shadow: var(--shadow); }`;

/** Place names stay as written; only the kommune label reads differently in English. */
const placeName = (place: Place, lang: Lang) =>
  place.param === "kommune" && place.name === "København" ? t(lang, "seoCopenhagen") : place.name;

const heading = (l: Landing, lang: Lang = "da") =>
  t(lang, l.kind.head, { place: l.place ? placeName(l.place, lang) : t(lang, "seoPlaceAll") });

/** "8.500 kr. · 45 kvm · Amager" — the og card's facts line, for the same reason it is that line. */
function facts(listing: Record<string, unknown>, lang: Lang): string {
  const derived = obj(listing.derived);
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  const rent = num(derived.rent_all_in_dkk);
  // A room's size is the room, never the home it sits in — DISPLAYED_SQM's rule.
  const sqm = listing.record_type === "room_offer" ? num(listing.room_sqm) : (num(listing.room_sqm) ?? num(listing.home_sqm));
  return [
    rent === null ? t(lang, "seoNoPrice") : `${nf.format(rent)} ${t(lang, "unitKr")}`,
    sqm === null ? null : `${nf.format(sqm)} ${t(lang, "unitSqm")}`,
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
export function landingHtml(
  l: Landing,
  listings: Array<Record<string, unknown>>,
  counts: Map<string, number>,
  lang: Lang = "da",
  search = "",
): string {
  const head = heading(l, lang);
  const n = listings.length;
  const path = landingPath(l);
  const url = `${PUBLIC_ORIGIN}${withLang(path, lang)}`;
  const lede =
    n === 0 ? t(lang, "seoEmpty")
    : n === 1 ? t(lang, "seoLedeOne", { days: FRESH_DAYS })
    : t(lang, "seoLede", { n, days: FRESH_DAYS });
  const description = t(lang, "seoDescription", { head, n });
  const shown = listings.slice(0, LANDING_ROWS);
  const query = landingQuery(l);
  const listUrl = withLang(query ? `/?${query}` : "/", lang);

  const titleOf = (listing: Record<string, unknown>) =>
    str(obj(listing.derived).title) ?? str(listing.title) ?? t(lang, "digestFallbackTitle");
  const listingPath = (listing: Record<string, unknown>) =>
    withLang(`/opslag/${encodeURIComponent(String(listing.id))}`, lang);

  const rows = shown
    .map((listing) => `<li><a href="${listingPath(listing)}">${escapeHtml(titleOf(listing))}</a><span>${escapeHtml(facts(listing, lang))}</span></li>`)
    .join("\n");

  // Links to the other kinds here and to every place under this kind, each
  // only when it has something on it.
  const link = (target: Landing, label: string) => {
    const size = counts.get(landingPath(target)) ?? 0;
    if (size === 0 || landingPath(target) === landingPath(l)) return null;
    return `<li><a href="${withLang(landingPath(target), lang)}">${escapeHtml(label)}</a> <span>${size}</span></li>`;
  };
  const kindLinks = KINDS.map((kind) => link({ kind, place: l.place }, heading({ kind, place: l.place }, lang)))
    .filter(Boolean)
    .join("\n");
  const placeLinks = PLACES.map((place) => link({ kind: l.kind, place }, placeName(place, lang)))
    .filter(Boolean)
    .join("\n");

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: head,
    description,
    url,
    inLanguage: lang,
    isPartOf: { "@type": "WebSite", name: "boligher", url: `${PUBLIC_ORIGIN}${withLang("/", lang)}` },
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: n,
      itemListElement: shown.map((listing, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: titleOf(listing),
        url: `${PUBLIC_ORIGIN}${listingPath(listing)}`,
      })),
    },
  };
  const body = `<h1>${escapeHtml(head)}</h1>
<p>${escapeHtml(lede)}</p>
${n ? `<ul class="rows">\n${rows}\n</ul>` : ""}
${n > shown.length ? `<p>${escapeHtml(t(lang, "seoMore", { n: n - shown.length }))}</p>` : ""}
<a class="cta" href="${escapeHtml(listUrl)}">${escapeHtml(t(lang, "seoOpenAll"))} →</a>
${kindLinks ? `<h2>${escapeHtml(t(lang, "seoOtherKinds"))}</h2>\n<ul class="links">\n${kindLinks}\n</ul>` : ""}
${placeLinks ? `<h2>${escapeHtml(t(lang, "seoPlaces"))}</h2>\n<ul class="links">\n${placeLinks}\n</ul>` : ""}`;
  return page({ title: head, description, path, search, lang, noindex: n < MIN_INDEXED, ld: jsonLd, body });
}

/**
 * The head every crawlable page shares: title, canonical, social card,
 * stylesheet and its JSON-LD. Shared by the landings and /huslejer so the two
 * cannot drift apart on the canonical, the og tags or the token version.
 */
function docHead(p: { title: string; description: string; path: string; lang: Lang; noindex: boolean; ld: unknown }): string {
  // "</" inside a script element ends it whatever the type; a title cannot be
  // allowed to close the block it is data in.
  const ld = JSON.stringify(p.ld).replaceAll("</", "<\\/");
  // Canonical to itself in each language, and both versions name the same
  // pair — the front page's hreflang, with the Danish path as x-default.
  const url = `${PUBLIC_ORIGIN}${withLang(p.path, p.lang)}`;
  return `<!doctype html>
<html lang="${p.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(p.title)} · boligher</title>
<meta name="description" content="${escapeHtml(p.description)}">
<link rel="canonical" href="${url}">${p.noindex ? '\n<meta name="robots" content="noindex, follow">' : ""}
<link rel="alternate" hreflang="da" href="${PUBLIC_ORIGIN}${p.path}">
<link rel="alternate" hreflang="en" href="${PUBLIC_ORIGIN}${withLang(p.path, "en")}">
<link rel="alternate" hreflang="x-default" href="${PUBLIC_ORIGIN}${p.path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="boligher">
<meta property="og:locale" content="${p.lang === "en" ? "en_GB" : "da_DK"}">
<meta property="og:url" content="${url}">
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
function page(p: { title: string; description: string; path: string; search: string; lang: Lang; noindex: boolean; ld: unknown; body: string }): string {
  return `${docHead(p)}<style>
  body { margin: 0; background: var(--bg); color: var(--ink); }
  header { display: flex; align-items: center; justify-content: space-between; padding-right: 16px; border-bottom: 1px solid var(--line); background: var(--panel); }
  header a { display: inline-flex; align-items: center; gap: 8px; padding: 14px 16px; color: var(--accent); font-weight: 700; font-size: var(--fs-title); text-decoration: none; }${LANG_SWITCH_CSS}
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
<header><a href="${withLang("/", p.lang)}"><img src="/logo.svg?v=hus2" width="24" height="24" alt="">boligher</a>${langSwitch(p.path, p.search, p.lang)}</header>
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

/**
 * /huslejer's history: rentMedians()' cells, and today as the database counts
 * it, so the current month can be named as unfinished.
 */
export interface RentHistory {
  today: string;
  rows: MedianRow[];
}

/**
 * How a source is named on the page: the front page's own source filter's
 * labels, so the two cannot call one landlord two things.
 */
const SOURCE_NAMES: Record<string, string> = {
  facebook: "Facebook",
  manual: "boligher",
  heimstaden: "Heimstaden",
  kereby: "Kereby",
  letsstay: "Lets Stay",
  balder: "Balder",
  akf: "AKF",
  newsec: "Newsec",
};
const sourceName = (key: string) => SOURCE_NAMES[key] ?? key;

const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthDate = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;
const asDay = (date: string) => new Date(`${date}T00:00:00Z`);
// Months and dates follow the language, as on the front page; figures stay
// Danish ("6.200 kr.", "+7,7 %") in both, because they are kroner in Denmark.
const locale = (lang: Lang) => (lang === "en" ? "en-GB" : "da-DK");
// The price view's monthFmt: "jul. 2026", "Jul 2026".
const monthShort = (date: string, lang: Lang = "da") =>
  new Intl.DateTimeFormat(locale(lang), { month: "short", year: "numeric", timeZone: "UTC" }).format(asDay(date));
const monthLong = (date: string, lang: Lang = "da") =>
  new Intl.DateTimeFormat(locale(lang), { month: "long", year: "numeric", timeZone: "UTC" }).format(asDay(date));
const dayMonth = (date: string, lang: Lang = "da") =>
  new Intl.DateTimeFormat(locale(lang), { day: "numeric", month: "long", timeZone: "UTC" }).format(asDay(date));
// The price view's pctSigned: "+7,7 %", "-3,8 %".
const pctSigned = (value: number) =>
  new Intl.NumberFormat("da-DK", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(value);
// The same 50 kr. every figure on this page is rounded to; see quantile().
const r50 = (value: number) => Math.round(value / 50) * 50;

interface Cell {
  month: number;
  median: number;
  n: number;
}

/** One row of the page: a total, an område or a source, over the type's months. */
interface Line {
  key: string | null;
  /** Every month it has rows in, thin ones included, oldest first. */
  cells: Cell[];
  /** The months with MIN_MEDIAN or more — the only ones that get a figure. */
  solid: Cell[];
  /** The figure a row leads with: the last FULL month with one, else the newest. */
  pick: Cell;
  /** The first month with a figure; the move is measured from here. */
  first: Cell;
  n: number;
}

interface KindHistory {
  kind: Kind;
  /** "værelser" / "lejligheder" in a sentence. */
  noun: string;
  label: string;
  start: number;
  end: number;
  total: Line;
  areas: Line[];
  sources: Line[];
  /** Sources with no month of MIN_MEDIAN, named rather than left out silently. */
  thin: string[];
  /** Every source's months, thin ones included: what a month's total is made of. */
  raw: Array<{ key: string; cells: Cell[] }>;
}

function line(key: string | null, rows: MedianRow[], from: number, current: number): Line | null {
  const cells = rows
    .map((row) => ({ month: monthIndex(row.month), median: r50(row.median), n: row.n }))
    .filter((c) => c.month >= from)
    .sort((a, b) => a.month - b.month);
  const solid = cells.filter((c) => c.n >= MIN_MEDIAN);
  if (!solid.length) return null;
  const pick = solid.filter((c) => c.month < current).at(-1) ?? solid.at(-1)!;
  return { key, cells, solid, pick, first: solid[0]!, n: cells.reduce((sum, c) => sum + c.n, 0) };
}

/**
 * One boligtype's history out of the cells: where it starts (the first month
 * of the TOTAL with MIN_MEDIAN — the archive holds a few reshared posts from
 * long before boligher read the groups, and a curve opening on a one-listing
 * month a year back is a line across nothing), and every område and source
 * with at least one month that says something.
 */
function kindHistory(history: RentHistory, kind: Kind, noun: string, label: string): KindHistory | null {
  const own = history.rows.filter((row) => row.form === kind.form);
  const current = monthIndex(history.today);
  const totalRows = own.filter((row) => row.axis === "all");
  const start = totalRows
    .filter((row) => row.n >= MIN_MEDIAN)
    .map((row) => monthIndex(row.month))
    .sort((a, b) => a - b)[0];
  if (start === undefined) return null;
  const total = line(null, totalRows, start, current)!;
  const keysOf = (axis: "area" | "source") => [...new Set(own.filter((row) => row.axis === axis).map((row) => row.key!))];
  const group = (axis: "area" | "source") => {
    const keys = keysOf(axis);
    return keys
      .map((key) => line(key, own.filter((row) => row.axis === axis && row.key === key), start, current))
      .filter((l): l is Line => l !== null)
      .sort((a, b) => b.n - a.n);
  };
  const sources = group("source");
  const shown = new Set(sources.map((l) => l.key));
  return {
    kind,
    noun,
    label,
    start,
    end: Math.max(current, total.cells.at(-1)!.month),
    total,
    areas: group("area"),
    sources,
    thin: SOURCES.filter((s) => !shown.has(s)).map(sourceName),
    raw: keysOf("source").map((key) => ({
      key,
      cells: own
        .filter((row) => row.axis === "source" && row.key === key && monthIndex(row.month) >= start)
        .map((row) => ({ month: monthIndex(row.month), median: r50(row.median), n: row.n }))
        .sort((a, b) => a.month - b.month),
    })).filter((x) => x.cells.length),
  };
}

/** gridValues() in index.html: three to five round values inside the band the data occupies. */
function gridValues(lo: number, hi: number): number[] {
  const raw = (hi - lo) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const out: number[] = [];
  for (let value = Math.ceil(lo / step) * step; value <= hi; value += step) out.push(value);
  return out;
}

/** The band a line is drawn in: not anchored at zero, and a flat line gets air — the price view's rule. */
function band(values: number[]): [number, number] {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const air = hi > lo ? (hi - lo) * 0.12 : Math.max(1, hi * 0.06);
  return [lo - air, hi + air];
}

/** A month left out is a hole in the data, so the line breaks there. */
function pathOf(cells: Cell[], x: (i: number) => number, y: (v: number) => number): string {
  return cells
    .map((c, i) => `${i > 0 && c.month - cells[i - 1]!.month === 1 ? "L" : "M"}${x(c.month).toFixed(2)} ${y(c.median).toFixed(2)}`)
    .join("");
}

/**
 * The price view's curve (renderChart in index.html), drawn on the server. The
 * browser draws its svg at the plot's measured pixel width; with no script that
 * width is unknown, so the line lives in a 100×100 box stretched over the plot,
 * its strokes held at screen width by non-scaling-stroke, and the axis text is
 * HTML placed in percent — 11.5px at every width instead of shrinking with the
 * box on a phone.
 */
function curve(cells: Cell[], first: number, last: number, aria: string, lang: Lang): string {
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  const x = (i: number) => (last > first ? ((i - first) / (last - first)) * 100 : 50);
  const [lo, hi] = band(cells.map((c) => c.median));
  const y = (value: number) => 100 - ((value - lo) / (hi - lo)) * 100;
  const at = (n: number) => n.toFixed(2);

  const grid = gridValues(lo, hi);
  const lines = grid
    .map((v) => `<line x1="0" x2="100" y1="${at(y(v))}" y2="${at(y(v))}" class="grid" vector-effect="non-scaling-stroke"/>`)
    .join("");
  // A zero-length segment with a round cap is a dot, and under
  // non-scaling-stroke it stays round however far the box is stretched.
  const dots = cells.map((c) => `M${at(x(c.month))} ${at(y(c.median))}h0`).join("");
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
    xLabels.push(`<span class="hx${place}${only}" style="left: ${at(x(i))}%">${escapeHtml(monthShort(monthDate(i), lang))}</span>`);
  }

  return `<div class="curve" role="img" aria-label="${escapeHtml(aria)}">
<div class="curve-plot">
<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">${lines}<path class="line" d="${pathOf(cells, x, y)}" vector-effect="non-scaling-stroke"/><path class="ring" d="${dots}" vector-effect="non-scaling-stroke"/><path class="dot" d="${dots}" vector-effect="non-scaling-stroke"/></svg>
${yLabels}
${xLabels.reverse().join("\n")}
</div>
</div>`;
}

/**
 * A row's sparkline: the same months on the same x axis for every row of a
 * list, so two rows can be read against each other in time, and each row's
 * own band on y, because what it shows is the shape — the figure beside it is
 * the number. The dot is the month the figure is.
 */
function spark(l: Line, first: number, last: number): string {
  const x = (i: number) => (last > first ? ((i - first) / (last - first)) * 100 : 50);
  const [lo, hi] = band(l.solid.map((c) => c.median));
  const y = (value: number) => 100 - ((value - lo) / (hi - lo)) * 100;
  const dot = `M${x(l.pick.month).toFixed(2)} ${y(l.pick.median).toFixed(2)}h0`;
  return `<svg class="spark" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path class="line" d="${pathOf(l.solid, x, y)}" vector-effect="non-scaling-stroke"/><path class="dot" d="${dot}" vector-effect="non-scaling-stroke"/></svg>`;
}

// The price view's "rise" glyph; the fall is the same arrow turned by CSS.
const RISE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V6"/><path d="m6 11 6-6 6 6"/></svg>';

/**
 * The basis both ends of a move need, in an område or udlejer row and in the
 * FAQ's biggest rise and fall. 5 is enough to state a median, not to compare
 * two: a median of five moves by double digits on one room (Amager's rooms read
 * -23,5 % from a five-room July). 20 is the basis the price view's fordeling
 * already asks before it draws a p90.
 */
const MIN_MOVE = 20;

/**
 * A row's move from its first to its latest full month with MIN_MOVE behind
 * each, or null where it has no such pair. The current month is left out
 * because it is not over.
 */
function steadyMove(l: Line, current: number): { a: Cell; b: Cell; move: number } | null {
  const a = l.cells.find((c) => c.n >= MIN_MOVE);
  const b = l.cells.filter((c) => c.n >= MIN_MOVE && c.month < current).at(-1);
  return a && b && a.month < b.month ? { a, b, move: (b.median - a.median) / a.median } : null;
}

/** First month's figure against the row's own: null where the two are the same month. */
const moveOf = (l: Line) => (l.pick.month === l.first.month ? null : (l.pick.median - l.first.median) / l.first.median);

/**
 * The page an answer engine can quote: how the median rent for a room and a
 * flat in Copenhagen has moved month by month over everything boligher has
 * read, in total, per område and per udlejer, with the questions a person asks
 * answered in FAQPage data out of the same numbers. `now` is passed in so the
 * date the page states is testable.
 */
export function rentsHtml(stats: RentStats, history: RentHistory, now: Date, lang: Lang = "da", search = ""): string {
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  const kr = (n: number) => `${nf.format(n)} ${t(lang, "unitKr")}`;
  const L = (key: Parameters<typeof t>[1], vars?: Record<string, string | number>) => t(lang, key, vars);
  // A dictionary string with HTML in its slots: the words are escaped, the
  // slots are markup this function built.
  const html = (key: Parameters<typeof t>[1], slots: Record<string, string>) =>
    escapeHtml(t(lang, key)).replace(/\{(\w+)\}/g, (whole, name: string) => slots[name] ?? whole);
  const date = new Intl.DateTimeFormat(locale(lang), { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Copenhagen" }).format(now);
  const title = L("rentsTitle");
  const rooms = atLeast(stats.rooms);
  const flats = atLeast(stats.flats);
  const current = monthIndex(history.today);
  const long = (i: number) => monthLong(monthDate(i), lang);
  const short = (i: number) => monthShort(monthDate(i), lang);
  // The month a figure is from, said with the figure: the current one is not over yet.
  const whenLong = (i: number) => (i === current ? L("rentsUntil", { month: long(i), day: dayMonth(history.today, lang) }) : long(i));
  const whenShort = (i: number) => (i === current ? L("rentsSoFar", { month: short(i) }) : short(i));
  const moved = (move: number) => L(move > 0 ? "rentsMore" : "rentsLess", { pct: pctSigned(move).replace(/^[-+]/, "") });
  const link = (href: string) => escapeHtml(withLang(href, lang));

  const kinds = [
    kindHistory(history, KINDS[1]!, L("rentsRoomsNoun"), L("rentsRooms")),
    kindHistory(history, KINDS[2]!, L("rentsFlatsNoun"), L("rentsFlats")),
  ].filter((k): k is KindHistory => k !== null);
  const one = (k: KindHistory) => L(k.kind.form === "vaerelse" ? "rentsRoomOne" : "rentsFlatOne");
  const since = kinds.length ? long(Math.min(...kinds.map((k) => k.start))) : "";

  /**
   * A source that only starts partway through the history is not a market that
   * moved: the month it joins, the total's median carries homes no earlier month
   * had. Said in one sentence where it happens, with the Facebook median beside
   * it, because that is the series that was there all along.
   */
  const feedNote = (k: KindHistory) => {
    const feeds = k.raw.filter((l) => l.key !== "facebook" && l.key !== "manual");
    const joined = Math.min(...feeds.map((l) => l.cells[0]!.month));
    if (!feeds.length || joined <= k.start) return null;
    const total = k.total.cells.find((c) => c.month === joined);
    const facebook = k.sources.find((l) => l.key === "facebook")?.solid.find((c) => c.month === joined);
    if (!total || total.n < MIN_MEDIAN || !facebook || total.median === facebook.median) return null;
    const there = feeds
      .filter((l) => l.cells.some((c) => c.month === joined))
      .sort((a, b) => b.cells.find((c) => c.month === joined)!.n - a.cells.find((c) => c.month === joined)!.n);
    const n = there.reduce((sum, l) => sum + l.cells.find((c) => c.month === joined)!.n, 0);
    return L("rentsFeedNote", {
      month: long(joined),
      names: there.map((l) => sourceName(l.key)).join(", "),
      n,
      total: total.n,
      noun: k.noun,
      monthName: new Intl.DateTimeFormat(locale(lang), { month: "long", timeZone: "UTC" }).format(asDay(monthDate(joined))),
      dir: L(total.median > facebook.median ? "rentsUp" : "rentsDown"),
      median: kr(total.median),
      facebook: kr(facebook.median),
    });
  };

  const faq: Array<{ q: string; a: string }> = [];
  for (const k of kinds) {
    const { first, pick } = k.total;
    const move = moveOf(k.total);
    const last = k.total.solid.at(-1)!;
    const parts = [
      move === null
        ? L("rentsATrendOne", { one: one(k), b: kr(pick.median), to: whenLong(pick.month) })
        : L("rentsATrend", { one: one(k), a: kr(first.median), from: whenLong(first.month), b: kr(pick.median), to: whenLong(pick.month), moved: moved(move) }),
      last.month !== pick.month ? L("rentsALatest", { month: whenLong(last.month), c: kr(last.median) }) : "",
      feedNote(k) ?? "",
    ];
    faq.push({ q: L("rentsQTrend", { one: one(k) }), a: parts.filter(Boolean).join(" ") });
  }
  // Rise and fall per område, each over its own first and last month with a
  // figure — but only between months of MIN_MOVE: a median of five that moves
  // 60 % is one room, and this is the sentence an answer engine will quote.
  const extremes = kinds.flatMap((k) => {
    const moving = k.areas
      .map((l) => {
        const step = steadyMove(l, current);
        return step && { l, ...step };
      })
      .filter((x) => x !== null)
      .sort((x, y) => y.move - x.move);
    if (moving.length < 2) return [];
    const say = ({ l, a, b, move }: (typeof moving)[number]) =>
      L("rentsSay", { area: l.key!, a: kr(a.median), from: short(a.month), b: kr(b.median), to: short(b.month), pct: pctSigned(move) });
    const up = moving[0]!;
    const down = moving.at(-1)!;
    const bits = [up.move > 0 ? L("rentsRose", { say: say(up) }) : "", down.move < 0 ? L("rentsFell", { say: say(down) }) : ""].filter(Boolean);
    return bits.length ? [L("rentsAAreas", { noun: k.noun, bits: bits.join(L("rentsAnd")) })] : [];
  });
  if (extremes.length) {
    faq.push({ q: L("rentsQAreas"), a: `${extremes.join(" ")} ${L("rentsAAreasTail", { n: MIN_MOVE })}` });
  }
  const compare = kinds.flatMap((k) => {
    const facebook = k.sources.find((l) => l.key === "facebook");
    const others = k.sources.filter((l) => l.key !== "facebook");
    if (!facebook) return [];
    // The newest month where Facebook and a landlord both have a figure.
    const month = [...facebook.solid].reverse().find((c) => others.some((l) => l.solid.some((o) => o.month === c.month)));
    if (!month) {
      return [
        facebook.n === k.total.n
          ? L("rentsAOwnersAll", { n: nf.format(k.total.n), noun: k.noun })
          : L("rentsAOwnersMost", { n: nf.format(facebook.n), total: nf.format(k.total.n), noun: k.noun }),
      ];
    }
    const theirs = others
      .map((l) => ({ l, c: l.solid.find((o) => o.month === month.month) }))
      .filter((x): x is { l: Line; c: Cell } => x.c !== undefined)
      .map(({ l, c }) => `${sourceName(l.key!)} ${kr(c.median)}`);
    return [L("rentsAOwners", { month: whenLong(month.month), noun: k.noun, fb: kr(month.median), list: theirs.join(", ") })];
  });
  if (compare.length) faq.push({ q: L("rentsQOwners"), a: compare.join(" ") });
  if (rooms || flats) {
    faq.push({
      q: L("rentsQNow"),
      a: [
        rooms ? L("rentsANowRoom", { kr: kr(rooms.median), n: rooms.n }) : "",
        flats ? L("rentsANowFlat", { kr: kr(flats.median), n: flats.n }) : "",
        L("rentsANowTail", { days: FRESH_DAYS }),
      ]
        .filter(Boolean)
        .join(" "),
    });
  }
  faq.push({
    q: L("rentsQSource"),
    a: L("rentsASource", { feeds: SOURCES.filter((s) => s !== "facebook" && s !== "manual").map(sourceName).join(", ") }),
  });

  const description = [
    L(kinds.length ? "rentsDescTrend" : "rentsDescNow"),
    kinds.length ? L("rentsDescSince", { nouns: kinds.map((k) => k.noun).join(L("rentsAnd")), month: since }) : "",
    rooms ? L("rentsDescRoom", { kr: kr(rooms.median) }) : "",
    L("rentsDescHourly"),
  ]
    .filter(Boolean)
    .join(" ");

  const ld = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    name: title,
    description,
    url: `${PUBLIC_ORIGIN}${withLang(RENTS_PATH, lang)}`,
    inLanguage: lang,
    dateModified: now.toISOString(),
    isPartOf: { "@type": "WebSite", name: "boligher", url: `${PUBLIC_ORIGIN}${withLang("/", lang)}` },
    mainEntity: faq.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };

  const badge = (move: number | null, from: number, to: number) =>
    move === null || move === 0
      ? ""
      : `<span class="price-change ${move > 0 ? "up" : "down"}">${RISE}<span>${escapeHtml(L("rentsBadge", { pct: pctSigned(move), from: short(from), to: short(to) }))}</span></span>`;

  // A row per område or udlejer, grupper.html's list shape: name and basis,
  // the sparkline, the figure and its month, and the move with the two months
  // it is between — they need not be the figure's month or the row's first.
  const monthOnly = (i: number) =>
    new Intl.DateTimeFormat(locale(lang), { month: "short", timeZone: "UTC" }).format(asDay(monthDate(i)));
  const rowsOf = (k: KindHistory, lines: Line[], name: (l: Line) => string) =>
    lines
      .map((l) => {
        const step = steadyMove(l, current);
        const change = step
          ? `${escapeHtml(pctSigned(step.move))}<small>${escapeHtml(`${monthOnly(step.a.month)}–${monthOnly(step.b.month)}`)}</small>`
          : "";
        return `<li class="trow"><span class="tname">${name(l)}<small>${escapeHtml(L("rentsWithPrice", { n: nf.format(l.n) }))}</small></span>${spark(l, k.start, k.end)}<span class="tfig">${escapeHtml(kr(l.pick.median))}<small>${escapeHtml(whenShort(l.pick.month))}</small></span><span class="tchg${step === null ? "" : step.move > 0 ? " up" : " down"}">${change}</span></li>`;
      })
      .join("\n");

  // Every month × row as text, for a reader the sparklines are only a shape to.
  const table = (k: KindHistory, head: string, lines: Line[], name: (l: Line) => string) => {
    const months: number[] = [];
    for (let i = k.start; i <= k.end; i += 1) months.push(i);
    const cell = (l: Line, i: number) => {
      const c = l.cells.find((x) => x.month === i);
      return c && c.n >= MIN_MEDIAN ? `${escapeHtml(kr(c.median))} <span>${c.n}</span>` : `<span>${escapeHtml(L("rentsTooFew"))}</span>`;
    };
    const body = [k.total, ...lines]
      .map((l) => `<tr><th scope="row">${l.key === null ? escapeHtml(L("rentsTotal")) : name(l)}</th>${months.map((i) => `<td class="num">${cell(l, i)}</td>`).join("")}</tr>`)
      .join("\n");
    return `<details class="months"><summary>${escapeHtml(L("rentsTable"))}</summary>
<div class="scroll"><table>
<thead><tr><th scope="col">${escapeHtml(head)}</th>${months.map((i) => `<th scope="col">${escapeHtml(whenShort(i))}</th>`).join("")}</tr></thead>
<tbody>
${body}
</tbody>
</table></div>
</details>`;
  };

  const areaName = (k: KindHistory) => (l: Line) => {
    const place = PLACES.find((p) => p.param === "neighborhood" && p.name === l.key);
    return place ? `<a href="${link(`/${k.kind.path}/${place.slug}`)}">${escapeHtml(l.key!)}</a>` : escapeHtml(l.key!);
  };
  const ownerName = (l: Line) => escapeHtml(sourceName(l.key!));

  const section = (k: KindHistory) => {
    const { total } = k;
    const aria = L("rentsAria", { label: k.label, from: long(total.first.month), to: long(total.solid.at(-1)!.month) });
    const live = `/?view=priser&form=${k.kind.form}&from=${monthDate(k.start)}`;
    const note = feedNote(k);
    return `<section class="block">
<h2 class="kind">${escapeHtml(k.label)}</h2>
<section class="panel">
<div class="price-head"><h3 class="cap">${escapeHtml(L("rentsCap", { label: k.label }))}</h3><div class="price-figure"><span class="price-avg">${escapeHtml(kr(total.pick.median))}</span><span class="price-when">${escapeHtml(whenLong(total.pick.month))}</span>${badge(moveOf(total), total.first.month, total.pick.month)}</div></div>
${total.solid.length >= 2 ? curve(total.solid, k.start, k.end, aria, lang) : ""}
<p class="hint">${escapeHtml(L("rentsCardHint", { n: nf.format(total.n), noun: k.noun, month: long(k.start) }))} <a href="${link(live)}">${escapeHtml(L("rentsCardLink"))}</a></p>
</section>
${note ? `<p class="note">${escapeHtml(note)}</p>` : ""}
${k.areas.length ? `<h3 class="eyebrow">${escapeHtml(L("rentsByArea"))}</h3>\n<div class="card"><ul class="tlist">\n${rowsOf(k, k.areas, areaName(k))}\n</ul>\n${table(k, L("rentsArea"), k.areas, areaName(k))}</div>` : ""}
<h3 class="eyebrow">${escapeHtml(L("rentsByOwner"))}</h3>
<div class="card"><ul class="tlist">
${rowsOf(k, k.sources, ownerName)}
</ul>
${table(k, L("rentsOwner"), k.sources, ownerName)}</div>
${k.thin.length ? `<p class="hint">${escapeHtml(L("rentsThin", { noun: k.noun, names: k.thin.join(", ") }))}</p>` : ""}
</section>`;
  };

  const figures = [
    rooms ? html("rentsNowRoom", { kr: `<a href="${link("/vaerelser")}">${escapeHtml(kr(rooms.median))}</a>` }) : "",
    flats ? html("rentsNowFlat", { kr: `<a href="${link("/lejligheder")}">${escapeHtml(kr(flats.median))}</a>` }) : "",
  ].filter(Boolean);

  const main = `<div class="intro">
<h1>${escapeHtml(title)}</h1>
<p class="lead">${escapeHtml(kinds.length ? L("rentsLead", { month: since }) : L("rentsLeadEmpty"))} ${escapeHtml(L("rentsUpdated", { date }))}</p>
<p class="hint">${html("rentsExplain", { link: `<a href="${link("/?view=priser")}">${escapeHtml(L("siteNavPrices"))}</a>` })}</p>
${figures.length ? `<p class="now">${html("rentsNow", { label: `<b>${escapeHtml(L("rentsNowLabel"))}</b>`, days: String(FRESH_DAYS), figures: figures.join(escapeHtml(L("rentsAnd"))) })}</p>` : ""}
</div>
${kinds.map(section).join("\n")}
<section class="block">
<h2 class="eyebrow">${escapeHtml(L("rentsFaq"))}</h2>
<dl class="card faq">
${faq.map(({ q, a }) => `<dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("\n")}
</dl>
</section>
<a class="cta" href="${link("/")}">${escapeHtml(L("seoOpenAll"))} →</a>`;
  return sitePage({ title, description, path: RENTS_PATH, search, lang, noindex: false, ld, main });
}

/**
 * /huslejer's document: the site's own chrome rather than the landings' bare
 * one, because it is the crawlable twin of Prisudvikling and should read as a
 * page of boligher. Header, card and figure CSS are copied from grupper.html and
 * index.html — the same page-local trade-off those pages make (CLAUDE.md,
 * "The header is copied into all SEVEN pages"). No script but the beacon: the
 * burger is a popover, which opens without one.
 */
function sitePage(p: { title: string; description: string; path: string; search: string; lang: Lang; noindex: boolean; ld: unknown; main: string }): string {
  const L = (key: Parameters<typeof t>[1]) => escapeHtml(t(p.lang, key));
  const to = (href: string) => escapeHtml(withLang(href, p.lang));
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
  .burger:hover { color: var(--ink); }${LANG_SWITCH_CSS}
  .site-header .lang { order: 1; }
  @media (max-width: 860px) {
    .burger { display: inline-flex; }
    .site-header .lang { order: 0; margin-left: auto; }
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
  .now { margin: 0; font-size: 13px; line-height: 1.5; color: var(--muted); font-variant-numeric: tabular-nums; }
  .now b { color: var(--ink); font-weight: 600; }
  /* A boligtype is the page's unit, so its name is a sheet title rather than a caption. */
  .kind { margin: 8px 0 0; font-size: var(--fs-sheet); line-height: 1.35; font-weight: 600; }
  .card { border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); overflow: hidden; }
  /* What a month is made of, said where it moves the curve. --warn-bg: a
     statement about the data, never a control (tokens.css). */
  .note { margin: 0; padding: 10px 12px; border-radius: var(--radius-sm); background: var(--warn-bg); color: var(--ink); font-size: 13px; line-height: 1.5; }
  .cta { font-weight: 600; }

  /* The price view's card, from index.html. */
  :root { --series-avg: #0f6d45; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --series-avg: #43a072; } }
  :root[data-theme="dark"] { --series-avg: #43a072; }
  .panel { display: flex; flex-direction: column; gap: 18px; padding: 20px 20px 22px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); box-shadow: var(--shadow); }
  .panel .cap { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
  .price-head { display: flex; flex-direction: column; gap: 8px 12px; }
  .price-figure { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; }
  .price-avg { font-size: 30px; font-weight: 600; letter-spacing: -0.02em; color: var(--ink); font-variant-numeric: tabular-nums; }
  .price-when { font-size: 13px; color: var(--muted); }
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

  /* An område or udlejer per row, grupper.html's list: the whole row a 58px
     band, name over its basis, then the shape, the figure and its move. */
  .tlist { margin: 0; padding: 0; list-style: none; }
  .trow {
    display: grid; grid-template-columns: minmax(0, 1fr) 96px 104px 72px; align-items: center; gap: 4px 14px;
    min-height: 58px; padding: 8px 14px; border-top: 1px solid var(--line);
  }
  .tlist li:first-child { border-top: 0; }
  .tname { display: flex; flex-direction: column; min-width: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
  .tname a { color: inherit; text-decoration: none; }
  @media (hover: hover) { .tname a:hover { color: var(--accent); } }
  .tname small, .tfig small, .tchg small { font-size: 12px; line-height: 1.4; font-weight: 400; color: var(--faint); font-variant-numeric: tabular-nums; }
  .tfig { display: flex; flex-direction: column; align-items: flex-end; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .tchg { display: flex; flex-direction: column; align-items: flex-end; font-size: 13px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .tchg.up { color: var(--warn); }
  .spark { display: block; width: 96px; height: 28px; overflow: visible; }
  .spark .line { fill: none; stroke: var(--series-avg); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
  .spark .dot { fill: none; stroke: var(--series-avg); stroke-width: 5; stroke-linecap: round; }
  /* A phone: name and figure on the first line, the shape and the move under them. */
  @media (max-width: 520px) {
    .trow { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "name fig" "spark chg"; }
    .tname { grid-area: name; }
    .tfig { grid-area: fig; }
    .spark { grid-area: spark; width: 100%; max-width: 160px; }
    .tchg { grid-area: chg; }
  }

  /* The month table behind each list: a disclosure in the card's foot, like
     grupper.html's "Vis flere" row, and scrolled sideways inside the card with
     the row names held still, because a year of months is wider than a phone. */
  .months { border-top: 1px solid var(--line); }
  .months summary { padding: 14px; color: var(--accent); font-size: 13px; font-weight: 600; cursor: pointer; }
  @media (hover: hover) { .months summary:hover { background: var(--accent-soft); } }
  .scroll { overflow-x: auto; border-top: 1px solid var(--line); }
  table { border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 8px 12px; border-top: 1px solid var(--line); vertical-align: top; font-size: 13px; font-weight: 400; white-space: nowrap; }
  thead th { border-top: 0; font-weight: 600; color: var(--muted); }
  tbody th { font-weight: 600; }
  th[scope="row"], thead th:first-child { position: sticky; left: 0; background: var(--panel); }
  td span { color: var(--faint); font-size: 12px; }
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
  <a class="brand wordmark" href="${to("/")}">
    <svg class="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
      <path d="M16 3.5 4.5 12.4v14.3a1.8 1.8 0 0 0 1.8 1.8h19.4a1.8 1.8 0 0 0 1.8-1.8V12.4Z"
            stroke="var(--accent)" stroke-width="2.3" stroke-linejoin="round"/>
      <circle cx="16" cy="17.6" r="3.2" fill="var(--accent)"/>
    </svg><span class="wm-text"><i>bo</i>lig<i>her</i></span>
  </a>
  <p class="tagline">${L("siteTagline")}</p>
  ${langSwitch(p.path, p.search, p.lang)}
  <button type="button" class="burger" popovertarget="userNav" aria-controls="userNav" aria-label="Menu">☰</button>
  <nav class="user-nav" id="userNav" popover aria-label="Menu">
    <a href="${to("/")}">${L("siteNavListings")}</a>
    <a href="${to("/?view=priser")}">${L("siteNavPrices")}</a>
    <span class="nav-sep" aria-hidden="true"></span>
    <a href="/opret">${L("siteNavCreate")}</a>
    <a href="/beskeder">${L("siteNavMessages")}</a>
    <a href="/konto">${L("siteNavAccount")}</a>
  </nav>
</header>
<main id="main" tabindex="-1">
${p.main}
</main>
<footer class="site-foot">
  <p>${L("siteFootNote")} <a href="/grupper">${L("siteFootGroups")}</a>.</p>
  <p>${L("siteFootBrowse")} <a href="${to("/lejemaal")}">${L("siteFootAll")}</a> · <a href="${to("/vaerelser")}">${L("siteFootRooms")}</a> · <a href="${to("/lejligheder")}">${L("siteFootFlats")}</a></p>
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
  // The pages with an English twin are listed in both languages, each entry
  // naming the pair — the hreflang the pages carry, in the form Google reads
  // from a sitemap. & is the one character in these URLs XML needs escaped.
  const pairs = ["/", RENTS_PATH, ...allLandings().map(landingPath).filter((p) => indexable(counts, p))];
  const alternates = (p: string) =>
    (["da", "en", "x-default"] as const)
      .map((h) => `<xhtml:link rel="alternate" hreflang="${h}" href="${PUBLIC_ORIGIN}${withLang(p, h === "en" ? "en" : "da")}"/>`)
      .join("");
  const entry = (loc: string, extra = "") => `  <url><loc>${PUBLIC_ORIGIN}${loc}</loc>${extra}</url>`;
  const urls = [
    ...pairs.flatMap((p) => [entry(p, alternates(p)), entry(withLang(p, "en"), alternates(p))]),
    entry("/grupper"),
  ].join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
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
    `Siden er på dansk og engelsk. Hver side herunder findes på engelsk med ?lang=en efter adressen, fx ${PUBLIC_ORIGIN}${RENTS_PATH}?lang=en og ${PUBLIC_ORIGIN}/vaerelser?lang=en. Priser er månedlig husleje i danske kroner.`,
    "",
    "## Boligtyper",
    "",
    ...kinds,
    "",
    ...(places.length ? ["## Områder", "", ...places, ""] : []),
    "## Huslejer",
    "",
    `- [Huslejer i København og omegn](${PUBLIC_ORIGIN}${RENTS_PATH}): medianhusleje måned for måned for værelser og lejligheder, i alt, efter område og efter udlejer, over hele arkivet`,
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
    .replace('<link rel="canonical" href="https://boligher.dk/">', `<link rel="canonical" href="${PUBLIC_ORIGIN}/?lang=en">`)
    // The footer's links to the landings and /huslejer, so a crawler on the
    // English front page walks on to the English pages.
    .replace(/<a href="([^"?]+)" data-lang-href/g, '<a href="$1?lang=en" data-lang-href');
}
