import { expect, test } from "bun:test";

// notify.ts pulls in the pool, which exits the process without a DATABASE_URL.
// preheaderText touches neither the database nor Resend, so a dummy URL keeps
// this a unit test.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { preheaderText } = await import("./notify");

/**
 * The one line that decides whether the mail is opened now or tonight. Its
 * whole point is to say something the subject cannot, so every branch that
 * could quietly turn it back into a repetition — or into "undefined" — is
 * pinned here.
 */
const room = {
  id: "a",
  derived: { title: "Lyst værelse i kollektiv på Nørrebro", rent_all_in_dkk: 6500 },
};

test("the top listing and its rent, which the subject never carries", () => {
  expect(preheaderText([room], "da")).toBe("Lyst værelse i kollektiv på Nørrebro — 6.500 kr.");
});

test("the others are counted, and it is every other listing, not the ones past the row cap", () => {
  const many = [room, ...Array.from({ length: 26 }, (_, i) => ({ id: `b${i}` }))];
  expect(preheaderText(many, "da")).toBe(
    "Lyst værelse i kollektiv på Nørrebro — 6.500 kr. · …og 26 mere",
  );
});

test("no price falls back to the row's own wording, never to a blank", () => {
  expect(preheaderText([{ id: "a", derived: { title: "Værelse på Ryesgade" } }], "da")).toBe(
    "Værelse på Ryesgade — Ingen pris fundet",
  );
});

test("an unreadable title falls back too, so the snippet is never 'undefined'", () => {
  expect(preheaderText([{ id: "a" }], "da")).toBe("Lejemål — Ingen pris fundet");
});

test("English groups its thousands the English way — 6.500 kr. is 6,5 kr. to that reader", () => {
  expect(preheaderText([room, { id: "b" }], "en")).toBe(
    "Lyst værelse i kollektiv på Nørrebro — 6,500 kr. · …and 1 more",
  );
});

test("no listings is an empty line, not a crash — sendDigest is never called with none", () => {
  expect(preheaderText([], "da")).toBe("");
});
