import { expect, test } from "bun:test";
import { t } from "../i18n";
import type { MedianRow } from "./query";
import {
  belongs,
  frontPage,
  KINDS,
  landingCounts,
  landingHtml,
  landingPath,
  landingQuery,
  llmsTxt,
  MIN_INDEXED,
  MIN_MEDIAN,
  parseLanding,
  PLACES,
  type RentHistory,
  pricesPage,
  type PriceSeries,
  robotsTxt,
  sitemapXml,
  slugify,
  TOKENS_VERSION,
} from "./seo";

const room = {
  id: "101",
  record_type: "room_offer",
  neighborhood: "Nørrebro",
  room_sqm: 14,
  home_sqm: 90,
  author: "Jens Hansen",
  contact_phone: "+45 12 34 56 78",
  contact_email: "jens@example.com",
  excerpt: "Ring til Jens på 12345678",
  derived: { title: "Værelse i Nørrebro", rent_all_in_dkk: 5800, dwelling: "kollektiv" },
};
const flat = {
  id: "202",
  record_type: "home_offer",
  neighborhood: "Valby",
  home_sqm: 62,
  derived: { title: "Lejlighed i Valby", rent_all_in_dkk: 11000, dwelling: "lejlighed" },
};
const house = {
  id: "303",
  record_type: "home_offer",
  neighborhood: "Gentofte",
  derived: { title: "Hus i Gentofte", dwelling: "hus" },
};

test("slugs are ASCII and spell the Danish letters out", () => {
  expect(slugify("Nørrebro")).toBe("noerrebro");
  expect(slugify("Bispebjerg / Nordvest")).toBe("bispebjerg-nordvest");
  expect(slugify("Ørestad")).toBe("oerestad");
  expect(slugify("København")).toBe("koebenhavn");
  expect(new Set(PLACES.map((p) => p.slug)).size).toBe(PLACES.length);
});

test("a path resolves to its landing, and an unknown place to nothing", () => {
  expect(landingPath(parseLanding("/vaerelser/noerrebro")!)).toBe("/vaerelser/noerrebro");
  expect(parseLanding("/lejemaal")?.place).toBeNull();
  expect(parseLanding("/lejemaal/koebenhavn")?.place?.param).toBe("kommune");
  expect(parseLanding("/vaerelser/atlantis")).toBeNull();
  expect(parseLanding("/opslag/101")).toBeNull();
});

test("the button lands on the front page's own filter", () => {
  expect(landingQuery(parseLanding("/vaerelser/noerrebro")!)).toBe("form=vaerelse&neighborhood=N%C3%B8rrebro");
  expect(landingQuery(parseLanding("/lejemaal/koebenhavn")!)).toBe("kommune=K%C3%B8benhavn");
  expect(landingQuery(parseLanding("/lejemaal")!)).toBe("");
});

test("belongs() reads form and place the way listingWhere does", () => {
  const rooms = parseLanding("/vaerelser")!;
  const flats = parseLanding("/lejligheder")!;
  expect(belongs(rooms, room)).toBe(true);
  expect(belongs(rooms, flat)).toBe(false);
  expect(belongs(flats, flat)).toBe(true);
  // A house is a whole home but not a lejlighed.
  expect(belongs(flats, house)).toBe(false);
  expect(belongs(parseLanding("/lejemaal/koebenhavn")!, room)).toBe(true);
  expect(belongs(parseLanding("/lejemaal/koebenhavn")!, house)).toBe(false);
});

test("a landing page names no person and prints no contact detail", () => {
  const l = parseLanding("/vaerelser/noerrebro")!;
  const html = landingHtml(l, [room], landingCounts([room, flat]));
  expect(html).toContain("<h1>Værelser til leje i Nørrebro</h1>");
  expect(html).toContain('href="/opslag/101"');
  expect(html).toContain("5.800 kr. · 14 kvm · Nørrebro");
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/vaerelser/noerrebro">');
  for (const leak of ["Jens", "12 34 56 78", "12345678", "jens@example.com"]) expect(html).not.toContain(leak);
});

