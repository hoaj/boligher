import { expect, test } from "bun:test";
import { DEFAULT_FILTERS, parseFilters, serializeFilters } from "./query";

const parse = (qs: string) => parseFilters(new URL(`https://x/api/listings?${qs}`));

/**
 * An agent stores the wire string and the digest job re-parses it every night,
 * so serialize must stay the exact inverse of parse for the matching fields —
 * a key that survives one direction only silently changes what every stored
 * agent matches.
 */
test("matching filters round-trip through the wire format", () => {
  const qs = "form=vaerelse&neighborhood=Norrebro&furnishing=furnished&leaseTerm=open_ended&leaseTerm=fixed_term&rentMax=8000";
  expect(serializeFilters(parse(qs))).toBe(serializeFilters(parse(serializeFilters(parse(qs)))));
  expect(parse(qs).leaseTerm).toEqual(["open_ended", "fixed_term"]);
  expect(new URLSearchParams(serializeFilters(parse(qs))).getAll("leaseTerm")).toEqual([
    "open_ended",
    "fixed_term",
  ]);
});

test("an untouched panel serializes to the empty string", () => {
  expect(serializeFilters(DEFAULT_FILTERS)).toBe("");
  expect(parse("").leaseTerm).toEqual([]);
});
