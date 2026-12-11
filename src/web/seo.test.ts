import { expect, test } from "bun:test";
import { t } from "../i18n";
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

test("the rent page states its figures, answers in FAQ data and names no person", () => {
  const listings = [...priced(room, [4000, 5000, 6000, 7000, 8000]), ...priced(flat, [11000, 13000])];
  const html = rentsHtml(rentStats(listings), new Date("2026-12-11T12:00:00Z"));
  expect(html).toContain("<h1>Huslejer i København og omegn</h1>");
  expect(html).toContain('<link rel="canonical" href="https://boligher.dk/huslejer">');
  expect(html).toContain("11. december 2026");
  expect(html).toContain("6.000 kr.");
  expect(html).toContain('href="/vaerelser/noerrebro"');
  // Too few flats for a median: the page says so instead of printing a number.
  expect(html).not.toContain("12.000 kr.");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)![1]!);
  expect(ld["@type"]).toBe("FAQPage");
  const faq = ld;
  expect(faq.mainEntity[0].name).toBe("Hvad koster et værelse i København?");
  expect(faq.mainEntity[0].acceptedAnswer.text).toContain("6.000 kr.");
  expect(faq.mainEntity[0].acceptedAnswer.text).not.toContain("kr..");
  for (const leak of ["Jens", "12 34 56 78", "jens@example.com"]) expect(html).not.toContain(leak);
});

test("the sitemap and llms.txt point at the rent figures", () => {
  const counts = landingCounts([room]);
  expect(sitemapXml(counts)).toContain("<loc>https://boligher.dk/huslejer</loc>");
  expect(llmsTxt(counts)).toContain("(https://boligher.dk/huslejer)");
});
