import { expect, test } from "bun:test";

// manual-listings.ts pulls in the pool, which exits the process without a
// DATABASE_URL. Nothing under test here touches Postgres.
process.env.DATABASE_URL ??= "postgresql://unused/unused";
const { deriveManual, draftShape, validateManualPayload } = await import("./manual-listings");
const { listingSchema } = await import("./schema");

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

/**
 * The half of the paste button that can be wrong without anyone noticing: the
 * model's reading is legal in the schema and unrepresentable in the form. A
 * prefilled row the landlord cannot complete is an error with no exit.
 */
test("a draft drops what the form cannot express", () => {
  const read = listingSchema.parse({
    record_type: "room_offer",
    neighborhood: "Valby",
    neighborhood_raw: "Valby",
    room_sqm: 14,
    home_sqm: null,
    rooms: null,
    rent: { dkk: 5500, period_total_dkk: null, couple_dkk: null, covers: "room" },
    monthly_extras: [{ label: "internet", dkk: 60 }, { label: "el", dkk: null }],
    deposit: { dkk: 11000, months: 2 },
    prepaid_rent_months: 3,
    prepaid_rent_dkk: 5500,
    available_from: "2026-10-01",
    application_deadline: null,
    tenancy: { term: "open_ended", min_stay_months: null, max_stay_months: null, end_date: null },
    seeking_gender: "any",
    age_range: null,
    restrictions: ["pets_welcome"],
    shared_dinners_per_week: null,
    furnishing: "unknown",
    cpr_registration: "unknown",
    contact_email: null,
    contact_phone: null,
    contact_method: "unknown",
    title: "Lyst værelse i Valby med altan",
    warnings: [],
  });
  const draft = draftShape(read, "Værelse i Valby, 14 kvm. El efter forbrug. Ubegrænset internet.");

  // An unpriced extra has no home in the form.
  expect(draft.monthly_extras).toEqual([{ label: "internet", dkk: 60 }]);
  // Måneder XOR kroner: the kroner survive, both halves would be an error.
  expect(draft.deposit).toEqual({ dkk: 11000, months: null });
  expect(draft.prepaid_rent_months).toBe(null);
  // "ubegrænset internet" is the wifi. The claim is unbacked, so the radio asks.
  expect(draft.tenancy.term).toBe("unknown");
  // A rule about an animal nobody mentioned is not the landlord's rule.
  expect(draft.restrictions).toEqual([]);
  expect(draft.text).toContain("Valby");
});

test("a rule and its opposite are refused at the door", () => {
  const v = validateManualPayload({ ...base, restrictions: ["no_pets", "pets_welcome"] });
  expect(v.ok).toBe(false);
});

test("anneks is a boligtype a landlord may pick", () => {
  const v = validateManualPayload({ ...base, record_type: "home_offer", dwelling: "anneks", home_sqm: 42, rooms: 2 });
  expect(v.ok).toBe(true);
});

/**
 * "Ingen krav, kun kontakt": record_type and one contact are the whole
 * contract. Everything unstated is the same silence a scraped post the model
 * could not read carries — and such a post is in scope and on the list.
 */
test("record_type plus a contact is a complete payload", () => {
  const v = validateManualPayload({ record_type: "room_offer", contact_email: "a@b.dk" });
  expect(v.ok).toBe(true);
  if (!v.ok) return;
  // No stated title: composed from what exists, which here is only the kind.
  expect(v.value.data.title).toBe("Værelse");
  const d = deriveManual(v.value);
  expect(d.in_scope).toBe(1);
  expect(d.dwelling).toBe("unknown");
  expect(d.kommune).toBe(null);
  expect(d.rent_all_in_dkk).toBe(null);
});

test("no contact is the one refusal that stays", () => {
  const v = validateManualPayload({ record_type: "room_offer" });
  expect(v.ok).toBe(false);
  if (v.ok) return;
  expect(v.errors.contact).toBeDefined();
});

test("a stated rent still has to be plausible", () => {
  const v = validateManualPayload({ record_type: "room_offer", contact_email: "a@b.dk", rent_dkk: 200 });
  expect(v.ok).toBe(false);
  if (v.ok) return;
  expect(v.errors.rent_dkk).toBeDefined();
});

test("a fixed term without an end date is not a value", () => {
  const v = validateManualPayload({ record_type: "room_offer", contact_email: "a@b.dk", tenancy_term: "fixed_term" });
  expect(v.ok).toBe(false);
  if (v.ok) return;
  expect(v.errors.tenancy_end_date).toBeDefined();
});

test("a shouted title is repaired from the facts, not refused", () => {
  const v = validateManualPayload({
    record_type: "room_offer",
    contact_email: "a@b.dk",
    title: "KÆMPE VÆRELSE LIGE NU",
    neighborhood: "Valby",
    room_sqm: 14,
  });
  expect(v.ok).toBe(true);
  if (!v.ok) return;
  expect(v.value.data.title).toBe("Værelse på 14 kvm i Valby");
});

test("a stated neighborhood must still be on the metro list", () => {
  const v = validateManualPayload({ record_type: "room_offer", contact_email: "a@b.dk", neighborhood: "Aarhus" });
  expect(v.ok).toBe(false);
  if (v.ok) return;
  expect(v.errors.neighborhood).toBeDefined();
});
