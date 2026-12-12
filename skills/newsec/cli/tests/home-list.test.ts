// `home list` maps Newsec's list to homes; invented values only.
import { expect, test } from "bun:test";
import homeList from "../src/commands/home-list";

const home = (id: string, availableFrom: string | null) => ({
  id,
  title: null,
  description: null,
  propertyCardString: "Lejlighed ▪︎ 80 m²",
  size: 80,
  rooms: 3,
  rent: 10000,
  availableFrom,
  featuredImage: null,
  transactionStatus: "AVAILABLE",
  address: { address: "Testvej 1", city: "Testby", zipCode: "1000", location: null },
  infoSections: [],
});

test("availableFrom is the date the site shows: the UTC date of the API's timestamp", async () => {
  const results = [
    home("late", "2999-12-31T23:00:00.000+00:00"),
    home("summer", "2999-03-31T22:00:00.000+00:00"),
    home("midnight", "2999-12-14T00:00:00.000+00:00"),
    home("past", "2000-01-01T23:00:00.000+00:00"),
    home("none", null),
  ];
  const call = (async () => ({ total: results.length, results })) as any;
  const out = (await homeList.run({}, { call, session: { ids: {} }, note: () => {} })) as any;
  expect(Object.fromEntries(out.homes.map((h: any) => [h.id, h.availableFrom]))).toEqual({
    late: "2999-12-31",
    summer: "2999-03-31",
    midnight: "2999-12-14",
    past: null,
    none: null,
  });
});
