import { describe, expect, test } from "bun:test";
import { addressQuery, breaksFor, kvarterLocator, MIN_QUARTER, percentile, rentMap, type Geo, type MapRow } from "./lejekort";

// Two squares side by side, a gap of two map points between them, and one bydel around both.
const geo: Geo = {
  w: 880,
  h: 640,
  proj: { x0: 12, y1: 56, C: 1, s: 1000, ox: 0, oy: 0 },
  ctx: [],
  l2: [{ id: "Nørrebro", name: "Nørrebro", d: "M0 0L102 0L102 50L0 50Z", c: [50, 25], bb: [0, 0, 102, 50] }],
  l3: [
    { id: "Vest", name: "Vest", d: "M0 0L50 0L50 50L0 50Z", c: [25, 25], parent: "Nørrebro" },
    { id: "Øst", name: "Øst", d: "M52 0L102 0L102 50L52 50Z", c: [77, 25], parent: "Nørrebro" },
  ],
};
// The point (x, y) in the test projection: lon = 12 + x/1000, lat = 56 - y/1000.
const at = (x: number, y: number): [number, number] => [56 - y / 1000, 12 + x / 1000];

describe("addressQuery", () => {
  test("street and number, with the postcode when it is there", () => {
    expect(addressQuery("Jagtvej 120, 2200 København N", "København")).toBe("Jagtvej 120, 2200, København, Danmark");
    expect(addressQuery("Gammel Kongevej 5", "Frederiksberg")).toBe("Gammel Kongevej 5, Frederiksberg, Danmark");
  });
  test("no street, a floor, or outside the city is no address", () => {
    expect(addressQuery("Nørrebro", "København")).toBeNull();
    expect(addressQuery("3. tv", "København")).toBeNull();
    expect(addressQuery("Hovedgaden 4", "Ballerup")).toBeNull();
    expect(addressQuery("Amager 2 vær", "København")).toBeNull();
    expect(addressQuery("Nordvest nær 4 minutter fra metro", "København")).toBeNull();
  });
  test("St. in a street name is the street, not a floor", () => {
    expect(addressQuery("St. Kongensgade 40", "København")).toBe("St. Kongensgade 40, København, Danmark");
    expect(addressQuery(null, "København")).toBeNull();
  });
});

describe("kvarterLocator", () => {
  const locate = kvarterLocator(geo);
  test("inside a kvarter", () => {
    expect(locate(10, 10)).toBe("Vest");
    expect(locate(90, 40)).toBe("Øst");
  });
  test("a street between two kvarterer goes to the nearest", () => {
    expect(locate(50.6, 20)).toBe("Vest");
    expect(locate(51.6, 20)).toBe("Øst");
  });
  test("far outside is nowhere", () => {
    expect(locate(300, 300)).toBeNull();
  });
});

test("percentile interpolates like percentile_cont", () => {
  expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
  expect(percentile([10, 20, 30, 40, 50], 0.25)).toBe(20);
});

test("breaksFor gives four steps, from the areas when there are enough", () => {
  expect(breaksFor([100, 110, 120, 130, 140, 150, 160, 170, 180, 190], [])).toEqual([120, 140, 150, 170]);
  expect(breaksFor([300], [100, 200, 300, 400, 500])).toEqual([200, 270, 330, 400]);
  expect(breaksFor([], [1, 2])).toEqual([]);
});

describe("rentMap", () => {
  const row = (over: Partial<MapRow>): MapRow => ({
    quarter: "2026K4",
    record_type: "home_offer",
    dwelling: "lejlighed",
    neighborhood: "Nørrebro",
    kommune: "København",
    rent_per_sqm: 200,
    neighborhood_raw: null,
    ...over,
  });
  // Enough for the quarter to be shown at all.
  const filler = Array.from({ length: MIN_QUARTER }, () => row({ neighborhood: "Valby" }));
  const coords = new Map([
    ["Jagtvej 1, København, Danmark", at(10, 10)],
    ["Jagtvej 2, København, Danmark", at(20, 10)],
  ]);

  test("a quarter under the minimum is left out", () => {
    const map = rentMap([row({ quarter: "2026K2" }), ...filler], coords, geo);
    expect(map.quarters).toEqual(["2026K4"]);
  });

  test("figures by bydel and kvarter, with the addresses behind a kvarter", () => {
    const rents = [100, 200, 300, 400, 500];
    const rows = [
      ...rents.map((r, i) => row({ rent_per_sqm: r, neighborhood_raw: `Jagtvej ${(i % 2) + 1}` })),
      row({ record_type: "room_offer", dwelling: "lejlighed", rent_per_sqm: 900 }),
      ...filler,
    ];
    const map = rentMap(rows, coords, geo);
    const vest = map.kvarterer["2026K4"]!["Vest"]!;
    expect(vest.lejlighed).toEqual({ n: 5, med: 300, lo: 200, hi: 400, a: 2 });
    expect(map.kvarterer["2026K4"]!["Øst"]!.lejlighed.n).toBe(0);
    const nb = map.bydele["2026K4"]!["Nørrebro"]!;
    expect(nb.lejlighed.n).toBe(5);
    expect(nb.vaerelse.n).toBe(1);
    expect(nb.vaerelse.med).toBeNull();
    expect(nb.alle.n).toBe(6);
    expect(map.city["2026K4"]!.alle.n).toBe(6 + MIN_QUARTER);
  });

  test("a kvarter named like its bydel is counted once in each", () => {
    const shared: Geo = { ...geo, l3: [{ ...geo.l3[0]!, id: "Nørrebro" }, geo.l3[1]!] };
    const rows = [
      ...Array.from({ length: 6 }, () => row({ neighborhood_raw: "Jagtvej 1" })),
      ...Array.from({ length: 6 }, () => row({})),
      ...filler,
    ];
    const map = rentMap(rows, coords, shared);
    expect(map.bydele["2026K4"]!["Nørrebro"]!.alle.n).toBe(12);
    expect(map.kvarterer["2026K4"]!["Nørrebro"]!.alle.n).toBe(6);
  });

  test("outside København and Frederiksberg counts nowhere", () => {
    const map = rentMap([row({ kommune: "Gentofte", neighborhood: "Hellerup" }), ...filler], coords, geo);
    expect(map.city["2026K4"]!.alle.n).toBe(MIN_QUARTER);
  });
});
