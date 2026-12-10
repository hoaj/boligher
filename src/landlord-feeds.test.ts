import { describe, expect, test } from "bun:test";
import type { Feed, FeedHome } from "./landlord-feeds";

// landlord-feeds.ts pulls in the pool, which exits the process without a
// DATABASE_URL. Nothing under test here touches Postgres.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { neighborhoodFor, readFeed, sameJson, toListing } = await import("./landlord-feeds");
const { listingSchema } = await import("./schema");

const heimstaden: Feed = { source: "heimstaden", name: "Heimstaden", bin: "heimstaden" };
const kereby: Feed = { source: "kereby", name: "Kereby", bin: "kereby" };
const letsstay: Feed = { source: "letsstay", name: "Lets Stay", bin: "letsstay" };
const balder: Feed = { source: "balder", name: "Balder", bin: "balder" };
const akf: Feed = { source: "akf", name: "AKF", bin: "akf" };
const newsec: Feed = { source: "newsec", name: "Newsec", bin: "newsec" };

const flat: FeedHome = {
  id: "10929",
  url: "https://www.heimstaden.dk/lejebolig/some-street-1-2000-frederiksberg/",
  address: "Some Street 1, 3. 307",
  postcode: "2000",
  city: "Frederiksberg",
  rooms: 1,
  areaM2: 23,
  rentDKK: 8300,
  availableFrom: "2027-01-07",
  description: "Lys etværelses.",
  type: "Lejlighed",
  petsAllowed: true,
  imageUrl: "https://images.example/1.jpg",
};

describe("neighborhoodFor", () => {
  test("maps metro postcodes to the site's områder", () => {
    expect(neighborhoodFor("1050")).toBe("Indre By");
    expect(neighborhoodFor("1420")).toBe("Christianshavn");
    expect(neighborhoodFor("1556")).toBe("Vesterbro");
    expect(neighborhoodFor("1850")).toBe("Frederiksberg");
    expect(neighborhoodFor("2000")).toBe("Frederiksberg");
    expect(neighborhoodFor("2200")).toBe("Nørrebro");
    expect(neighborhoodFor("2660")).toBe("Brøndby");
    expect(neighborhoodFor("2930")).toBe("Gentofte");
  });

  test("leaves everything outside the metro area out", () => {
    expect(neighborhoodFor("8800")).toBeNull(); // Viborg
    expect(neighborhoodFor("4000")).toBeNull(); // Roskilde: an område, but not metro
    expect(neighborhoodFor("2840")).toBeNull(); // Holte
    expect(neighborhoodFor("")).toBeNull();
    expect(neighborhoodFor("abc")).toBeNull();
  });
});

