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
import type { MedianRow, priceSeries } from "./query";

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
 * The DA/EN switch on the landings: plain links between the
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
 * stylesheet and its JSON-LD. Shared by every landing so they cannot drift
 * apart on the canonical, the og tags or the token version.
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
 * Below this many priced listings a cell gets no median and reads "for få". A
 * median of three rents is one listing's price with company; five is still
 * small, so every figure carries its count for the reader to weigh.
 */
export const MIN_MEDIAN = 5;

/**
 * The price view's archive: rentMedians()' cells, and today as the database
 * counts it, so the current month can be named as unfinished.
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
// The price view's own formats: its numbers and months follow the reader's
// language ("11.187 kr." / "11,187 kr."), where the landings keep Danish figures.
const locale = (lang: Lang) => (lang === "en" ? "en-GB" : "da-DK");
const monthShort = (date: string, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { month: "short", year: "numeric", timeZone: "UTC" }).format(asDay(date));
const monthLong = (date: string, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { month: "long", year: "numeric", timeZone: "UTC" }).format(asDay(date));
const dayMonth = (date: string, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { day: "numeric", month: "long", timeZone: "UTC" }).format(asDay(date));
// The price view's pctSigned: "+7,7 %", "-3,8 %" — and "-3.8%" in English.
const pctSigned = (value: number, lang: Lang) =>
  new Intl.NumberFormat(locale(lang), { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" }).format(value);

interface Cell {
  month: number;
  median: number;
  n: number;
}

/** One row of the archive: a total, an område or a source, over the type's months. */
interface Line {
  key: string | null;
  /** Every month it has rows in, thin ones included, oldest first. */
  cells: Cell[];
  /** The months with MIN_MEDIAN or more — the only ones that get a figure. */
  solid: Cell[];
  /** The figure a row leads with: the last FULL month with one, else the newest. */
  pick: Cell;
  /** The first month with a figure. */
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
    .map((row) => ({ month: monthIndex(row.month), median: row.median, n: row.n }))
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
 * long before boligher read the groups, and a table opening on a one-listing
 * month a year back is a row about nothing), and every område and source with
 * at least one month that says something.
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
        .map((row) => ({ month: monthIndex(row.month), median: row.median, n: row.n }))
        .sort((a, b) => a.month - b.month),
    })).filter((x) => x.cells.length),
  };
}

// The price view's "rise" glyph (svgIcon("rise") in index.html); the fall is the
// same arrow turned by CSS.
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

/** Prisudvikling's address, and the one its English twin adds ?lang=en to. */
export const PRICES_PATH = "/?view=priser";

/** What /api/prices answers; the default view's is what pricesPage() writes in. */
export type PriceSeries = Awaited<ReturnType<typeof priceSeries>>;

/** One `find` in the shell, replaced; a marker gone from index.html is a test failure, not a 500. */
const swap = (html: string, find: string | RegExp, put: string) => html.replace(find, () => put);

/**
 * /?view=priser as a crawler can read it: the front page's own shell, with
 * the price view's head, its card filled in with the default view's figure,
 * and the archive under the chart — the median per month for rooms and flats
 * over everything boligher has read, by område and by udlejer, with the FAQ
 * answers written out under it.
 *
 * The card is the markup priceHead() builds in index.html, with the same
 * words (seo.test.ts holds the two dictionaries together) and the period bar
 * already standing where renderChart() moves it, so the script's first draw
 * replaces it with the same thing plus the curve. It is written only for the
 * default view — `series` null otherwise — because a figure for filters the
 * server did not apply is a figure for the wrong question. The archive sits
 * beside #chartBox, which renderChart() never touches, and covers the whole
 * archive whatever the filters say, which its lede states.
 */
