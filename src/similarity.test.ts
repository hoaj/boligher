import { describe as group, expect, test } from "bun:test";
import { normalizeText } from "./dedup";
import { numericFingerprint, sameByNumbers } from "./similarity";

const nums = (text: string) => numericFingerprint(normalizeText(text));

// The Nordhavn pair (legacy ids 27444365488575178 and 4008980675903296): one
// author posting one flat twice, once in Danish and once in English, 24
// minutes apart. Excerpted down to the lines that carry numbers.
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
  test("a listing translated to English is the same listing", () => {
    expect(sameByNumbers(nums(NORDHAVN_DA), nums(NORDHAVN_EN))).toBe(true);
  });

  // The deposit is 36.500 in the Danish copy and 36,250 in the English one:
  // whoever retyped it fat-fingered a digit. Requiring equality misses the pair.
  test("one retyped number does not break the match", () => {
    expect(nums(NORDHAVN_DA).has("36500")).toBe(true);
    expect(nums(NORDHAVN_EN).has("36250")).toBe(true);
  });

  // The failure mode that matters: an agency posting a dozen different rooms
  // off one template, at one price. Every ad's numbers match every other ad's,
  // so only the size of the fingerprint separates a home from a template.
  test("a short fingerprint identifies a template, not a home", () => {
    const room = (floor: string) =>
      nums(`Room for rent in Zone 1, central Copenhagen. Price 9.000 dkk per month,
            deposit 18.000 dkk, 12 m², ${floor} floor, 2 roommates, 400 meter to metro.`);
    expect(room("3rd").size).toBeLessThan(8);
    expect(sameByNumbers(room("3rd"), room("3rd"))).toBe(false);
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
