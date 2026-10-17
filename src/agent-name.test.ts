import { expect, test } from "bun:test";

// Same guard query.test.ts carries: agent-name.ts reads parseFilters out of
// query.ts, which pulls in the Postgres client and exits the process when no
// URL is set. Nothing here opens a connection, so any string will do.
process.env.DATABASE_URL ??= "postgresql://unused";
const { parseFilters } = await import("./web/query");
const { displayAgentName, legacyAgentName, shortAgentName, uniqueAgentName } =
  await import("./agent-name");

const f = (query: string) => parseFilters(new URL(`http://x/?${query}`));

test("what and where, and each half alone", () => {
  expect(shortAgentName(f("form=vaerelse&neighborhood=Nørrebro"))).toBe("Værelse i Nørrebro");
  expect(shortAgentName(f("form=lejlighed&kommune=København"))).toBe("Lejlighed i København");
  // No place: the search is the whole city, and the name says so rather than
  // standing as a bare boligform.
  expect(shortAgentName(f("form=vaerelse&rentMax=8000"))).toBe("Værelse i hele byen");
  // No boligform: the place is the name, spelled the way titleInHood does.
  expect(shortAgentName(f("neighborhood=Nørrebro"))).toBe("Lejemål i Nørrebro");
  expect(shortAgentName(f(""))).toBe("Alle lejemål");
});

test("several områder name the first and count the rest as chips", () => {
  expect(shortAgentName(f("form=vaerelse&neighborhood=Nørrebro&neighborhood=Vesterbro")))
    .toBe("Værelse i Nørrebro m.fl.");
});

test("a set of boligformer is named, never dropped to Alle lejemål", () => {
  expect(shortAgentName(f("form=vaerelse&form=lejlighed&neighborhood=Valby"))).toBe("Værelse eller lejlighed i Valby");
  expect(shortAgentName(f("form=vaerelse&form=lejlighed"))).toBe("Værelse eller lejlighed i hele byen");
  expect(shortAgentName(f("form=vaerelse&form=hus&form=anneks"))).toBe("Værelse m.fl. i hele byen");
  // The "En bolig" tile's four, whatever order they arrive in.
  expect(shortAgentName(f("form=hus&form=lejlighed&form=kolonihave&form=anneks"))).toBe("Bolig i hele byen");
  // "Ikke oplyst" is a chip, not a kind.
  expect(shortAgentName(f("form=vaerelse&form=unknown"))).toBe("Værelse i hele byen");
});

test("the panel's shared tick is one word, and a single dwelling its own", () => {
  expect(shortAgentName(f("shared=1&neighborhood=Amager Vest"))).toBe("Kollektiv/kollegie i Amager Vest");
  expect(shortAgentName(f("dwelling=kollegium"))).toBe("Kollegie i hele byen");
});

test("område ukendt is not a place", () => {
  // It is a chip, and a søgning carrying only it really is city-wide.
  expect(shortAgentName(f("form=vaerelse&neighborhood=unknown"))).toBe("Værelse i hele byen");
});

test("a collision reaches for the criterion the twin does not have", () => {
  const filters = f("form=vaerelse&neighborhood=Nørrebro&rentMax=8000");
  expect(uniqueAgentName(filters, new Set())).toBe("Værelse i Nørrebro");
  expect(uniqueAgentName(filters, new Set(["Værelse i Nørrebro"])))
    .toBe("Værelse i Nørrebro, maks. 8.000 kr.");
  // Nothing left to say them apart with: a number, not a longer sentence.
  const bare = f("form=vaerelse&neighborhood=Nørrebro");
  expect(uniqueAgentName(bare, new Set(["Værelse i Nørrebro"]))).toBe("Værelse i Nørrebro 2");
  expect(uniqueAgentName(bare, new Set(["Værelse i Nørrebro", "Værelse i Nørrebro 2"])))
    .toBe("Værelse i Nørrebro 3");
});

test("the extra criterion is spelled as its chip, so the row never prints it twice", () => {
  const query = "form=vaerelse&neighborhood=Nørrebro&period=6to12";
  const name = uniqueAgentName(f(query), new Set(["Værelse i Nørrebro"]));
  expect(name).toBe("Værelse i Nørrebro, 6-12 mdr.");
  // What index.html's criteriaChips() writes for the same key.
  expect(name.toLowerCase()).toContain("6-12 mdr.");
});

test("a name the old generator wrote is re-derived; anything else is kept", () => {
  const query = "form=vaerelse&neighborhood=Nørrebro&rentMax=8000";
  const legacy = legacyAgentName(f(query));
  expect(legacy).toBe("værelse, Nørrebro, maks. 8.000 kr.");
  expect(displayAgentName(legacy, query)).toBe("Værelse i Nørrebro");
  expect(displayAgentName("Til Sofie", query)).toBe("Til Sofie");
  expect(displayAgentName("Værelse i Nørrebro", query)).toBe("Værelse i Nørrebro");
  // The suffixed form is stored, not derived, so it must survive a round trip.
  expect(displayAgentName("Værelse i Nørrebro 2", query)).toBe("Værelse i Nørrebro 2");
});

test("a legacy name past the column's 120 is recognised at the length it was stored", () => {
  const query = "form=vaerelse&neighborhood=Nørrebro&neighborhood=Vesterbro&neighborhood=Østerbro"
    + "&rentMax=8000&roomSqmMin=15&period=6to12&furnishing=furnished&cpr=allowed&rooms=2";
  const stored = legacyAgentName(f(query)).slice(0, 120);
  expect(stored.length).toBe(120);
  expect(displayAgentName(stored, query)).toBe("Værelse i Nørrebro m.fl.");
});