describe("toListing", () => {
  test("a Heimstaden flat becomes a complete home offer with a composed title", () => {
    const listing = toListing(heimstaden, flat, "2026-12-09")!;
    expect(listing.id).toBe("heimstaden-10929");
    expect(listing.url).toBe(flat.url);
    expect(() => listingSchema.parse(listing.data)).not.toThrow();
    expect(listing.data.record_type).toBe("home_offer");
    expect(listing.data.neighborhood).toBe("Frederiksberg");
    expect(listing.data.rent.dkk).toBe(8300);
    expect(listing.data.rent.covers).toBe("whole_home");
    expect(listing.data.home_sqm).toBe(23);
    expect(listing.data.available_from).toBe("2027-01-07");
    expect(listing.data.restrictions).toEqual(["pets_welcome"]);
    expect(listing.data.contact_method).toBe("unknown");
    expect(listing.data.title.length).toBeGreaterThan(0);
    expect(listing.derived.dwelling).toBe("lejlighed");
    expect(listing.derived.in_scope).toBe(1);
    expect(listing.derived.title).toBe(listing.data.title);
    expect(listing.text.startsWith("Some Street 1, 3. 307, 2000 Frederiksberg")).toBe(true);
    expect(listing.text).toContain("Lys etværelses.");
  });

  test("a rækkehus is a house, and no pets statement is no restriction", () => {
    const listing = toListing(heimstaden, { ...flat, type: "Rækkehus", petsAllowed: false }, "2026-12-09")!;
    expect(listing.derived.dwelling).toBe("hus");
    expect(listing.data.restrictions).toEqual([]);
  });

  test("a studiebolig is a kollegium, not a flat", () => {
    const listing = toListing(heimstaden, { ...flat, studentHousing: true }, "2026-12-09")!;
    expect(listing.derived.dwelling).toBe("kollegium");
  });

  test("a home outside the metro area is not stored", () => {
    expect(toListing(heimstaden, { ...flat, postcode: "8800", city: "Viborg" }, "2026-12-09")).toBeNull();
  });

  test("a Kereby home keeps its own headline and has no move-in date", () => {
    const home: FeedHome = {
      id: "28805",
      url: "https://kereby.dk/bolig/some-place-4-1556-kobenhavn-v/",
      address: "Some Place 4, 4. th",
      postcode: "1556",
      city: "København V",
      title: "Nyistandsat 6-værelses herskabslejlighed",
      rooms: 6,
      areaM2: 196,
      rentDKK: 32373,
      imageUrl: null,
    };
    const listing = toListing(kereby, home, "2026-12-09")!;
    expect(listing.id).toBe("kereby-28805");
    expect(listing.data.title).toBe("Nyistandsat 6-værelses herskabslejlighed");
    expect(listing.data.available_from).toBeNull();
    expect(listing.data.neighborhood).toBe("Vesterbro");
    expect(listing.derived.dwelling).toBe("lejlighed");
  });

  test("a Lets Stay Lejelejlighed is a flat, and its Studiebolig a kollegium", () => {
    const home: FeedHome = {
      id: "1234",
      url: "https://letsstay.dk/unit/some-place/some-street-2-1-4/2605/1234",
      address: "Some Street 2, 1. 4",
      postcode: "2605",
      city: "Brøndby",
      rooms: 2,
      areaM2: 61,
      rentDKK: 10950,
      availableFrom: null,
      description: null,
      type: "Lejelejlighed",
      petsAllowed: false,
      imageUrl: "https://images.example/ls.jpg",
    };
    const flat = toListing(letsstay, home, "2026-12-10")!;
    expect(flat.id).toBe("letsstay-1234");
    expect(flat.data.neighborhood).toBe("Brøndby");
    expect(flat.data.title).toBe("Lejlighed på 61 kvm i Brøndby");
    expect(flat.derived.dwelling).toBe("lejlighed");
    expect(flat.text).toBe("Some Street 2, 1. 4, 2605 Brøndby");
    const studio = toListing(letsstay, { ...home, type: "Studiebolig", rooms: 1, areaM2: 26 }, "2026-12-10")!;
    expect(studio.derived.dwelling).toBe("kollegium");
  });

  test("a Balder home has no type, so it is a flat under its own headline", () => {
    const home: FeedHome = {
      id: "a050N00000abcdeQAA",
      url: "https://www.balder.dk/lejeboliger/some-street-3-2-th",
      address: "Some Street 3, 2. th.",
      postcode: "2300",
      city: "København S",
      rooms: 3,
      areaM2: 92,
      rentDKK: 14500,
      availableFrom: "2027-02-01",
      description: "Lys lejlighed med altan.",
      title: "3 værelses lejlighed med vestvendt altan",
      type: null,
      imageUrl: "https://images.example/bd.jpg",
    };
    const listing = toListing(balder, home, "2026-12-10")!;
    expect(listing.id).toBe("balder-a050N00000abcdeQAA");
    expect(listing.data.neighborhood).toBe("Amager");
    expect(listing.data.title).toBe("3 værelses lejlighed med vestvendt altan");
    expect(listing.data.available_from).toBe("2027-02-01");
    expect(listing.data.restrictions).toEqual([]);
    expect(listing.derived.dwelling).toBe("lejlighed");
  });

  test("an AKF home's short building name gives way to a composed title", () => {
    const home: FeedHome = {
      id: "6600",
      url: "https://akf.as/bolig/some-place/some-street-14-2-tv/",
      address: "Some Street 14, 2. tv.",
      postcode: "2600",
      city: "Glostrup",
      rooms: 2,
      areaM2: 70,
      rentDKK: 11200,
      availableFrom: "2027-01-14",
      title: "Somewhere",
      type: "Lejlighed",
      petsAllowed: true,
      imageUrl: "https://images.example/akf.jpg",
    };
    const listing = toListing(akf, home, "2026-12-10")!;
    expect(listing.id).toBe("akf-6600");
    expect(listing.data.neighborhood).toBe("Glostrup");
    expect(listing.data.title).toBe("Lejlighed på 70 kvm i Glostrup");
    expect(listing.data.restrictions).toEqual(["pets_welcome"]);
    expect(listing.derived.dwelling).toBe("lejlighed");
  });

  test("a Newsec rækkehus is a house, and a seniorbolig is left out", () => {
    const home: FeedHome = {
      id: "66f0000000000000000000aa",
      url: "https://bolig.newsec.dk/bolig/66f0000000000000000000aa",
      address: "Some Street 5",
      postcode: "2770",
      city: "Kastrup",
      rooms: 4,
      areaM2: 110,
      rentDKK: 16900,
      availableFrom: "2027-03-01",
      description: "Rækkehus med have.",
      title: "Skønt rækkehus med egen have",
      type: "Rækkehus",
      petsAllowed: false,
      imageUrl: "https://images.example/ns.jpg",
    };
    const listing = toListing(newsec, home, "2026-12-10")!;
    expect(listing.id).toBe("newsec-66f0000000000000000000aa");
    expect(listing.data.neighborhood).toBe("Tårnby");
    expect(listing.derived.dwelling).toBe("hus");
    const senior = { ...home, type: "Lejlighed", title: "Seniorbolig med terrasse i et seniorfællesskab" };
    expect(toListing(newsec, senior, "2026-12-10")).toBeNull();
  });
});

describe("readFeed", () => {
  test("returns the homes of a good reading", async () => {
    const homes = await readFeed(heimstaden, async () => ({ exitCode: 0, stdout: JSON.stringify({ homes: [flat] }), stderr: "" }));
    expect(homes).toEqual([flat]);
  });

  test("an empty list is a list: every home was let", async () => {
    const homes = await readFeed(kereby, async () => ({ exitCode: 0, stdout: '{"homes":[]}', stderr: "" }));
    expect(homes).toEqual([]);
  });

  test("a failed reading throws instead of reading as an empty list", async () => {
    const drift = readFeed(heimstaden, async () => ({
      exitCode: 3,
      stdout: JSON.stringify({ error: { kind: "drift", message: "the page changed" } }),
      stderr: "",
    }));
    await expect(drift).rejects.toThrow("heimstaden drift: the page changed");
    const crash = readFeed(kereby, async () => ({ exitCode: 1, stdout: "", stderr: "boom" }));
    await expect(crash).rejects.toThrow("kereby exit 1: boom");
  });
});

describe("sameJson", () => {
  test("ignores the key order Postgres gives jsonb back in", () => {
    const stored = Object.fromEntries(Object.entries(flat).reverse());
    expect(sameJson(stored, flat)).toBe(true);
    expect(sameJson(JSON.stringify(stored), flat)).toBe(true);
  });

  test("sees a changed rent", () => {
    expect(sameJson({ ...flat, rentDKK: 8400 }, flat)).toBe(false);
  });
});
