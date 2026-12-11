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
  rentStats,
  rentsHtml,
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

test("the Danish front title and description match the dictionary", async () => {
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  expect(index).toContain(`<title>${t("da", "frontTitle")}</title>`);
  expect(index).toContain(`<meta name="description" content="${t("da", "frontDescription")}">`);
});

test("the front page links each boligtype's landing and the rent figures, so a crawler can reach them from /", async () => {
  // The front page is a shell its script fills; without these plain links the
  // landings were reachable only through the sitemap. /lejemaal links on to
  // every place, so the three type pages are the whole way in.
  const index = await Bun.file(new URL("../../public/index.html", import.meta.url)).text();
  const footer = index.slice(index.indexOf('<footer class="site-foot">'), index.indexOf("</footer>"));
  for (const kind of KINDS) expect(footer).toContain(`href="${landingPath({ kind, place: null })}"`);
  expect(footer).toContain('href="/huslejer"');
});

const priced = (listing: Record<string, unknown>, rents: Array<number | null>) =>
  rents.map((rent, i) => ({
    ...listing,
    id: `${listing.id}-${i}`,
    derived: { ...(listing.derived as Record<string, unknown>), rent_all_in_dkk: rent },
  }));

test("rent figures are medians and quartiles over priced listings only", () => {
  const listings = [...priced(room, [4000, 5000, 6000, 7000, 8000, null]), ...priced(flat, [11000, 13000])];
  const stats = rentStats(listings);
  expect(stats.rooms).toEqual({ n: 5, median: 6000, p25: 5000, p75: 7000 });
  // Linear interpolation, the same percentile_cont the price chart uses.
  expect(stats.flats).toEqual({ n: 2, median: 12000, p25: 11500, p75: 12500 });
  expect(stats.all.n).toBe(7);
  // Five priced rooms on Nørrebro make a median; two flats in Valby do not.
  const noerrebro = stats.places.find((p) => p.place.name === "Nørrebro")!;
  expect(noerrebro.rooms?.median).toBe(6000);
  expect(noerrebro.flats).toBeNull();
  expect(stats.places.find((p) => p.place.name === "Valby")).toBeUndefined();
  expect(MIN_MEDIAN).toBe(5);
  // Rounded to 50 kr.: 5000, 5100, 5200, 5300 has its median at 5150.
  expect(rentStats(priced(room, [5000, 5100, 5200, 5300, 5400, 5450])).rooms?.median).toBe(5250);
});

const NOW = new Date("2026-12-11T12:00:00Z");
const NO_HISTORY: RentHistory = { today: "2026-12-11", rows: [] };

test("the rent page states the current figures, answers in FAQ data and names no person", () => {
  const listings = [...priced(room, [4000, 5000, 6000, 7000, 8000]), ...priced(flat, [11000, 13000])];
  const html = rentsHtml(rentStats(listings), NO_HISTORY, NOW);
  expect(html).toContain("<h1>Huslejer i København og omegn</h1>");
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/huslejer">');
  expect(html).toContain("11. december 2026");
  expect(html).toContain("6.000 kr.");
  // Too few flats for a median: the page says so instead of printing a number.
  expect(html).not.toContain("12.000 kr.");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]!);
  expect(ld["@type"]).toBe("FAQPage");
  const now = ld.mainEntity.find((q: { name: string }) => q.name === "Hvad koster det at leje i København lige nu?");
  expect(now.acceptedAnswer.text).toContain("6.000 kr.");
  expect(now.acceptedAnswer.text).not.toContain("kr..");
  for (const leak of ["Jens", "12 34 56 78", "jens@example.com"]) expect(html).not.toContain(leak);
});

test("the sitemap and llms.txt point at the rent figures", () => {
  const counts = landingCounts([room]);
  expect(sitemapXml(counts)).toContain("<loc>https://boligher.dk/huslejer</loc>");
  expect(llmsTxt(counts)).toContain("(https://boligher.dk/huslejer)");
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

const page = () => rentsHtml(rentStats([...priced(room, [4000, 5000, 6000, 7000, 8000])]), history, NOW);
const faqOf = (html: string) =>
  JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]!).mainEntity as Array<{
    name: string;
    acceptedAnswer: { text: string };
  }>;

test("the rent page leads with the median per month, from the first month with enough data", () => {
  const html = page();
  // The last full month's median, and its move since the first month.
  expect(html).toContain('<span class="price-avg">6.200 kr.</span>');
  expect(html).toMatch(/price-change down[^]*?-4,6\s%[^<]*jul\. 2026[^<]*nov\. 2026/);
  expect(html).toContain("medianen");
  // Drawn on the server, with no script.
  expect(html).toContain('<svg viewBox="0 0 100 100" preserveAspectRatio="none"');
  // The stray June is before the history starts.
  expect(html).not.toContain("jun. 2026");
  expect(html).toContain('href="/?view=priser&amp;form=vaerelse&amp;from=2026-07-01"');
});

test("each område gets a row with its figure, its move and a sparkline, and a month table behind it", () => {
  const html = page();
  // The move is measured between months of MIN_MOVE, the FAQ's rule, and says
  // which: Nørrebro's six-room July is not its baseline.
  expect(html).toMatch(/<a href="\/vaerelser\/noerrebro">Nørrebro<\/a>[^]*?7\.700 kr\.[^]*?<span class="tchg up">\+10\s%<small>aug\.–nov\.<\/small><\/span>/);
  expect(html).not.toContain("+11,6");
  // No pair of months that size: the figure and the shape, but no move.
  expect(html).toMatch(/<a href="\/vaerelser\/vesterbro">Vesterbro<\/a>[^]*?6\.400 kr\.<small>[^<]*<\/small><\/span><span class="tchg"><\/span>/);
  expect(html).toContain('class="spark"');
  // A place with no month of MIN_MEDIAN has no row, and a thin month reads "for få".
  expect(html).not.toContain("Glostrup");
  expect(html).not.toContain("9.999");
  expect(html).toContain("for få");
  expect(html).toContain("<details");
});