test("a title cannot close its JSON-LD block", () => {
  const hostile = { ...room, derived: { ...room.derived, title: "</script><script>alert(1)</script>" } };
  const html = landingHtml(parseLanding("/vaerelser")!, [hostile], new Map());
  expect(html).not.toContain("</script><script>alert(1)");
});

const copies = (listing: Record<string, unknown>, n: number) =>
  Array.from({ length: n }, (_, i) => ({ ...listing, id: `${listing.id}-${i}` }));

test("only landings with MIN_INDEXED listings are indexed, and the sitemap never lists an opslag", () => {
  // Three rooms on Nørrebro, one flat in Valby.
  const listings = [...copies(room, MIN_INDEXED), flat];
  const counts = landingCounts(listings);
  const xml = sitemapXml(counts);
  expect(xml).toContain("<loc>https://boligher.dk/vaerelser/noerrebro</loc>");
  expect(xml).toContain("<loc>https://boligher.dk/?lang=en</loc>");
  expect(xml).not.toContain("/lejligheder/valby<");
  expect(xml).not.toContain("/opslag/");

  const thin = landingHtml(parseLanding("/lejligheder/valby")!, [flat], counts);
  expect(thin).toContain('<meta name="robots" content="noindex, follow">');
  const full = landingHtml(parseLanding("/vaerelser/noerrebro")!, copies(room, MIN_INDEXED), counts);
  expect(full).not.toContain('name="robots"');

  // A thin landing is still linked: noindex, follow means it is crawled and passes on.
  const all = landingHtml(parseLanding("/lejemaal")!, listings, counts);
  expect(all).toContain('href="/lejemaal/valby"');
  expect(all).not.toContain('href="/lejemaal/gentofte"');
});

test("robots keeps the listing pages crawlable so their noindex can be read", () => {
  const robots = robotsTxt();
  expect(robots).not.toMatch(/^Disallow: \/opslag\/?$/m);
  expect(robots).toContain("Disallow: /konto");
  expect(robots).toContain("Sitemap: https://boligher.dk/sitemap.xml");
});

test("llms.txt names the landings with listings", () => {
  const text = llmsTxt(landingCounts([...copies(room, MIN_INDEXED), flat]));
  expect(text.startsWith("# boligher\n")).toBe(true);
  expect(text).toContain(`(https://boligher.dk/lejemaal/noerrebro): ${MIN_INDEXED} lejemål`);
  expect(text).not.toContain("/lejemaal/valby");
});

test("the stylesheet version matches the front page's", async () => {
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  expect(index).toContain(`/tokens.css?v=${TOKENS_VERSION}"`);
});

test("/?lang=en is an English page in the HTML itself, and / stays Danish", async () => {
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  expect(frontPage(index, "da")).toBe(index);
  const en = frontPage(index, "en");
  expect(en).toContain('<html lang="en">');
  expect(en).toContain("<title>boligher · homes to rent in Copenhagen</title>");
  expect(en).toContain('<meta name="description" content="Rental posts from the Facebook groups');
  expect(en).toContain('<link rel="canonical" href="https://boligher.dk/?lang=en">');
  // The alternates stay as they are: both versions must name the same pair.
  expect(en).toContain('<link rel="alternate" hreflang="en" href="https://boligher.dk/?lang=en">');
  expect(en).toContain('<link rel="alternate" hreflang="da" href="https://boligher.dk/">');
});

test("/ carries the default view's first page in the list, in the card's own classes", () => {
  const html = frontPage(INDEX, "da", { listings: [room, flat, house], matchCount: 530 });
  const list = html.slice(html.indexOf('<div class="cards" id="cards"'), html.indexOf("</div>\n", html.lastIndexOf("</article>")));
  expect(list).toContain('data-lang="da" data-count="530"');
  expect(list.match(/<article class="card">/g)).toHaveLength(3);
  expect(list).toContain('<h2 class="card-title"><a href="/opslag/101">Værelse i Nørrebro</a></h2>');
  // A room is its own size, never the home's 90.
  expect(list).toContain('<p class="rent">5.800 kr.</p><p class="sqm">14 kvm</p>');
  expect(list).toContain('<span class="where">Nørrebro</span>');
  expect(list).toContain('<p class="rent">11.000 kr.</p><p class="sqm">62 kvm</p>');
  expect(list).toContain('<p class="rent unknown">Ingen pris oplyst</p></div>');
  expect(html).toContain('<p class="summary" id="summary" aria-live="polite">530 lejemål fra de sidste 7 dage</p>');
  // The head is the static page's: the list changes nothing a search engine keys on.
  expect(html.slice(0, html.indexOf("</head>"))).toBe(INDEX.slice(0, INDEX.indexOf("</head>")));
});

