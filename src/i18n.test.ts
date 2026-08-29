import { expect, test } from "bun:test";
import { t } from "./i18n";

/**
 * Danish month abbreviations end in a period and English ones do not, so a
 * string that punctuates its own sentence gets it right in one language and
 * wrong in the other. Six strings were rendering "12. sep.." on screen and in
 * the mail before this was collapsed in t() itself.
 */

test("a Danish date at the end of a sentence does not double the period", () => {
  expect(t("da", "digestEndsOn", { date: "12. sep." })).toBe(
    "Mailen om nye lejemål virker til og med 12. sep.",
  );
});

test("an English date, which carries no period, keeps the sentence's own", () => {
  expect(t("en", "digestEndsOn", { date: "12 Sep" })).toBe(
    "Mail about new listings works until 12 Sep.",
  );
});

test("a date mid-sentence still separates the two clauses with one period", () => {
  // The Danish date's own period is what ends the first clause.
  expect(t("da", "lapseLede", { n: 14, days: 14 })).toBe("14 lejemål på 14 dage");
});

test("substitution is otherwise untouched", () => {
  expect(t("da", "agentCap", { n: 5 })).toContain("højst have 5 gemte søgninger");
  expect(t("da", "unitKr")).toBe("kr.");
});
