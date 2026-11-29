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
  // "</" inside a script element ends it whatever the type; a title cannot be
  // allowed to close the block it is data in.
  const ld = JSON.stringify(jsonLd).replaceAll("</", "<\\/");

  return `<!doctype html>
<html lang="da">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(head)} · boligher</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${url}">${n < MIN_INDEXED ? '\n<meta name="robots" content="noindex, follow">' : ""}
<meta property="og:type" content="website">
<meta property="og:site_name" content="boligher">
<meta property="og:locale" content="da_DK">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${escapeHtml(head)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${PUBLIC_ORIGIN}/og.png?v=2">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/logo.svg?v=hus2" type="image/svg+xml">
<link rel="stylesheet" href="/tokens.css?v=${TOKENS_VERSION}">
<script type="application/ld+json">${ld}</script>
<style>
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
<h1>${escapeHtml(head)}</h1>
<p>${escapeHtml(lede)}</p>
${n ? `<ul class="rows">\n${rows}\n</ul>` : ""}
${n > shown.length ? `<p>${escapeHtml(t("da", "seoMore", { n: n - shown.length }))}</p>` : ""}
<a class="cta" href="${escapeHtml(listUrl)}">${escapeHtml(t("da", "seoOpenAll"))} →</a>
${kindLinks ? `<h2>${escapeHtml(t("da", "seoOtherKinds"))}</h2>\n<ul class="links">\n${kindLinks}\n</ul>` : ""}
${placeLinks ? `<h2>${escapeHtml(t("da", "seoPlaces"))}</h2>\n<ul class="links">\n${placeLinks}\n</ul>` : ""}
</main>
<script type="module" src="/lukning.js?v=l1"></script>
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
  const paths = ["/", "/?lang=en", "/grupper", ...allLandings().map(landingPath).filter((p) => indexable(counts, p))];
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