test("the front page's list names no person and prints no contact detail or post text", () => {
  const poster = { ...room, id: "404", title: "Ring til Jens", rent: { dkk: 5000 }, images: [{ hash: "abc123" }], derived: { rent_all_in_dkk: 5000 } };
  for (const lang of ["da", "en"] as const) {
    const html = frontPage(INDEX, lang, { listings: [room, poster], matchCount: 2 });
    for (const leak of ["Jens", "12 34 56 78", "12345678", "jens@example.com", "abc123"]) expect(html).not.toContain(leak);
  }
  const html = frontPage(INDEX, "da", { listings: [poster], matchCount: 1 });
  // No model headline: the neutral fallback, never the post's own words.
  expect(html).toContain('<a href="/opslag/404">Lejemål</a>');
  expect(html).toContain("1 lejemål fra de sidste 7 dage");
});

test("/?lang=en's list is English, links the English pages and keeps the English head", () => {
  const html = frontPage(INDEX, "en", { listings: [room], matchCount: 1 });
  expect(html).toContain('data-lang="en"');
  expect(html).toContain('<a href="/opslag/101?lang=en">Værelse i Nørrebro</a>');
  expect(html).toContain('<p class="rent">5,800 kr.</p><p class="sqm">14 sqm</p>');
  expect(html).toContain(">1 listing in the last 7 days</p>");
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/?lang=en">');
  expect(html).toContain('<link rel="alternate" hreflang="da" href="https://boligher.dk/">');
});

test("an empty first page leaves the list to the script", () => {
  expect(frontPage(INDEX, "da", { listings: [], matchCount: 0 })).toBe(INDEX);
});

test("the server's copy of the list's words is the script's own, in both languages", () => {
  for (const [server, script] of [
    ["frontSummaryMatch", "summaryMatch"],
    ["frontListingOne", "listingOne"],
    ["frontListingMany", "listingMany"],
    ["frontNoPrice", "noPrice"],
    ["frontAreaUnknown", "areaUnknown"],
  ] as const) {
    const [da, en] = [...INDEX.matchAll(new RegExp(`\\b${script}: "([^"]*)"`, "g"))].map((m) => m[1]);
    expect(t("da", server)).toBe(da!);
    expect(t("en", server)).toBe(en!);
  }
});

test("the Danish front title and description match the dictionary", async () => {
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  expect(index).toContain(`<title>${t("da", "frontTitle")}</title>`);
  expect(index).toContain(`<meta name="description" content="${t("da", "frontDescription")}">`);
});

test("the front page links each boligtype's landing and the price view, so a crawler can reach them from /", async () => {
  // The front page is a shell its script fills; without these plain links the
  // landings were reachable only through the sitemap. /lejemaal links on to
  // every place, so the three type pages are the whole way in.
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  const footer = index.slice(index.indexOf('<footer class="site-foot">'), index.indexOf("</footer>"));
  for (const kind of KINDS) expect(footer).toContain(`href="${landingPath({ kind, place: null })}"`);
  expect(footer).toContain('href="/?view=priser"');
});


/** rentMedians()' rows, as the server hands them over. */
const cells = (
  form: MedianRow["form"],
  axis: MedianRow["axis"],
  key: string | null,
  months: Record<string, [number, number]>,
): MedianRow[] =>
  Object.entries(months).map(([month, [median, n]]) => ({ form, month: `2026-${month}-01`, axis, key, median, n }));

