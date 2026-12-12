import { describe as group, expect, test } from "bun:test";
import { linksToBlockedDomain } from "./dedup";
import type { FacebookGroupPost } from "./types";

const post = (extra: Partial<FacebookGroupPost>): FacebookGroupPost => ({
  legacyId: "1",
  time: "2026-08-19T10:00:00.000Z",
  text: "Skøn 2-værelses lejlighed udlejes",
  ...extra,
});

group("linksToBlockedDomain", () => {
  test("the link in the body text is caught", () => {
    expect(linksToBlockedDomain(post({ text: "Kontakt udlejer https://boligskift.dk/2100-kobenhavn-o/x" }))).toBe(true);
  });

  // The corpus case that a text-only check missed: 17 of 17 such posts carried
  // the domain in `link`, only 9 in `text`.
  test("the link in the attachment preview is caught, not just the text", () => {
    expect(linksToBlockedDomain(post({ link: "https://boligskift.dk/bolig/123" }))).toBe(true);
    expect(
      linksToBlockedDomain(post({ attachments: [{ large_share_image: { uri: "https://boligskift.dk/img.png" } }] })),
    ).toBe(true);
  });

  test("a bump carrying the original listing underneath is caught", () => {
    expect(
      linksToBlockedDomain(post({ text: "Stadig ledig!", sharedPost: { text: "Se den på boligskift.dk/x" } })),
    ).toBe(true);
  });

  // The rule that keeps the blocklist from being a weapon: a stranger must not
  // be able to delete someone else's honest post by commenting a link on it.
  test("a link in someone else's comment does not block the post", () => {
    expect(
      linksToBlockedDomain(post({ topComments: [{ text: "prøv https://boligskift.dk/x" }] })),
    ).toBe(false);
  });

  // "boligskift" is ordinary Danish for moving house.
  test("the plain Danish word is not the domain", () => {
    expect(linksToBlockedDomain(post({ text: "Vi står over for et boligskift til foråret" }))).toBe(false);
  });

  test("a domain that merely ends the same way is not blocked", () => {
    expect(linksToBlockedDomain(post({ text: "se notboligskift.dk" }))).toBe(false);
    expect(linksToBlockedDomain(post({ text: "se boligskift.dkx" }))).toBe(false);
  });

  test("a subdomain of the blocked domain is blocked", () => {
    expect(linksToBlockedDomain(post({ link: "https://www.boligskift.dk/x" }))).toBe(true);
  });

  test("an ordinary post is untouched", () => {
    expect(linksToBlockedDomain(post({ text: "Værelse i kollektiv på Nørrebro, 4.500 kr." }))).toBe(false);
  });

  test("findroommate.dk, akutbolig.dk and grenesrental.com are blocked", () => {
    expect(linksToBlockedDomain(post({ link: "https://findroommate.dk/bolig/123" }))).toBe(true);
    expect(linksToBlockedDomain(post({ link: "https://akutbolig.dk/bolig/123" }))).toBe(true);
    expect(linksToBlockedDomain(post({ link: "https://grenesrental.com/bolig/123" }))).toBe(true);
  });

  // The four shapes the estate agent's own posts carried in the corpus: a
  // property path, a query string, a search URL, and one on www.
  test("danbolig.dk is blocked in every shape its posts used", () => {
    expect(linksToBlockedDomain(post({ link: "https://danbolig.dk/bolig/koebenhavn/2400/lejlighed/2100001403-210/" }))).toBe(true);
    expect(linksToBlockedDomain(post({ link: "https://www.danbolig.dk/?propertyid=0290000954&brokerid=029" }))).toBe(true);
    expect(linksToBlockedDomain(post({ link: "https://danbolig.dk/soeg/?q=Kastrupvej+50&o=relevant" }))).toBe(true);
    expect(linksToBlockedDomain(post({ text: "Huset er til salg, se danbolig.dk" }))).toBe(true);
  });

  // The mirror of the boligskift case: the agent's name must not eat a post
  // that only happens to contain the letters.
  test("danbolig as a bare word or another domain is not blocked", () => {
    expect(linksToBlockedDomain(post({ text: "Vi fandt den gennem en dansk boligportal" }))).toBe(false);
    expect(linksToBlockedDomain(post({ text: "se mindanbolig.dk" }))).toBe(false);
    expect(linksToBlockedDomain(post({ text: "se danbolig.dkx" }))).toBe(false);
  });

  // The corpus shape: "Se mere og kontakt udlejer her:" and a boliger.io/bolig/
  // link in the body. "boliger" alone is ordinary Danish for homes.
  test("boliger.io is blocked, the word boliger is not", () => {
    expect(
      linksToBlockedDomain(post({ text: "👉 Se mere og kontakt udlejer her:\nhttps://boliger.io/bolig/renoveret-2-vaerelses-lejlighed" })),
    ).toBe(true);
    expect(linksToBlockedDomain(post({ text: "Vi har flere ledige boliger. Io er vores vicevært." }))).toBe(false);
    expect(linksToBlockedDomain(post({ text: "se ledigeboliger.io" }))).toBe(false);
  });

  // The same funnel under a new name, posted by "Billig lejebolig København".
  test("hejmo.dk is blocked", () => {
    expect(
      linksToBlockedDomain(post({ text: "👉 Se mere og kontakt udlejer her:\nhttps://hejmo.dk/bolig/lys-2-vaerelses-lejlighed-i-ishoej" })),
    ).toBe(true);
    expect(linksToBlockedDomain(post({ text: "se nothejmo.dk" }))).toBe(false);
  });

  // The corpus case: a poster whose photos were screenshots of findroommate.dk,
  // with no link and no domain in the body — only Facebook's OCR of the images.
  test("the domain read by OCR off the poster's own photos is caught", () => {
    expect(
      linksToBlockedDomain(post({ attachments: [{ ocrText: "May be an image of text that says 'findroommate → findroommate.dk'" }] })),
    ).toBe(true);
  });
});
