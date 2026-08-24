import { expect, test } from "bun:test";

// manual-listings.ts pulls in the pool, which exits the process without a
// DATABASE_URL. Nothing under test here touches Postgres.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { deriveManual, validateManualPayload } = await import("./manual-listings");

const base = {
  record_type: "room_offer",
  dwelling: "lejlighed",
  neighborhood: "Valby",
  room_sqm: 14,
  rent_dkk: 5500,
  available_from: "2026-10-01",
  tenancy_term: "open_ended",
  title: "Lyst værelse i Valby med altan",
  description: "Dejligt værelse tæt på stationen.",
  contact_email: "a@b.dk",
};

/**
 * derive() demotes an unbacked open_ended claim to "unknown" — right for a
 * scraped post, where the claim IS the prose. Here the prose is an optional
 * beskrivelse and the claim is a radio the landlord ticked, so the demotion
 * would print "Ikke oplyst i opslaget" over an explicit answer.
 */
test("a landlord's ubegrænset survives a beskrivelse that never says the word", () => {
  const v = validateManualPayload(base);
  expect(v.ok).toBe(true);
  if (!v.ok) return;
  const d = deriveManual(v.value);
  expect(d.lease_term_resolved).toBe("open_ended");
  // Never null: "Ubegrænset" and "Ikke oplyst i opslaget" must not be able to
  // claim the same row.
  expect(d.stay_min_months).toBe(0);
});

test("a rule and its opposite are refused at the door", () => {
  const v = validateManualPayload({ ...base, restrictions: ["no_pets", "pets_welcome"] });
  expect(v.ok).toBe(false);
});

test("anneks is a boligtype a landlord may pick", () => {
  const v = validateManualPayload({ ...base, record_type: "home_offer", dwelling: "anneks", home_sqm: 42, rooms: 2 });
  expect(v.ok).toBe(true);
});