const roomsAll = { "06": [5050, MIN_MEDIAN - 3], "07": [6500, 21], "08": [6147, 562], "09": [6100, 587], "10": [6015, 633], "11": [6200, 646], "12": [6000, 253] } as Record<string, [number, number]>;
const flatsFacebook = { "08": [12500, 232], "09": [11500, 237], "10": [12000, 277], "11": [11000, 304], "12": [11500, 107] } as Record<string, [number, number]>;
const history: RentHistory = {
  today: "2026-12-11",
  rows: [
    ...cells("vaerelse", "all", null, roomsAll),
    ...cells("vaerelse", "source", "facebook", roomsAll),
    ...cells("vaerelse", "area", "Nørrebro", { "07": [6900, 6], "08": [7000, 40], "11": [7700, 45], "12": [7600, 20] }),
    ...cells("vaerelse", "area", "Valby", { "08": [6000, 30], "09": [9999, MIN_MEDIAN - 1], "11": [5500, 32] }),
    ...cells("vaerelse", "area", "Glostrup", { "08": [5000, 2] }),
    ...cells("vaerelse", "area", "Vesterbro", { "08": [6300, 8], "11": [6400, 12] }),
    ...cells("lejlighed", "all", null, { "07": [12000, 1], "08": [12500, 232], "09": [11500, 237], "10": [12000, 277], "11": [11000, 304], "12": [13350, 300] }),
    ...cells("lejlighed", "source", "facebook", flatsFacebook),
    ...cells("lejlighed", "source", "heimstaden", { "12": [12900, 53] }),
    ...cells("lejlighed", "source", "balder", { "12": [17300, 41] }),
    ...cells("lejlighed", "source", "kereby", { "12": [26328, 6] }),
    ...cells("lejlighed", "source", "letsstay", { "12": [11500, MIN_MEDIAN - 1] }),
    ...cells("lejlighed", "area", "Amager", { "08": [13000, 30], "11": [12000, 40] }),
  ],
};

const hreflangs = (html: string) => [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => `${m[1]} ${m[2]}`);

test("a landing has an English twin at ?lang=en, each version canonical to itself and both naming the pair", () => {
  const l = parseLanding("/vaerelser/noerrebro")!;
  const counts = landingCounts([room, flat]);
  const da = landingHtml(l, [room], counts);
  const en = landingHtml(l, [room], counts, "en");
  const pair = [
    "da https://boligher.dk/vaerelser/noerrebro",
    "en https://boligher.dk/vaerelser/noerrebro?lang=en",
    "x-default https://boligher.dk/vaerelser/noerrebro",
  ];
  expect(hreflangs(da)).toEqual(pair);
  expect(hreflangs(en)).toEqual(pair);
  expect(da).toContain('<link rel="canonical" href="https://boligher.dk/vaerelser/noerrebro">');
  expect(en).toContain('<link rel="canonical" href="https://boligher.dk/vaerelser/noerrebro?lang=en">');
  expect(en).toContain('<html lang="en">');
  expect(en).toContain("<title>Rooms to rent in Nørrebro · boligher</title>");
  expect(en).toContain("<h1>Rooms to rent in Nørrebro</h1>");
  expect(en).toContain('"inLanguage":"en"');
  // Every way on from an English page stays English.
  expect(en).toContain('href="/opslag/101?lang=en"');
  expect(en).toContain('href="/?form=vaerelse&amp;neighborhood=N%C3%B8rrebro&amp;lang=en"');
  expect(en).toContain('href="/?lang=en"');
  expect(en).toContain("5.800 kr. · 14 sqm · Nørrebro");
  for (const leak of ["Jens", "12 34 56 78", "12345678", "jens@example.com"]) expect(en).not.toContain(leak);
});

