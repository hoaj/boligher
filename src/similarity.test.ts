import { describe as group, expect, test } from "bun:test";
import { normalizeText } from "./dedup";
import {
  AUTHOR_SIMILARITY_THRESHOLD,
  containedRewrite,
  jaccard,
  numericFingerprint,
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
