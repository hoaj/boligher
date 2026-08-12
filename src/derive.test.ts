import { expect, test } from "bun:test";
import { dwellingFor } from "./derive";
import type { ExtractedListing } from "./schema";

/**
 * Only the dwelling classifier, and only the shell cases: a flat named inside a
 * house used to come out as "Hus", because the subject rule for hus runs before
 * the one for lejlighed. The corpus is the real calibration (86 of 87 by hand,
 * see DWELLING_RULES) — these pin the edge that reading the rules does not
 * make obvious, namely that a room does *not* dissolve its shell.
 */
const of = (title: string, text = "") =>
  dwellingFor({ title } as ExtractedListing, text);

test("a flat inside a house is a flat", () => {
  expect(of("", "Lys lejlighed i en villa på Amager udlejes til én person.")).toBe("lejlighed");
  expect(of("", "Bright renovated apartment in a villa on Amager.")).toBe("lejlighed");
  expect(of("", "Villa-lejlighed udlejes i Hellerup.")).toBe("lejlighed");
  expect(of("", "Vores nybyggede lejlighed i Hannemanns Hus ved Ørestad.")).toBe("lejlighed");
});

test("a room inside a house is still in a house", () => {
  expect(of("", "Værelse i en villa i Gentofte udlejes til studerende.")).toBe("hus");
  expect(of("", "Jeg udlejer et værelse i mit hus i Valby.")).toBe("hus");
});

test("a house is a house", () => {
  expect(of("", "Vi udlejer vores hus i Brønshøj med have og carport.")).toBe("hus");
  expect(of("", "Rækkehus i Vestamager udlejes fra 1. september.")).toBe("hus");
});