test("the English landings name Copenhagen in English and link the other English landings", () => {
  const counts = landingCounts([room, flat]);
  const en = landingHtml(parseLanding("/lejemaal")!, [room, flat], counts, "en");
  expect(en).toContain("<h1>Homes to rent in Copenhagen and surroundings</h1>");
  expect(en).toContain('<a href="/lejemaal/koebenhavn?lang=en">Copenhagen</a>');
  expect(en).toContain('href="/vaerelser?lang=en"');
  expect(en).not.toContain("København og omegn");
  expect(en).not.toContain(">København<");
  const hostile = { ...room, derived: { ...room.derived, title: "</script><script>alert(1)</script>" } };
  expect(landingHtml(parseLanding("/vaerelser")!, [hostile], new Map(), "en")).not.toContain("</script><script>alert(1)");
});

test("the sitemap lists both languages of every indexed page with their alternates, and stays well-formed", () => {
  const xml = sitemapXml(landingCounts([...copies(room, MIN_INDEXED), flat]));
  expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  expect(xml).toContain("<loc>https://boligher.dk/vaerelser/noerrebro?lang=en</loc>");
  expect(xml).toContain("<loc>https://boligher.dk/?view=priser</loc>");
  expect(xml).toContain("<loc>https://boligher.dk/?view=priser&amp;lang=en</loc>");
  expect(xml).toContain('<xhtml:link rel="alternate" hreflang="en" href="https://boligher.dk/?view=priser&amp;lang=en"/>');
  expect(xml).not.toContain("huslejer");
  expect(xml).not.toContain("/lejligheder/valby");
  // A raw & ends the document for an XML parser.
  expect(xml).not.toMatch(/&(?!amp;)/);
  expect(xml.match(/<url>/g)!.length).toBe(xml.match(/<\/url>/g)!.length);
});

test("llms.txt says how to reach the English pages", () => {
  expect(llmsTxt(landingCounts([room]))).toContain("?lang=en");
});

test("the English front page points its footer at the English landings", async () => {
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  const en = frontPage(index, "en");
  const footer = en.slice(en.indexOf('<footer class="site-foot">'), en.indexOf("</footer>"));
  for (const kind of KINDS) expect(footer).toContain(`href="${landingPath({ kind, place: null })}?lang=en"`);
  expect(footer).toContain('href="/?view=priser&amp;lang=en"');
});

const switchOf = (html: string) => html.match(/<nav class="lang"[^]*?<\/nav>/)![0];

test("a landing switches language with plain links to its other version", () => {
  const l = parseLanding("/vaerelser/noerrebro")!;
  const da = switchOf(landingHtml(l, [room], new Map()));
  expect(da).toContain('<a href="/vaerelser/noerrebro" hreflang="da" lang="da" aria-current="page">DA</a>');
  expect(da).toContain('<a href="/vaerelser/noerrebro?lang=en" hreflang="en" lang="en">EN</a>');
  expect(da).toContain('aria-label="Sprog"');
  const en = switchOf(landingHtml(l, [room], new Map(), "en", "?lang=en"));
  expect(en).toContain('<a href="/vaerelser/noerrebro" hreflang="da" lang="da">DA</a>');
  expect(en).toContain('<a href="/vaerelser/noerrebro?lang=en" hreflang="en" lang="en" aria-current="page">EN</a>');
  expect(en).toContain('aria-label="Language"');
});

test("the switch keeps every other parameter, escaped", () => {
  const l = parseLanding("/vaerelser")!;
  const sw = switchOf(landingHtml(l, [room], new Map(), "en", '?utm_source=fb&lang=en&x="><script>'));
  expect(sw).toContain('href="/vaerelser?utm_source=fb&amp;x=%22%3E%3Cscript%3E"');
  expect(sw).toContain('href="/vaerelser?utm_source=fb&amp;x=%22%3E%3Cscript%3E&amp;lang=en"');
  expect(sw).not.toContain("<script>");
});


const INDEX = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();

/** The default price view's answer, as priceSeries() gives it: the last seven days. */
const SERIES: PriceSeries = {
  from: "2026-12-05",
  to: "2026-12-11",
  bucket: "day",
  span: { first: "2026-06-20", last: "2026-12-11" },
  points: [
    { date: "2026-12-05", median: 11300, n: 60 },
    { date: "2026-12-08", median: 12900, n: 80 },
    { date: "2026-12-11", median: 11166, n: 40 },
  ],
  coarser: { week: [{ date: "2026-12-05", median: 11187, n: 460 }], month: [{ date: "2026-12-01", median: 11187, n: 460 }] },
  total: 460,
  period: { median: 11187, n: 460 },
  rents: [],
};
const prices = (lang: "da" | "en" = "da", series: PriceSeries | null = SERIES) => pricesPage(INDEX, lang, series, history);
const ldOf = (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!));
const faqOf = (html: string) =>
  ldOf(html).find((ld) => ld["@type"] === "FAQPage")!.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>;
