import { expect, test } from "bun:test";

// query.ts pulls in the Postgres client, which exits the process when no URL is
// set. resolvePeriod never opens a connection, so any string will do — and
// setting it here keeps the test independent of whatever the shell exports.
process.env.DATABASE_URL ??= "postgresql://unused";
const {
  resolvePeriod,
  parseFilters,
  serializeFilters,
  listingWhere,
  RELAX_GROUPS,
  isActive,
  DEFAULT_FILTERS,
  shape,
} = await import("./query");

const SPAN = { first: "2026-07-27", last: "2026-08-15" };
const TODAY = "2026-08-15";

// Seven whole days INCLUDING today, the same arithmetic parsePeriod() uses for
// the admin pages: 9. to 15. August is a week, not eight days.
test("no range asked for is the last seven days", () => {
  expect(resolvePeriod({ from: null, to: null }, SPAN, TODAY)).toEqual({
    from: "2026-08-09",
    to: "2026-08-15",
    bucket: "day",
  });
});

test("the default ignores an archive that reaches further back", () => {
  const long = { first: "2024-01-01", last: "2026-08-15" };
  expect(resolvePeriod({ from: null, to: null }, long, TODAY).from).toBe("2026-08-09");
});

test("an empty corpus still gets a week, not a null date", () => {
  const empty = { first: null, last: null };
  expect(resolvePeriod({ from: null, to: null }, empty, TODAY)).toEqual({
    from: "2026-08-09",
    to: TODAY,
    bucket: "day",
  });
});

// The 500 this function exists to prevent: these all match ^\d{4}-\d{2}-\d{2}$
// and would reach the ::date cast, which throws rather than falling back.
test.each(["2026-02-31", "2026-13-01", "0000-01-01", "2026-02-29", "ikke-en-dato", ""])(
  "impossible date %p falls back to the default period",
  (bad) => {
    expect(resolvePeriod({ from: bad, to: null }, SPAN, TODAY).from).toBe("2026-08-09");
  },
);

test("a real leap day is kept", () => {
  expect(resolvePeriod({ from: "2024-02-29", to: null }, SPAN, TODAY).from).toBe("2024-02-29");
});

test("a reversed pair is swapped, not rejected", () => {
  const { from, to } = resolvePeriod({ from: "2026-08-14", to: "2026-08-02" }, SPAN, TODAY);
  expect([from, to]).toEqual(["2026-08-02", "2026-08-14"]);
});

// The regression that made a wide custom period useless: the width has to be
// measured over the data inside the range, or a 20-day archive collapses into
// three weekly points because the ASKED-FOR range happens to be long.
test("bucket follows the data in the period, not the period", () => {
  expect(resolvePeriod({ from: "2020-01-01", to: TODAY }, SPAN, TODAY).bucket).toBe("day");
});

test("bucket widens once the data itself is wide", () => {
  const year = { first: "2025-08-15", last: "2026-08-15" };
  expect(resolvePeriod({ from: "2025-08-15", to: TODAY }, year, TODAY).bucket).toBe("week");
  const decade = { first: "2016-08-15", last: "2026-08-15" };
  expect(resolvePeriod({ from: "2016-08-15", to: TODAY }, decade, TODAY).bucket).toBe("month");
});

// serializeFilters has to stay parseFilters' inverse for the matching fields:
// agents.query is re-parsed every night, so an end that survives the round trip
// in only one direction silently rewrites what a stored agent matches.
test("both ends of the price and size ranges round-trip", () => {
  const query = "rentMin=4000&rentMax=9000&roomSqmMin=15&roomSqmMax=60";
  const f = parseFilters(new URL(`https://x/api/listings?${query}`));
  expect([f.rentMin, f.rentMax, f.roomSqmMin, f.roomSqmMax]).toEqual([4000, 9000, 15, 60]);
  expect(serializeFilters(f)).toBe(query);
});

