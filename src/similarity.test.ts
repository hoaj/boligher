import { describe as group, expect, test } from "bun:test";
import { normalizeText } from "./dedup";
import {
  AUTHOR_SIMILARITY_THRESHOLD,
  containedRewrite,
  jaccard,
  numericFingerprint,
  sameByNumbers,
  sameSet,
  stripNumericDates,
  wordSet,
} from "./similarity";

// The Vesterbro case, 2026-08-21: one author, a 7-word draft and an 11-word
// rewrite five minutes apart, shown as two cards. Both same-author gates
// failed — word Jaccard 0.64 on the added lines, and the numeric date
// "1/9-2026" normalized into a junk number that broke fingerprint equality.
const DRAFT = "Rent 5250 \nDeposit 15.750 \nVesterbro \nCpr available";
const REWRITE =
  "Rent 5250 dkk \nDeposit 15.750 dkk \nCpr available \nVesterbro \nAvailable 1/9-2026 \nLong term";

const nums = (raw: string) => numericFingerprint(normalizeText(stripNumericDates(raw)));

group("stripNumericDates", () => {
  test("numeric dates are removed, with and without a year", () => {
    expect(stripNumericDates("ledig 1/9-2026 og frem")).not.toContain("2026");
    expect(stripNumericDates("indflytning 01.09.26")).not.toContain("09");
    expect(stripNumericDates("fra 1/9")).not.toContain("9");
  });

  test("a thousands separator is not a date", () => {
    expect(stripNumericDates("Deposit 15.750 dkk")).toContain("15.750");
    expect(stripNumericDates("depositum 45.000 kr")).toContain("45.000");
  });

  test("a bare rent or year is untouched", () => {
    expect(stripNumericDates("5250 kr, bygget 1936")).toBe("5250 kr, bygget 1936");
  });
});

group("clustering gates on the Vesterbro pair", () => {
  test("the date no longer breaks fingerprint equality", () => {
    expect(sameSet(nums(DRAFT), nums(REWRITE))).toBe(true);
  });

  test("word Jaccard alone still fails — containment is what merges the pair", () => {
    const a = wordSet(normalizeText(DRAFT));
    const b = wordSet(normalizeText(REWRITE));
    expect(jaccard(a, b)).toBeLessThan(AUTHOR_SIMILARITY_THRESHOLD);
    expect(containedRewrite(a, b)).toBe(true);
  });

  test("a second room at the same rent keeps its own cluster: the stated size differs", () => {
    // Words contain, but the fingerprint gate the caller applies must fail.
    const roomA = "Værelse i Vesterbro, 5000 kr, skriv PB";
    const roomB = "Stort værelse i Vesterbro, 5000 kr, 16 m2, skriv PB";
    expect(sameSet(nums(roomA), nums(roomB))).toBe(false);
  });

  test("a tiny post is never contained in a longer one", () => {
    const a = wordSet(normalizeText("Værelse Vesterbro 5000"));
    const b = wordSet(normalizeText("Lyst værelse i hjertet af Vesterbro, 5000 kr om måneden"));
    expect(containedRewrite(a, b)).toBe(false);
  });
});

// The Nordhavn case, 2026-08-23: one author, one flat, posted in Danish and
// again in English 24 minutes later. Word Jaccard 0.07, shingle Jaccard 0.00 —
// no bucket ever held both, so no word rule could have fired. Excerpted down
// to the lines that carry numbers.
const NORDHAVN_DA = `Nybygget 96 m² / 3-værelses lejlighed, 3. sal. Privat altan på 5 m².
  Kun ca. 50 meter til vandet, ca. 250 meter til Nordhavn Metrostation.
  Husleje: 18.250 kr. pr. måned. Forbrug: 1.200 kr. pr. måned.
  Depositum: 36.500 kr. Forudbetalt leje: 18.250 kr. Parkering: 1.469 kr. pr. måned.
  Fremvisninger kan finde sted fra 29. august.`;

const NORDHAVN_EN = `Newly built 96 m² / 3-room apartment, 3rd floor. Private 5 m² balcony.
  Only approx. 50 metres to the waterfront, approx. 250 metres to Nordhavn Metro Station.
  Rent: DKK 18,250 per month. Utilities: DKK 1,200 per month.
  Deposit: DKK 36,250. Prepaid rent: DKK 18,250. Parking: DKK 1,469 per month.
  Viewings are available from 29 August.`;

group("sameByNumbers", () => {
  test("a listing translated to English is still the same listing", () => {
    const da = wordSet(normalizeText(NORDHAVN_DA));
    const en = wordSet(normalizeText(NORDHAVN_EN));
    expect(jaccard(da, en)).toBeLessThan(AUTHOR_SIMILARITY_THRESHOLD);
    expect(containedRewrite(da, en)).toBe(false);
    expect(sameByNumbers(nums(NORDHAVN_DA), nums(NORDHAVN_EN))).toBe(true);
  });

  // Whoever retyped the ad wrote the deposit as 36.500 in Danish and 36.250 in
  // English, so sameSet() — the gate the rules above use — cannot be reused.
  test("one retyped number does not break the match", () => {
    expect(sameSet(nums(NORDHAVN_DA), nums(NORDHAVN_EN))).toBe(false);
  });

  // The failure mode that matters: an agency posting a dozen different rooms
  // off one template at one price. Every ad's numbers match every other ad's,
  // so only the size of the fingerprint separates a home from a template.
  test("a short fingerprint identifies a template, not a home", () => {
    const room = nums(`Room for rent in Zone 1, central Copenhagen. Price 9.000 dkk per
      month, deposit 18.000 dkk, 12 m², 3rd floor, 2 roommates, 400 meter to metro.`);
    expect(room.size).toBeLessThan(8);
    expect(sameByNumbers(room, room)).toBe(false);
  });

  test("two different homes by one author stay apart", () => {
    const other = nums(`Nybygget 74 m² / 2-værelses lejlighed, 5. sal. Altan på 7 m².
      Kun ca. 900 meter til vandet, ca. 300 meter til metroen.
      Husleje: 14.900 kr. pr. måned. Forbrug: 900 kr. pr. måned.
      Depositum: 29.800 kr. Forudbetalt leje: 14.900 kr. Parkering: 1.100 kr. pr. måned.`);
    expect(other.size).toBeGreaterThanOrEqual(8);
    expect(sameByNumbers(nums(NORDHAVN_DA), other)).toBe(false);
  });
});
