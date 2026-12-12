import { expect, test } from "bun:test";

// notify.ts pulls in the pool, which exits the process without a DATABASE_URL.
// preheaderText touches neither the database nor Resend, so a dummy URL keeps
// this a unit test.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { preheaderText, buildDigest } = await import("./notify");
const { parseFilters } = await import("../web/query");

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

/**
 * Where the mail sends people. The button used to open the front page with the
 * agent's filters re-applied, which is a second search for a lejemål the mail
 * had already picked out — so every press now lands on an opslag, and the one
 * search address left is the overflow footnote past twenty rows.
 */
const agent = {
  id: "ag1",
  name: "Værelse i Nørrebro",
  query: "forms=vaerelse&neighborhood=N%C3%B8rrebro",
  unsubscribe_token: "tok",
  email: "a@b.dk",
  lang: "da" as const,
};
const filters = parseFilters(new URL(`http://x/?${agent.query}`));
const listing = (id: string) => ({ id, derived: { title: `Værelse ${id}`, rent_all_in_dkk: 6500 } });
/** The front page with the filters on it — the address that may not appear. */
const FRONT = "https://boligher.dk/?";

test("one listing: the button is the opslag, and no link goes to the front page", () => {
  const mail = buildDigest(agent, filters, [listing("a1")]);
  expect(mail.html).toContain('href="https://boligher.dk/opslag/a1?fra=mail"');
  expect(mail.html).not.toContain(FRONT);
  expect(mail.text).toContain("Se lejemålet: https://boligher.dk/opslag/a1?fra=mail");
  expect(mail.text).not.toContain(FRONT);
});

test("several listings: no button, and every row carries its own link", () => {
  const mail = buildDigest(agent, filters, ["a1", "a2", "a3"].map(listing));
  expect(mail.html).not.toContain(FRONT);
  expect(mail.text).not.toContain(FRONT);
  // Three rows, each with the title, the photo and the action line on the same
  // href — nine, and a tenth would be the button that must not be there.
  expect(mail.html.match(/https:\/\/boligher\.dk\/opslag\//g)).toHaveLength(9);
  expect(mail.html.match(/Se lejemålet &rarr;/g)).toHaveLength(3);
});

test("past twenty rows the overflow line is the one search address, in both parts", () => {
  const many = Array.from({ length: 24 }, (_, i) => listing(`a${i}`));
  const mail = buildDigest(agent, filters, many);
  const searchUrl = `https://boligher.dk/?${agent.query}`;
  expect(mail.html.match(/https:\/\/boligher\.dk\/\?/g)).toHaveLength(1);
  expect(mail.html).toContain("…og 4 mere");
  expect(mail.text).toContain(`…og 4 mere: ${searchUrl}`);
});

test("the English mail opens the listing too", () => {
  const mail = buildDigest({ ...agent, lang: "en" }, filters, [listing("a1")]);
  expect(mail.text).toContain("See the listing: https://boligher.dk/opslag/a1?fra=mail");
  expect(mail.html).not.toContain(FRONT);
});