// The one-ended agents stored before the ranges existed.
test("a one-ended range keeps its one end and gains no other", () => {
  const f = parseFilters(new URL("https://x/api/listings?rentMax=9000&roomSqmMin=15"));
  expect([f.rentMin, f.roomSqmMax]).toEqual([null, null]);
  expect(serializeFilters(f)).toBe("rentMax=9000&roomSqmMin=15");
});

// The køn ticks are the panel's own four keys, not the six schema values, so
// the round trip is what keeps a stored søgning matching what it was ticked as.
test("the køn ticks round-trip", () => {
  const query = "gender=woman&gender=other&gender=unknown";
  const f = parseFilters(new URL(`https://x/api/listings?${query}`));
  expect(f.gender).toEqual(["woman", "other", "unknown"]);
  expect(serializeFilters(f)).toBe(query);
});

// "Område ukendt" is a sentinel VALUE on the neighborhood key, so the round
// trip is the whole safety argument: a stored søgning that never carried it
// serializes back byte for byte, and one that does keeps its place in the list.
test("the område-ukendt tick round-trips beside a named område", () => {
  const query = "neighborhood=N%C3%B8rrebro&neighborhood=unknown";
  const f = parseFilters(new URL(`https://x/api/listings?${query}`));
  expect(f.neighborhoods).toEqual(["Nørrebro", "unknown"]);
  expect(serializeFilters(f)).toBe(query);
});

// The unstated tick is a sentinel value on the neighborhood key, and kommune=
// is a different key over a different vocabulary — so ?kommune=unknown is an
// unrecognised kommune, which has always matched nothing. It matters because
// kommune is in AGENT_QUERY_KEYS: a spelling that quietly became the unstated
// tick would be stored in agents and mailed for years.
test("the unstated tick is read on neighborhood=, never on kommune=", () => {
  const areaClause = (query: string) => {
    const params: unknown[] = [];
    const bind = (value: unknown) => `$${params.push(value)}`;
    const where = listingWhere(parseFilters(new URL(`https://x/api/listings?${query}`)), bind);
    return where.find((clause) => clause.includes("l.neighborhood"));
  };
  expect(areaClause("neighborhood=unknown")).toBe("(l.neighborhood IS NULL)");
  expect(areaClause("kommune=unknown")).toBe("(l.neighborhood = $1)");
  expect(areaClause("neighborhood=unknown&neighborhood=N%C3%B8rrebro")).toBe(
    "(l.neighborhood = $1 OR l.neighborhood IS NULL)",
  );
});

// Kilde: an unknown value is dropped rather than reaching the SQL or a stored
// agent, and the known ones round-trip.
test("source= round-trips and drops unknown values", () => {
  const f = parseFilters(new URL("https://x/api/listings?source=heimstaden&source=evil&source=kereby"));
  expect(f.sources).toEqual(["heimstaden", "kereby"]);
  expect(serializeFilters(f)).toBe("source=heimstaden&source=kereby");
});

test("source= filters on l.source", () => {
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere(parseFilters(new URL("https://x/api/listings?source=heimstaden&source=kereby")), bind);
  expect(where).toContain("(l.source IN ($1,$2))");
  expect(params).toEqual(["heimstaden", "kereby"]);
});

// The værelses-ticks are the panel's own six keys and not the raw number in the
// post, so the round trip is what keeps a stored søgning matching what it was
// ticked as.
test("the værelses-ticks round-trip", () => {
  const query = "rooms=2&rooms=5plus&rooms=unknown";
  const f = parseFilters(new URL(`https://x/api/listings?${query}`));
  expect(f.rooms).toEqual(["2", "5plus", "unknown"]);
  expect(serializeFilters(f)).toBe(query);
});

// Ticking a værelsestal is asking for a hel bolig, so the clause carries its
// own record_type gate rather than relying on the panel to AND Lejlighed in: a
// stored søgning or a pasted link is the state where nothing else does it.
test("rooms= excludes room offers on its own", () => {
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where = listingWhere(parseFilters(new URL("https://x/api/listings?rooms=3")), bind);
  expect(where).toContain("l.record_type = 'home_offer'");
});