export function pricesPage(shell: string, lang: Lang, series: PriceSeries | null, history: RentHistory): string {
  const nf = new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 0 });
  const kr = (n: number) => `${nf.format(n)} ${t(lang, "unitKr")}`;
  const L = (key: Parameters<typeof t>[1], vars?: Record<string, string | number>) => t(lang, key, vars);
  const current = monthIndex(history.today);
  const long = (i: number) => monthLong(monthDate(i), lang);
  const short = (i: number) => monthShort(monthDate(i), lang);
  // The month a figure is from, said with the figure: the current one is not over yet.
  const whenLong = (i: number) => (i === current ? L("rentsUntil", { month: long(i), day: dayMonth(history.today, lang) }) : long(i));
  const whenShort = (i: number) => (i === current ? L("rentsSoFar", { month: short(i) }) : short(i));
  const moved = (move: number) => L(move > 0 ? "rentsMore" : "rentsLess", { pct: pctSigned(move, lang).replace(/^[-+]/, "") });
  const url = `${PUBLIC_ORIGIN}${withLang(PRICES_PATH, lang)}`;

  const kinds = [
    kindHistory(history, KINDS[1]!, L("rentsRoomsNoun"), L("rentsRooms")),
    kindHistory(history, KINDS[2]!, L("rentsFlatsNoun"), L("rentsFlats")),
  ].filter((k): k is KindHistory => k !== null);
  const one = (k: KindHistory) => L(k.kind.form === "vaerelse" ? "rentsRoomOne" : "rentsFlatOne");
  const start = kinds.length ? Math.min(...kinds.map((k) => k.start)) : current;
  const end = kinds.length ? Math.max(...kinds.map((k) => k.end)) : current;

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

  // --- the answers, out of the same numbers the page shows -----------------
  const faq: Array<{ q: string; a: string }> = [];
  if (series?.period.median != null) {
    faq.push({
      q: L("rentsQNow"),
      a: L("pricesANow", { days: FRESH_DAYS, kr: kr(series.period.median), n: nf.format(series.period.n) }),
    });
  }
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
  // Rise and fall per område between months of MIN_MOVE: a median of five that
  // moves 60 % is one room, and this is the sentence an answer engine will quote.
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
      L("rentsSay", { area: l.key!, a: kr(a.median), from: short(a.month), b: kr(b.median), to: short(b.month), pct: pctSigned(move, lang) });
    const up = moving[0]!;
    const down = moving.at(-1)!;
    const bits = [up.move > 0 ? L("rentsRose", { say: say(up) }) : "", down.move < 0 ? L("rentsFell", { say: say(down) }) : ""].filter(Boolean);
    return bits.length ? [L("rentsAAreas", { noun: k.noun, bits: bits.join(L("rentsAnd")) })] : [];
  });
  if (extremes.length) faq.push({ q: L("rentsQAreas"), a: `${extremes.join(" ")} ${L("rentsAAreasTail", { n: MIN_MOVE })}` });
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
  faq.push({ q: L("rentsQSource"), a: L("rentsASource", { feeds: SOURCES.filter((s) => s !== "facebook" && s !== "manual").map(sourceName).join(", ") }) });

  const description = [
    series?.period.median != null ? L("pricesDescNow", { days: FRESH_DAYS, kr: kr(series.period.median) }) : "",
    L("pricesDescHistory"),
  ]
    .filter(Boolean)
    .join(" ");
  const title = L("pricesTitle");
  const ld = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    name: title,
    description,
    url,
    inLanguage: lang,
    isPartOf: { "@id": `${PUBLIC_ORIGIN}/#website` },
    mainEntity: faq.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };

  // --- the archive section -------------------------------------------------
  const months: number[] = [];
  for (let i = start; i <= end; i += 1) months.push(i);
  const figureCell = (c: Cell | undefined) =>
    c && c.n >= MIN_MEDIAN
      ? `<td class="num">${escapeHtml(kr(c.median))} <span class="subcell">${nf.format(c.n)}</span></td>`
      : `<td class="num dim">${escapeHtml(L("rentsTooFew"))}</td>`;
  const monthRows = months
    .map((i) => `<tr><th scope="row">${escapeHtml(whenShort(i))}</th>${kinds.map((k) => figureCell(k.total.cells.find((c) => c.month === i))).join("")}</tr>`)
    .join("\n");
  const breakdown = (k: KindHistory, title: string, head: string, lines: Line[], name: (l: Line) => string) => {
    const own: number[] = months.filter((i) => i >= k.start);
    const rows = [k.total, ...lines]
      .map((l) => {
        const step = steadyMove(l, current);
        return `<tr><th scope="row">${l.key === null ? escapeHtml(L("rentsTotal")) : name(l)}</th><td class="num">${step ? escapeHtml(pctSigned(step.move, lang)) : ""}</td>${own.map((i) => figureCell(l.cells.find((c) => c.month === i))).join("")}</tr>`;
      })
      .join("\n");
    return `<details class="astable"><summary>${escapeHtml(title)}</summary>
<div class="tablewrap"><table>
<thead><tr><th scope="col">${escapeHtml(head)}</th><th scope="col" class="num">${escapeHtml(L("historyChange"))}</th>${own.map((i) => `<th scope="col" class="num">${escapeHtml(whenShort(i))}</th>`).join("")}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
</details>`;
  };
  const areaName = (l: Line) => escapeHtml(l.key!);
  const ownerName = (l: Line) => escapeHtml(sourceName(l.key!));
  const notes = kinds.map(feedNote).filter((n): n is string => n !== null);
  const thin = kinds.filter((k) => k.thin.length).map((k) => L("rentsThin", { noun: k.noun, names: k.thin.join(", ") }));
  const section = kinds.length
    ? `<section class="panel history" id="medianHistory" lang="${lang}" aria-labelledby="historyHead">
<div class="price-head"><h2 id="historyHead">${escapeHtml(L("historyHead"))}</h2></div>
<p class="history-lede">${escapeHtml(L("historyLede", { month: long(start), min: MIN_MEDIAN, move: MIN_MOVE }))}</p>
<div class="tablewrap"><table>
<thead><tr><th scope="col">${escapeHtml(L("historyMonth"))}</th>${kinds.map((k) => `<th scope="col" class="num">${escapeHtml(k.label)}</th>`).join("")}</tr></thead>
<tbody>
${monthRows}
</tbody>
</table></div>
${notes.map((n) => `<p class="hint">${escapeHtml(n)}</p>`).join("\n")}
${kinds.map((k) => breakdown(k, L("historyByArea", { label: k.label }), L("rentsArea"), k.areas, areaName)).join("\n")}
<p class="hint"><a href="${escapeHtml(withLang("/lejekort", lang))}">${escapeHtml(L("historyMapLink"))}</a></p>
${kinds.map((k) => breakdown(k, L("historyByOwner", { label: k.label }), L("rentsOwner"), k.sources, ownerName)).join("\n")}
${thin.map((n) => `<p class="hint">${escapeHtml(n)}</p>`).join("\n")}
<dl class="history-faq">
${faq.map(({ q, a }) => `<dt>${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("\n")}
</dl>
</section>`
    : "";

  // --- the card the script draws first, for the default view only ---------
  let html = shell;
  const presetsAt = html.indexOf('<div class="picks" id="pricePresets"');
  const boxTag = '<div class="chart-box" id="chartBox"></div>';
  const boxAt = html.indexOf(boxTag);
  let card = "";
  if (series?.period.median != null && series.points.length >= 2 && presetsAt >= 0 && boxAt > presetsAt) {
    const presets = html
      .slice(presetsAt, boxAt)
      .trimEnd()
      .replace('data-days="7" data-t="period7d" aria-pressed="false"', 'data-days="7" data-t="period7d" aria-pressed="true" class="on"');
    html = html.slice(0, presetsAt) + html.slice(boxAt);
    // priceHead(): the payload's first and last bucket, over the period's days.
    const first = series.points[0]!;
    const last = series.points.at(-1)!;
    const days = Math.round((Date.parse(series.to) - Date.parse(series.from)) / 86_400_000) + 1;
    const move = first.median && last.median !== first.median ? (last.median - first.median) / first.median : null;
    const badge =
      move === null
        ? ""
        : `<span class="price-change ${move > 0 ? "up" : "down"}">${RISE}<span>${escapeHtml(L("priceChangeOver", { pct: pctSigned(move, lang), n: nf.format(days) }))}</span></span>`;
    // The plot's height before the curve is drawn into it: renderChart() makes
    // it 45 % of the width within 220–340px, so nothing under it moves.
    card = `<section class="panel"><div class="price-head"><h2>${escapeHtml(L("priceChartHead"))}</h2><div class="seg" role="group" aria-label="${escapeHtml(L("priceModeAria"))}"><button type="button" class="on" aria-pressed="true">${escapeHtml(L("priceModeTrend"))}</button><button type="button" aria-pressed="false">${escapeHtml(L("priceModeDist"))}</button></div><div class="price-figure"><span class="price-avg">${escapeHtml(kr(series.period.median))}</span>${badge}</div></div><div class="chart-plot" style="aspect-ratio: 20 / 9; min-height: 220px; max-height: 340px"></div>${presets}</section>`;
  }
  html = swap(html, boxTag, `<div class="chart-box" id="chartBox">${card}</div>\n      ${section}`);

  // --- the head ------------------------------------------------------------
  const alt = (path: string) => escapeHtml(`${PUBLIC_ORIGIN}${path}`);
  html = swap(html, '<html lang="da">', `<html lang="${lang}">`);
  html = swap(html, /<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`);
  html = swap(html, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeHtml(description)}">`);
  html = swap(html, /<meta property="og:locale" content="[^"]*">/, `<meta property="og:locale" content="${lang === "en" ? "en_GB" : "da_DK"}">`);
  html = swap(html, /<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${escapeHtml(url)}">`);
  html = swap(html, /<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${escapeHtml(title)}">`);
  html = swap(html, /<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${escapeHtml(description)}">`);
  html = swap(
    html,
    /<link rel="canonical" href="[^"]*">\n<link rel="alternate" hreflang="da" href="[^"]*">\n<link rel="alternate" hreflang="en" href="[^"]*">\n<link rel="alternate" hreflang="x-default" href="[^"]*">/,
    [
      `<link rel="canonical" href="${escapeHtml(url)}">`,
      `<link rel="alternate" hreflang="da" href="${alt(PRICES_PATH)}">`,
      `<link rel="alternate" hreflang="en" href="${alt(withLang(PRICES_PATH, "en"))}">`,
      `<link rel="alternate" hreflang="x-default" href="${alt(PRICES_PATH)}">`,
      `<script type="application/ld+json">${JSON.stringify(ld).replaceAll("</", "<\\/")}</script>`,
    ].join("\n"),
  );
  // Before the first paint, so the chart stands where the script would put it
  // and nothing jumps when it takes over; setView(true) finds the class set.
  html = swap(html, "<body>", '<body class="view-priser">');
  return lang === "en" ? englishLinks(html) : html;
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
  // from a sitemap. & is the one character in these URLs XML needs escaped,
  // and Prisudvikling's English URL carries one.
  const pairs = ["/", PRICES_PATH, ...allLandings().map(landingPath).filter((p) => indexable(counts, p))];
  const at = (path: string) => escapeHtml(`${PUBLIC_ORIGIN}${path}`);
  const alternates = (p: string) =>
    (["da", "en", "x-default"] as const)
      .map((h) => `<xhtml:link rel="alternate" hreflang="${h}" href="${at(withLang(p, h === "en" ? "en" : "da"))}"/>`)
      .join("");
  const entry = (loc: string, extra = "") => `  <url><loc>${at(loc)}</loc>${extra}</url>`;
  const urls = [
    ...pairs.flatMap((p) => [entry(p, alternates(p)), entry(withLang(p, "en"), alternates(p))]),
    entry("/grupper"),
    entry("/lejekort"),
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
    `Siden er på dansk og engelsk. Hver side herunder findes på engelsk med ?lang=en efter adressen, fx ${PUBLIC_ORIGIN}${withLang(PRICES_PATH, "en")} og ${PUBLIC_ORIGIN}/vaerelser?lang=en. Priser er månedlig husleje i danske kroner.`,
    "",
    "## Boligtyper",
    "",
    ...kinds,
    "",
    ...(places.length ? ["## Områder", "", ...places, ""] : []),
    "## Huslejer",
    "",
    `- [Prisudvikling](${PUBLIC_ORIGIN}${PRICES_PATH}): medianhuslejen over de sidste ${FRESH_DAYS} dage og som graf over en valgt periode, med filtrene fra forsiden, og under den medianhuslejen måned for måned for værelser og lejligheder, i alt, efter område og efter udlejer, over hele arkivet`,
    "",
    "## Søgning",
    "",
    `- [Lejekort](${PUBLIC_ORIGIN}/lejekort): median husleje pr. m² pr. kvartal på et kort over Københavns bydele og kvarterer og Frederiksberg, for værelser, lejligheder og huse; tallene som JSON på ${PUBLIC_ORIGIN}/api/lejekort`,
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
export function frontPage(html: string, lang: Lang, list: FrontList | null = null): string {
  if (list?.listings.length) html = withList(html, lang, list);
  if (lang === "da") return html;
  return html
    .replace('<html lang="da">', '<html lang="en">')
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(t("en", "frontTitle"))}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeHtml(t("en", "frontDescription"))}">`)
    .replace('<link rel="canonical" href="https://boligher.dk/">', `<link rel="canonical" href="${PUBLIC_ORIGIN}/?lang=en">`)
    .replace(/[^]*/, englishLinks);
}

/** The default view's first page, as /api/listings answers the script's first request. */
export interface FrontList {
  listings: Array<Record<string, unknown>>;
  matchCount: number | null;
}

/**
 * The default view's first page written into the list, so a crawler that
 * runs no script reads listings and not "indlæser…". Each card is card() in
 * index.html in the same classes and at the same height, minus what a card
 * may only show once the script runs: no photo (the empty thumb holds its
 * box, the way the skeleton's does), no post text, no name and no contact —
 * only the title, the rent, the size, the område and the link. The script
 * keeps these cards until its own answer replaces them with the same ones,
 * and starts from skeletons instead when it is showing another view or the
 * other language (data-lang). data-count is the count the script puts back
 * over its own placeholder.
 */
function withList(html: string, lang: Lang, list: FrontList): string {
  const nf = new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 0 });
  const cards = list.listings.map((listing) => {
    const derived = obj(listing.derived);
    // rentLine()'s and the card's size rule, as facts() spells them.
    const rent = num(derived.rent_all_in_dkk) ?? num(obj(listing.rent).dkk);
    const sqm = listing.record_type === "room_offer" ? num(listing.room_sqm) : (num(listing.room_sqm) ?? num(listing.home_sqm));
    // derived.title is the model's headline, which card() prints first; the
    // script's fallbacks after it read the post text, which this must not.
    const title = str(derived.title) ?? t(lang, "digestFallbackTitle");
    const href = withLang(`/opslag/${encodeURIComponent(String(listing.id))}`, lang);
    return `<article class="card"><div class="thumb"></div><div class="card-body">` +
      `<h2 class="card-title"><a href="${escapeHtml(href)}">${escapeHtml(title)}</a></h2>` +
      `<div class="figures"><p class="rent${rent === null ? " unknown" : ""}">${escapeHtml(rent === null ? t(lang, "frontNoPrice") : `${nf.format(rent)} ${t(lang, "unitKr")}`)}</p>` +
      (sqm === null ? "" : `<p class="sqm">${nf.format(sqm)} ${escapeHtml(t(lang, "unitSqm"))}</p>`) +
      `</div><div class="timing"><span class="where">${escapeHtml(str(listing.neighborhood) ?? t(lang, "frontAreaUnknown"))}</span></div></div></article>`;
  });
  const count = list.matchCount ?? list.listings.length;
  const summary = t(lang, "frontSummaryMatch", {
    count: t(lang, count === 1 ? "frontListingOne" : "frontListingMany", { n: nf.format(count) }),
  });
  return html
    .replace(/(<p class="summary" id="summary" aria-live="polite">)[^<]*/, (_, open: string) => `${open}${escapeHtml(summary)}`)
    .replace('<div class="cards" id="cards" tabindex="-1"></div>', () =>
      `<div class="cards" id="cards" tabindex="-1" data-lang="${lang}" data-count="${count}">\n${cards.join("\n")}\n</div>`);
}

/**
 * The footer's links to the landings and the price view, in English: a crawler
 * on an English page walks on to the English pages. paintChrome() in
 * index.html does the same for a switch without reload.
 */
function englishLinks(html: string): string {
  return html.replace(/<a href="([^"]+)" data-lang-href/g, (_, href: string) =>
    `<a href="${escapeHtml(withLang(href.replaceAll("&amp;", "&"), "en"))}" data-lang-href`);
}