const answer = (html: string, q: string) => faqOf(html).find((f) => f.name === q)!.acceptedAnswer.text;

test("/?view=priser has its own head: title, description, canonical, hreflang and FAQ data", () => {
  const html = prices();
  expect(html).toContain("<title>boligher · huslejer og prisudvikling i København</title>");
  expect(html).toMatch(/<meta name="description" content="[^"]*11\.187 kr\.[^"]*">/);
  expect(html.match(/rel="canonical"/g)!.length).toBe(1);
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/?view=priser">');
  expect(html).toContain('<meta property="og:url" content="https://boligher.dk/?view=priser">');
  expect(hreflangs(html)).toEqual([
    "da https://boligher.dk/?view=priser",
    "en https://boligher.dk/?view=priser&amp;lang=en",
    "x-default https://boligher.dk/?view=priser",
  ]);
  expect(answer(html, "Hvad koster det at leje i København lige nu?")).toMatch(/11\.187 kr\.[^]*460/);
  // The front page's own WebSite data stays beside it.
  expect(ldOf(html).some((ld) => ld["@graph"])).toBe(true);
  for (const ld of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) expect(ld[1]).not.toContain("</");
});

test("the default view's figure is in the HTML, in the card the script draws", () => {
  const html = prices();
  expect(html).toContain('<body class="view-priser">');
  const box = html.slice(html.indexOf('<div class="chart-box" id="chartBox">'), html.indexOf('id="medianHistory"'));
  expect(box).toContain("<h2>Medianhusleje</h2>");
  expect(box).toContain('<span class="price-avg">11.187 kr.</span>');
  expect(box).toMatch(/<span class="price-change down"><svg[^]*?<\/svg><span>-1,2\s%\spå 7 dage<\/span><\/span>/);
  expect(box).toContain('<button type="button" class="on" aria-pressed="true">Udvikling</button>');
  // The period bar stands in the card already, where renderChart() moves it, with
  // the default step lit — one node, so the pills do not jump when the script takes over.
  expect(html.match(/id="pricePresets"/g)!.length).toBe(1);
  expect(box).toContain('id="pricePresets"');
  expect(box).toMatch(/data-days="7"[^>]*aria-pressed="true" class="on"/);
});

test("a filtered or other period view gets the head and the archive, but no figure it cannot vouch for", () => {
  const html = prices("da", null);
  expect(html).toContain('<div class="chart-box" id="chartBox"></div>');
  expect(html).not.toContain('class="price-avg"');
  expect(html).toContain('id="medianHistory"');
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/?view=priser">');
});

test("the archive section: the median per month, by område and by udlejer, and too few under five", () => {
  const html = prices();
  const at = html.indexOf('id="medianHistory"');
  expect(at).toBeGreaterThan(html.indexOf('id="chartBox"'));
  expect(at).toBeLessThan(html.indexOf("</main>"));
  const section = html.slice(at, html.indexOf("</section>", at));
  // Rooms start in July, the first month with five; flats had one that month.
  expect(section).toMatch(/<th scope="row">jul\. 2026<\/th><td class="num">6\.500 kr\. <span class="subcell">21<\/span><\/td><td class="num dim">for få<\/td>/);
  expect(section).not.toContain("jun. 2026");
  expect(section).toContain("<summary>Værelser efter område</summary>");
  // The move between months of MIN_MOVE: Nørrebro's six-room July is not its baseline.
  expect(section).toMatch(/Nørrebro<\/th><td class="num">\+10\s%<\/td>/);
  expect(section).toMatch(/Vesterbro<\/th><td class="num"><\/td>/);
  expect(section).not.toContain("Glostrup");
  expect(section).not.toContain("9.999");
  expect(section).toContain("<summary>Lejligheder efter udlejer</summary>");
  expect(section).toMatch(/Heimstaden<\/th>[^]*?12\.900 kr\./);
  expect(section).toContain("26.328 kr.");
  expect(section).toMatch(/For få lejligheder med pris til en median: [^<]*Lets Stay/);
  expect(section).toMatch(/Fra december 2026 er lejemål direkte fra udlejerne med[^<]*104 af 300[^<]*op[^<]*13\.350 kr\.[^<]*11\.500 kr\./);
});