test("a period ending before the archive begins is empty, not negative", () => {
  const { from, to, bucket } = resolvePeriod({ from: "2020-01-01", to: "2020-12-31" }, SPAN, TODAY);
  expect([from, to]).toEqual(["2020-01-01", "2020-12-31"]);
  expect(bucket).toBe("day");
});

// The empty state offers "uden dette filter: N lejemål" per group, which needs
// two halves to agree: the one that decides a group is set, and the one that
// clears it. Drift between them means a relaxation that changes nothing gets
// offered as a way out — the visitor presses it and the page stays empty.
test("every relax group clears exactly the fields that made it active", () => {
  const set = {
    forms: { forms: ["vaerelse"] },
    neighborhoods: { neighborhoods: ["Nørrebro"] },
    rent: { rentMin: 4000, rentMax: 9000 },
    sqm: { roomSqmMin: 12, roomSqmMax: 40 },
    availableFrom: { availableFrom: "2026-09-01" },
    periods: { periods: ["6to12"] },
    furnishing: { furnishing: ["furnished"] },
    cpr: { cpr: ["allowed"] },
    sources: { sources: ["kereby"] },
    gender: { gender: ["woman"] },
    rooms: { rooms: ["3"] },
    search: { search: "altan" },
    quality: { qualityOnly: true },
  };

  for (const group of RELAX_GROUPS) {
    const active = { ...DEFAULT_FILTERS, ...set[group.key as keyof typeof set] };
    expect(isActive(active, group.key)).toBe(true);
    expect(isActive({ ...active, ...group.clear(active) }, group.key)).toBe(false);
  }
  // Every group the panel can set has an entry, and every entry has a fixture.
  expect(RELAX_GROUPS.map((g) => g.key).sort()).toEqual(Object.keys(set).sort());
});

// Three wire spellings, one fieldset: the panel's Boligform group writes form=
// (record_type × dwelling), shared=1 (which parses to two dwellings) and, from
// an old stored link, type=. They must relax as ONE group — split, the empty
// state offered the same relaxation twice with two different counts, and the
// single control that clears them could deliver at most one of the two.
test("every spelling of the boligform axis relaxes as one group", () => {
  for (const set of [{ forms: ["vaerelse"] }, { dwellings: ["kollektiv", "kollegium"] }, { types: ["room_offer"] }]) {
    const active = { ...DEFAULT_FILTERS, ...set };
    expect(isActive(active, "forms")).toBe(true);
    const group = RELAX_GROUPS.find((g) => g.key === "forms")!;
    expect(isActive({ ...active, ...group.clear(active) }, "forms")).toBe(false);
  }
  expect(RELAX_GROUPS.some((g) => g.key === "dwellings")).toBe(false);
});

// Opening the post on Facebook is the one thing on the site behind a login,
// and /api/listing/:id is public and cached. So the address must never be in
// the JSON at all — a `url` field here would be a copy-and-paste around the
// login — and the page learns only whether the redirect has somewhere to go.
test("the public shape says whether there is a link and never what it is", () => {
  const row = {
    match_count: 1,
    id: "1",
    data: {},
    derived: {},
    source: "facebook",
    manual_status: null,
    contact_chat: false,
    url: "https://www.facebook.com/groups/1/posts/2/",
    author_name: null,
    posted_at: "2026-09-01T00:00:00Z",
    listed_at: null,
    last_posted_at: null,
    text: "",
    copies: 1,
    live_copies: 1,
    images: [],
  };
  expect(shape(row)).not.toHaveProperty("url");
  expect(shape(row).link).toBe(true);
  // A scraped post with no address, and a landlord's listing, both have
  // nothing to redirect to.
  expect(shape({ ...row, url: "" }).link).toBe(false);
  expect(shape({ ...row, source: "manual", url: "/opslag/m1" }).link).toBe(false);
});
