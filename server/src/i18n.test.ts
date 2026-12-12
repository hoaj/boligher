import { expect, test } from "bun:test";
import { t } from "./i18n";

/**
 * Danish month abbreviations end in a period and English ones do not, so a
 * string that punctuates its own sentence gets it right in one language and
 * wrong in the other. t() collapses the doubled period itself. The strings
 * that used to exercise it — the trial's digest footer and lapse mail — went
 * with the trial on 2026-09-02; the collapse stays in t() for the next one,
 * and this file keeps the plain substitution honest.
 */

test("substitution is untouched", () => {
  expect(t("da", "agentCap", { n: 5 })).toContain("højst have 5 gemte søgninger");
  expect(t("da", "unitKr")).toBe("kr.");
  expect(t("en", "digestAvailable", { date: "12 Sep" })).toBe("available 12 Sep");
});

test("the teaser's refusal exists in both languages", () => {
  expect(t("da", "agentMailNeedsSub")).toBe("Mail om nye lejemål kræver et abonnement");
  expect(t("en", "agentMailNeedsSub")).toBe("Mail about new listings needs a subscription");
});