test("every FAQ answer stands on the page as text, with the section's numbers", () => {
  const html = prices();
  const faq = faqOf(html);
  for (const { name, acceptedAnswer } of faq) {
    expect(html).toContain(`<dt>${name}</dt><dd>${acceptedAnswer.text.replaceAll('"', "&quot;")}</dd>`);
    expect(acceptedAnswer.text).not.toContain("kr..");
  }
  expect(answer(html, "Hvordan har medianhuslejen for et værelse udviklet sig?")).toMatch(/6\.500 kr\.[^]*juli 2026[^]*6\.200 kr\.[^]*november 2026/);
  expect(answer(html, "Hvilke områder er steget og faldet mest?")).toMatch(/Nørrebro, fra 7\.000 kr\.[^]*\+10\s%[^]*Valby[^]*-8,3\s%/);
  expect(answer(html, "Hvordan ligger udlejernes priser i forhold til private udlejere på Facebook?")).toMatch(/11\.500 kr\.[^]*Heimstaden 12\.900 kr\./);
  expect(answer(html, "Hvor kommer tallene fra?")).toContain("median");
});

test("/?view=priser&lang=en is the same page in English, in the view's own number style", () => {
  const html = prices("en");
  expect(html).toContain('<html lang="en">');
  expect(html).toContain("<title>boligher · rents and price trend in Copenhagen</title>");
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/?view=priser&amp;lang=en">');
  expect(html).toContain("<h2>Median rent</h2>");
  expect(html).toContain('<span class="price-avg">11,187 kr.</span>');
  expect(html).toMatch(/-1\.2%\sover 7 days/);
  expect(html).toContain("Jul 2026");
  expect(html).toContain("too few");
  // The script swaps the archive for the other language's when it paints the
  // page in that one (syncArchiveLang() in index.html), and reads this to know.
  expect(html).toContain('id="medianHistory" lang="en"');
  expect(prices()).toContain('id="medianHistory" lang="da"');
  expect(ldOf(html).find((ld) => ld["@type"] === "FAQPage").inLanguage).toBe("en");
  const footer = html.slice(html.indexOf('<footer class="site-foot">'), html.indexOf("</footer>"));
  expect(footer).toContain('href="/?view=priser&amp;lang=en"');
  // What the server wrote; the rest of <main> is the shell the script paints.
  const written = html.slice(html.indexOf('id="chartBox"'), html.indexOf("</section>", html.indexOf('id="medianHistory"')));
  for (const danish of ["for få", "efter område", "Medianhusleje", "Udvikling"]) expect(written).not.toContain(danish);
});

test("the server's copy of the card's words is the script's own, in both languages", () => {
  for (const [server, script] of [
    ["priceChartHead", "chartHead"],
    ["priceModeAria", "chartModeAria"],
    ["priceModeTrend", "modeTrend"],
    ["priceModeDist", "modeDist"],
    ["priceChangeOver", "priceChangeOver"],
  ] as const) {
    const [da, en] = [...INDEX.matchAll(new RegExp(`\\b${script}: "([^"]*)"`, "g"))].map((m) => m[1]);
    expect(t("da", server)).toBe(da!);
    expect(t("en", server)).toBe(en!);
  }
});

test("llms.txt points at the price view, and /huslejer is gone from it", () => {
  const txt = llmsTxt(landingCounts([room]));
  expect(txt).toContain("(https://boligher.dk/?view=priser)");
  expect(txt).not.toContain("huslejer)");
});