test("each udlejer gets a row under the front page's own name, and the thin ones are named as such", () => {
  const html = page();
  expect(html).toMatch(/Heimstaden[^]*?12\.900 kr\./);
  expect(html).toContain("Balder");
  // 26.328 rounds to the 50 kr. every figure on the page rounds to.
  expect(html).toContain("26.350 kr.");
  expect(html).toMatch(/For få lejligheder med pris til en median: [^<]*Lets Stay/);
});

test("a month the landlord feeds join is explained, with the Facebook median beside it", () => {
  const html = page();
  expect(html).toMatch(/Fra december 2026 er lejemål direkte fra udlejerne med[^<]*104 af 300[^<]*op[^<]*13\.350 kr\.[^<]*11\.500 kr\./);
});

test("the FAQ answers how rents moved, where, and how the landlords compare, with the page's numbers", () => {
  const faq = faqOf(page());
  const answer = (q: string) => faq.find((f) => f.name === q)!.acceptedAnswer.text;
  expect(answer("Hvordan har medianhuslejen for et værelse udviklet sig?")).toMatch(/6\.500 kr\.[^]*juli 2026[^]*6\.200 kr\.[^]*november 2026/);
  // Measured between months of 20 or more, so Nørrebro's thin July is not the baseline.
  expect(answer("Hvilke områder er steget og faldet mest?")).toMatch(/Nørrebro, fra 7\.000 kr\.[^]*\+10\s%[^]*Valby[^]*-8,3\s%/);
  expect(answer("Hvordan ligger udlejernes priser i forhold til private udlejere på Facebook?")).toMatch(/11\.500 kr\.[^]*Heimstaden 12\.900 kr\./);
  expect(answer("Hvor kommer tallene fra?")).toContain("median");
  for (const { a } of faq.map((f) => ({ a: f.acceptedAnswer.text }))) expect(a).not.toContain("kr..");
});

test("the rent page wears the site's own header and still works without history", () => {
  const html = rentsHtml(rentStats(priced(room, [4000, 5000, 6000, 7000, 8000])), NO_HISTORY, NOW);
  expect(html).toContain('<header class="site-header">');
  expect(html).toContain('<a href="/?view=priser">Prisudvikling</a>');
  expect(html).toContain('<footer class="site-foot">');
  expect(html).not.toContain('<svg viewBox="0 0 100 100"');
  expect(html).not.toContain("udviklet sig?");
  expect(html).not.toContain("kr..");
});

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

test("/huslejer?lang=en is the same page in English", () => {
  const en = rentsHtml(rentStats([...priced(room, [4000, 5000, 6000, 7000, 8000])]), history, NOW, "en");
  const da = page();
  const pair = ["da https://boligher.dk/huslejer", "en https://boligher.dk/huslejer?lang=en", "x-default https://boligher.dk/huslejer"];
  expect(hreflangs(da)).toEqual(pair);
  expect(hreflangs(en)).toEqual(pair);
  expect(en).toContain('<link rel="canonical" href="https://boligher.dk/huslejer?lang=en">');
  expect(en).toContain('<html lang="en">');
  expect(en).toContain("<title>Rents in Copenhagen and surroundings · boligher</title>");
  expect(en).toContain("<h1>Rents in Copenhagen and surroundings</h1>");
  expect(en).toContain('<a href="/?view=priser&amp;lang=en">Price trend</a>');
  expect(en).toContain('href="/vaerelser/noerrebro?lang=en"');
  expect(en).toContain("6.200 kr.");
  expect(en).toContain("July 2026");
  const ld = JSON.parse(en.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]!);
  expect(ld.inLanguage).toBe("en");
  const q = ld.mainEntity.find((f: { name: string }) => f.name === "How has the median rent for a room developed?");
  expect(q.acceptedAnswer.text).toMatch(/6\.500 kr\. in July 2026[^]*6\.200 kr\. in November 2026/);
  for (const danish of ["København og omegn", "Spørgsmål og svar", "Efter område", "medianhusleje", "for få"]) expect(en).not.toContain(danish);
  expect(en).not.toContain("kr..");
  for (const leak of ["Jens", "12 34 56 78", "jens@example.com"]) expect(en).not.toContain(leak);
});

test("the sitemap lists both languages of every indexed page with their alternates, and stays well-formed", () => {
  const xml = sitemapXml(landingCounts([...copies(room, MIN_INDEXED), flat]));
  expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
  expect(xml).toContain("<loc>https://boligher.dk/vaerelser/noerrebro?lang=en</loc>");
  expect(xml).toContain("<loc>https://boligher.dk/huslejer?lang=en</loc>");
  expect(xml).toContain('<xhtml:link rel="alternate" hreflang="en" href="https://boligher.dk/huslejer?lang=en"/>');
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
  expect(footer).toContain('href="/huslejer?lang=en"');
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

test("/huslejer carries the same switch in its header", () => {
  const da = page();
  const header = da.slice(da.indexOf('<header class="site-header">'), da.indexOf("</header>"));
  expect(switchOf(header)).toContain('<a href="/huslejer?lang=en" hreflang="en" lang="en">EN</a>');
  const en = rentsHtml(rentStats([]), history, NOW, "en", "?lang=en");
  expect(switchOf(en)).toContain('<a href="/huslejer" hreflang="da" lang="da">DA</a>');
  expect(switchOf(en)).toContain('aria-current="page">EN</a>');
});
