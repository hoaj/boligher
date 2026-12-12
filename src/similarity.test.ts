import { describe as group, expect, test } from "bun:test";
import { normalizeText } from "./dedup";
import {
  AUTHOR_SIMILARITY_THRESHOLD,
  containedRewrite,
  datedFingerprint,
  jaccard,
  numericFingerprint,
  sameByNumbers,
  sameByPhotos,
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

  // At the old 0.75 bar this pair scored 0.64 and only containment merged it.
  // The Vanløse case below lowered the bar to 0.5, so word overlap now carries
  // it on its own; containment is what still reaches the Valby shape, where a
  // draft is reposted with four lines added and scores 0.46.
  test("both same-author gates now agree on the pair", () => {
    const a = wordSet(normalizeText(DRAFT));
    const b = wordSet(normalizeText(REWRITE));
    expect(jaccard(a, b)).toBeGreaterThanOrEqual(AUTHOR_SIMILARITY_THRESHOLD);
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

// The Vanløse case, 2026-08-29: one author cross-posted a flat to four groups,
// retyped the same sentence in a different word order and posted it to the same
// four groups two minutes later. Verbatim from posts 10165888784973653 and
// 10165888791778653 — two cards for two rooms in one flat.
const VANLOSE_FIRST =
  "Lejlighed\nJeg har en 3 værelses lejlighed hvor jeg lejer 2 af værelserne og den ligger i Vanløse ved mermere info skriv endelig";
const VANLOSE_RETYPE =
  "Lejlighed\nJeg har en 3 værelses lejlighed i Vanløse hvor 2 af værelserne er til leje skriv for mere info";

group("clustering gates on the Vanløse pair", () => {
  test("a word-order retype clears the word bar and keeps its fingerprint", () => {
    const a = wordSet(normalizeText(VANLOSE_FIRST));
    const b = wordSet(normalizeText(VANLOSE_RETYPE));
    expect(sameSet(nums(VANLOSE_FIRST), nums(VANLOSE_RETYPE))).toBe(true);
    expect(jaccard(a, b)).toBeGreaterThanOrEqual(AUTHOR_SIMILARITY_THRESHOLD);
    // Neither of the other same-author gates can see this pair: the retype
    // shares no 5-gram past the first line, containment falls short on the
    // reordered words, and two numbers are nowhere near sameByNumbers' floor.
    expect(containedRewrite(a, b)).toBe(false);
    expect(sameByNumbers(nums(VANLOSE_FIRST), nums(VANLOSE_RETYPE))).toBe(false);
  });

  test("the bar stays above the agency band it was measured against", () => {
    // Two of Rent a Room Copenhagen's own ads score 0.467 with an identical
    // fingerprint — the template's phone number and zone carry it, and only
    // the offering differs. Below that line the gate starts hiding real homes.
    expect(AUTHOR_SIMILARITY_THRESHOLD).toBeGreaterThan(0.467);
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

// The Frederiksberg case, 2026-12-12: posts 10166501290923653 and
// 4165728646895164, one flat in Danish and English with the same five photos.
// Excerpted down to the lines that carry numbers.
const FREDERIKSBERG_DA = `Frederiksberg, 1. januar til 30. april. Fra 3. sal kigger du ud over boldbanerne.
  4 måneders fremleje: 1. januar til 30. april 2027. 111 m², 4 værelser, 3. sal.
  18.300 kr./md. inkl. varme, internet og tv. Depositum 36.600 kr.`;

const FREDERIKSBERG_EN = `Frederiksberg, 1 January to 30 April. From the 3rd floor you look out over football fields.
  4-month sublet: 1 January to 30 April 2027. 111 m², 4 rooms, 3rd floor.
  DKK 18,300/month incl. heating, internet & TV. Deposit DKK 36,600.`;

group("sameByPhotos", () => {
  const post = (text: string, ...photos: string[]) => ({
    nums: nums(text),
    dated: datedFingerprint(normalizeText(text)),
    photos: new Set(photos),
  });

  test("a translation with too few numbers merges on its photos", () => {
    expect(sameByNumbers(nums(FREDERIKSBERG_DA), nums(FREDERIKSBERG_EN))).toBe(false);
    expect(
      sameByPhotos(post(FREDERIKSBERG_DA, "a", "b", "c"), post(FREDERIKSBERG_EN, "a", "b", "c")),
    ).toBe(true);
  });

  // The Nordhavn studio let twice: same photos, another rent.
  test("the same photos at another rent stay two offers", () => {
    const other = FREDERIKSBERG_EN.replace("18,300", "16,900");
    expect(sameByPhotos(post(FREDERIKSBERG_DA, "a", "b"), post(other, "a", "b"))).toBe(false);
  });

  test("another period at the same rent stays another offer", () => {
    const may = FREDERIKSBERG_EN.replaceAll("January", "May").replaceAll("April", "August");
    expect(sameByPhotos(post(FREDERIKSBERG_DA, "a", "b"), post(may, "a", "b"))).toBe(false);
  });

  test("Danish and English month names read alike", () => {
    expect(datedFingerprint("1 maj til 31 oktober")).toEqual(datedFingerprint("1 may to 31 october"));
  });

  test("two rooms that state no numbers stay apart", () => {
    const big = post("Stort værelse til leje, skriv for pris", "a", "b", "c");
    const small = post("Lille værelse til leje i samme lejlighed", "a", "b", "c");
    expect(sameByPhotos(big, small)).toBe(false);
  });

  test("a single shared photo can be a picture of the building", () => {
    expect(sameByPhotos(post(FREDERIKSBERG_DA, "a"), post(FREDERIKSBERG_EN, "a"))).toBe(false);
  });

  test("one shared photo out of many is not the same home", () => {
    expect(
      sameByPhotos(post(FREDERIKSBERG_DA, "a", "b", "c"), post(FREDERIKSBERG_EN, "a", "d", "e")),
    ).toBe(false);
  });

  test("posts without photos never match", () => {
    expect(sameByPhotos(post(FREDERIKSBERG_DA), post(FREDERIKSBERG_EN))).toBe(false);
  });
});
