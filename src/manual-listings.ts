import { generateObject } from "ai";
import { newId, type AuthUser } from "./auth";
import { sql } from "./db/pg";
import { METRO, derive, normalizeTitle, repairContact, repairNeighborhood, repairRestrictions, titleFor, type Derived, type Dwelling } from "./derive";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt";
import { describe } from "./runner";
import { SCHEMA_VERSION, listingSchema, type ExtractedListing, type Neighborhood } from "./schema";
import { textHash } from "./store";
import { iso } from "./web/query";

/**
 * Landlord-authored listings ("udlejer-opslag"). They share posts/listings
 * with the scraped corpus — one card pipeline, one detail page — and differ
 * only in source='manual' plus a moderation row in user_listings. The payload
 * is a structured Danish form, not free text, so validation here builds a
 * COMPLETE ExtractedListing: every field the model would have answered gets
 * the schema's null/sentinel/[], and nothing downstream can tell the two
 * sources apart.
 */

/** A lid on abuse, not a product limit — the agents cap's sibling. */
export const MANUAL_CAP = 10;

/** The boligtyper the form offers; kolonihave is deliberately not lettable here. */
const DWELLINGS = new Set<Dwelling>(["lejlighed", "hus", "anneks", "kollektiv", "kollegium"]);

// listingSchema's enums, read from the schema itself so they cannot desync.
// listingSchema.parse() at the end enforces them at runtime; these sets exist
// to produce field-level Danish errors first.
const FURNISHINGS = new Set<string>(listingSchema.shape.furnishing.options);
const CPR_REGISTRATIONS = new Set<string>(listingSchema.shape.cpr_registration.options);
const GENDERS = new Set<string>(listingSchema.shape.seeking_gender.options);
const RESTRICTIONS = new Set<string>(listingSchema.shape.restrictions.element.options);

const RENT_MIN = 500;
const RENT_MAX = 150_000;
const EXTRAS_MAX = 4;
// A lid, not a product rule: the description goes to the spam-check model,
// and an unbounded text would be an unbounded token bill.
// Exported because /api/mine/udkast caps the pasted text on the same number —
// a text this route reads is one the listing could hold, and two constants with
// a comment promising they agree is the drift the comment predicts.
export const DESCRIPTION_MAX = 10_000;
// Sanity lids on free numeric fields; the form never legitimately exceeds them.
const SQM_MAX = 2_000;
const EXTRA_DKK_MAX = 100_000;

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** Forms post JSON, but a numeric string from a text input must not 422. */
const asNumber = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const isIsoDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

/**
 * RFC 5321's maximum. The bound belongs in the predicate, not at its call
 * sites: without it a megabyte with one "@" in it IS a mail address to every
 * caller — it reaches a rate-limit key on the unauthenticated credential
 * routes, and `listings.data` from the landlord form. No real address is
 * anywhere near it.
 *
 * Exported because /api/auth/login brakes BEFORE it validates, so it has to
 * cut the string itself — and a second 254 with a comment promising it agrees
 * is the drift the comment predicts.
 */
export const EMAIL_MAX = 254;

/** Syntactic checks only — the ad's contact details are the landlord's claim.
 * Exported: server.ts gates signup and reset on the same definition of "looks
 * like a mail address", where the verification mail is the real proof. */
export const looksLikeEmail = (value: string) =>
  value.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const looksLikePhone = (value: string) => /^\+?[\d\s\-()]{6,24}$/.test(value);

export interface ManualListing {
  data: ExtractedListing;
  /** posts.text — the free-text description the detail page prints. */
  description: string;
  /** null = the landlord did not say — the same silence as an unread post. */
  dwelling: Dwelling | null;
  /**
   * "Skriv til mig gennem boligher." Lands on user_listings, never in `data`:
   * it is a preference of the account that owns the listing, not something a
   * post can state, so the model is never asked about it and a scraped row can
   * never carry it.
   */
  contactChat: boolean;
}

export type ValidationResult =
  | { ok: true; value: ManualListing }
  | { ok: false; errors: Record<string, string> };

/**
 * Payload → complete ExtractedListing, or per-field Danish errors keyed on the
 * payload field names. Everything the form does not ask for gets the schema's
 * null/sentinel/[] so a manual row is indistinguishable from an extracted one.
 */
export function validateManualPayload(payload: Record<string, unknown>): ValidationResult {
  const errors: Record<string, string> = {};

  const recordType =
    payload.record_type === "room_offer" || payload.record_type === "home_offer"
      ? payload.record_type
      : null;
  if (!recordType) errors.record_type = "Vælg, om du udlejer et værelse eller en hel bolig";

  // The two hard requirements are record_type and a contact; everything below
  // is optional, and a missing value means "not stated" — the same null/unknown
  // a scraped post the model could not read carries. A PRESENT value still has
  // to make sense, so the bounds and enum checks stay.
  let dwelling: Dwelling | null = null;
  if (payload.dwelling != null && payload.dwelling !== "") {
    if (typeof payload.dwelling === "string" && DWELLINGS.has(payload.dwelling as Dwelling)) {
      dwelling = payload.dwelling as Dwelling;
    } else {
      errors.dwelling = "Vælg en boligtype";
    }
  }

  // METRO only when stated: a neighborhood off the metro list derives
  // in_scope=0 and the listing would be invisible — better to refuse than to
  // publish into a void. An unstated one is fine: the listing is in the
  // UNFILTERED list and the text search, and the place filter's "Område
  // ukendt" tick reaches it — but nobody ticking a named område does, which is
  // nearly every searcher. Its own tjekliste names the cost before publishing.
  let neighborhood: Neighborhood | null = null;
  if (payload.neighborhood != null && payload.neighborhood !== "") {
    if (typeof payload.neighborhood === "string" && METRO.has(payload.neighborhood as Neighborhood)) {
      neighborhood = payload.neighborhood as Neighborhood;
    } else {
      errors.neighborhood = "Vælg et område — boligher dækker Storkøbenhavn";
    }
  }

  const neighborhoodRaw = asString(payload.neighborhood_raw)?.slice(0, 120) ?? null;

  const sqm = (key: "room_sqm" | "home_sqm"): number | null => {
    const value = payload[key];
    if (value == null || value === "") return null;
    const n = asNumber(value);
    if (n === null || n <= 0 || n > SQM_MAX) {
      errors[key] = "Det ligner ikke en størrelse i kvm";
      return null;
    }
    return n;
  };
  const roomSqm = sqm("room_sqm");
  const homeSqm = sqm("home_sqm");

  let rentDkk: number | null = null;
  if (payload.rent_dkk != null && payload.rent_dkk !== "") {
    const n = asNumber(payload.rent_dkk);
    if (n === null || n < RENT_MIN || n > RENT_MAX) {
      errors.rent_dkk = "Angiv en månedlig husleje mellem 500 og 150.000 kr.";
    } else {
      rentDkk = n;
    }
  }

  const extras: ExtractedListing["monthly_extras"] = [];
  if (payload.monthly_extras != null) {
    if (!Array.isArray(payload.monthly_extras) || payload.monthly_extras.length > EXTRAS_MAX) {
      errors.monthly_extras = `Højst ${EXTRAS_MAX} faste udgifter`;
    } else {
      for (const row of payload.monthly_extras) {
        const record = row && typeof row === "object" ? (row as Record<string, unknown>) : null;
        const label = record ? asString(record.label) : null;
        const dkk = record ? asNumber(record.dkk) : null;
        if (!label || dkk === null || dkk < 0 || dkk > EXTRA_DKK_MAX) {
          errors.monthly_extras = "Hver fast udgift skal have en beskrivelse og et beløb i kroner";
          break;
        }
        extras.push({ label: label.slice(0, 60), dkk });
      }
    }
  }

  // 0 and "" mean the field's "Intet"/empty choice, not the number zero.
  const optionalInt = (key: string, min: number, max: number, message: string): number | null => {
    const value = payload[key];
    if (value == null || value === "" || value === 0) return null;
    const n = asNumber(value);
    if (n === null || !Number.isInteger(n) || n < min || n > max) {
      errors[key] = message;
      return null;
    }
    return n;
  };
  const optionalDkk = (key: string): number | null => {
    const value = payload[key];
    if (value == null || value === "" || value === 0) return null;
    const n = asNumber(value);
    if (n === null || n < 0) {
      errors[key] = "Det ligner ikke et beløb i kroner";
      return null;
    }
    return n;
  };

  // The landlord states the count; whole integers only — the schema's halves
  // ("3,5 værelses") are an extraction reading, not a form option. The form
  // only asks for a whole home, so a room offer stays null ("not stated").
  const rooms = recordType === "home_offer" ? optionalInt("rooms", 1, 50, "Angiv antal værelser") : null;

  // Måneder XOR kroner, both for depositum and forudbetalt leje. The kroner
  // form carries lejeloven's cap of three months' rent; the måneder select
  // cannot exceed it by construction. The relative cap needs a stated rent;
  // without one, only the sign check in optionalDkk applies.
  const depositMonths = optionalInt("deposit_months", 1, 3, "Depositum kan højst være tre måneders husleje");
  const depositDkk = optionalDkk("deposit_dkk");
  if (depositMonths !== null && depositDkk !== null) {
    errors.deposit_dkk = "Angiv depositum enten i måneder eller i kroner — ikke begge dele";
  } else if (depositDkk !== null && rentDkk !== null && depositDkk > 3 * rentDkk) {
    errors.deposit_dkk = "Depositum må højst være tre måneders husleje";
  }

  const prepaidMonths = optionalInt("prepaid_months", 1, 3, "Forudbetalt leje kan højst være tre måneders husleje");
  const prepaidDkk = optionalDkk("prepaid_dkk");
  if (prepaidMonths !== null && prepaidDkk !== null) {
    errors.prepaid_dkk = "Angiv forudbetalt leje enten i måneder eller i kroner — ikke begge dele";
  } else if (prepaidDkk !== null && rentDkk !== null && prepaidDkk > 3 * rentDkk) {
    errors.prepaid_dkk = "Forudbetalt leje må højst være tre måneders husleje";
  }

  // Null is "not stated" and derive() reads it as available now — same as a
  // scraped post that names no move-in.
  const availableFrom = asString(payload.available_from);
  if (availableFrom && !isIsoDate(availableFrom)) {
    errors.available_from = "Angiv en gyldig dato for, hvornår boligen er ledig";
  }

  // Unstated stays "unknown"; a fixed term without an end date is not a value,
  // so the date remains required for that one choice.
  const term =
    payload.tenancy_term === "open_ended" || payload.tenancy_term === "fixed_term"
      ? payload.tenancy_term
      : null;
  let endDate: string | null = null;
  if (term === "fixed_term") {
    endDate = asString(payload.tenancy_end_date);
    if (!endDate || !isIsoDate(endDate)) errors.tenancy_end_date = "Angiv slutdatoen for lejeperioden";
  }
  const minStay = optionalInt("min_stay_months", 1, 120, "Det ligner ikke et antal måneder");

  let furnishing: ExtractedListing["furnishing"] = "unknown";
  if (payload.furnishing != null && payload.furnishing !== "") {
    if (typeof payload.furnishing === "string" && FURNISHINGS.has(payload.furnishing)) {
      furnishing = payload.furnishing as ExtractedListing["furnishing"];
    } else {
      errors.furnishing = "Vælg en møblering";
    }
  }

  // The landlord's own answer, not a guess: an unanswered select stays
  // "unknown" and the listing shows under "Ikke oplyst", exactly like a
  // Facebook post that never mentions it.
  let cprRegistration: ExtractedListing["cpr_registration"] = "unknown";
  if (payload.cpr_registration != null && payload.cpr_registration !== "") {
    if (typeof payload.cpr_registration === "string" && CPR_REGISTRATIONS.has(payload.cpr_registration)) {
      cprRegistration = payload.cpr_registration as ExtractedListing["cpr_registration"];
    } else {
      errors.cpr_registration = "Vælg et svar om CPR-registrering";
    }
  }

  // Room-only fields; a whole home is let to whoever signs, so they are forced
  // to the schema's "not applicable" values rather than silently stored.
  let gender: ExtractedListing["seeking_gender"] = "any";
  if (recordType === "room_offer" && payload.seeking_gender != null && payload.seeking_gender !== "") {
    if (typeof payload.seeking_gender === "string" && GENDERS.has(payload.seeking_gender)) {
      gender = payload.seeking_gender as ExtractedListing["seeking_gender"];
    } else {
      errors.seeking_gender = "Ugyldigt valg af lejer";
    }
  }
  const restrictions: ExtractedListing["restrictions"] = [];
  if (payload.restrictions != null) {
    if (!Array.isArray(payload.restrictions)) {
      errors.restrictions = "Ugyldige regler";
    } else {
      for (const value of new Set(payload.restrictions)) {
        if (typeof value === "string" && RESTRICTIONS.has(value)) {
          restrictions.push(value as ExtractedListing["restrictions"][number]);
        } else {
          errors.restrictions = "Ugyldige regler";
          break;
        }
      }
    }
  }

  // A rule and its welcome are one question with two answers. The chips let
  // both be ticked, and the detail page then prints "Ingen kæledyr" beside
  // "Kæledyr velkomne" — the same failure repairRestrictions() cures for
  // scraped posts, which deliberately never runs on a manual row.
  type Rule = ExtractedListing["restrictions"][number];
  const CLASHES: ReadonlyArray<[Rule, Rule]> = [
    ["no_pets", "pets_welcome"],
    ["no_children", "children_welcome"],
    ["no_couples", "couples_welcome"],
  ];
  if (CLASHES.some(([a, b]) => restrictions.includes(a) && restrictions.includes(b))) {
    errors.restrictions = "Vælg enten reglen eller det modsatte — ikke begge dele";
  }

  // titleFor()'s own normalisation, so a stated title that survives here is one
  // titleFor() keeps verbatim. A missing, too-short or shouted title is not
  // refused — titleFor() composes one from the facts below, exactly as it does
  // for a scraped post whose model title is unusable. Only over-length is an
  // error: a 200-char paste is a statement, and truncating it would be a guess.
  const title = normalizeTitle(typeof payload.title === "string" ? payload.title : "");
  if (title.length > 70) {
    errors.title = "Overskriften må højst være 70 tegn";
  }

  const description = typeof payload.description === "string" ? payload.description.trim() : "";
  if (description.length > DESCRIPTION_MAX) {
    errors.description = "Beskrivelsen må højst være på 10.000 tegn";
  }

  const contactEmail = asString(payload.contact_email);
  if (contactEmail && !looksLikeEmail(contactEmail)) errors.contact_email = "Det ligner ikke en mailadresse";
  const contactPhone = asString(payload.contact_phone);
  if (contactPhone && !looksLikePhone(contactPhone)) errors.contact_phone = "Det ligner ikke et telefonnummer";
  // Beskeder counts as a way to be reached, which is the whole point of it: a
  // landlord can now publish without putting an address or a number on a public
  // page. Unreachable is still refused — one of the three has to be there.
  const contactChat = payload.contact_chat === true;
  if (!contactEmail && !contactPhone && !contactChat) {
    errors.contact = "Angiv mindst én kontaktmulighed — beskeder her på siden, mail eller telefon";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  // Belt and braces: parse guarantees the row matches what extraction writes,
  // so no consumer ever meets a manual-only shape.
  const data = listingSchema.parse({
    record_type: recordType!,
    neighborhood,
    neighborhood_raw: neighborhoodRaw,
    room_sqm: roomSqm,
    home_sqm: homeSqm,
    rooms,
    rent: {
      dkk: rentDkk,
      period_total_dkk: null,
      couple_dkk: null,
      covers: recordType === "room_offer" ? "room" : "whole_home",
    },
    monthly_extras: extras,
    deposit: depositMonths !== null || depositDkk !== null ? { dkk: depositDkk, months: depositMonths } : null,
    prepaid_rent_months: prepaidMonths,
    prepaid_rent_dkk: prepaidDkk,
    available_from: availableFrom,
    application_deadline: null,
    // The landlord form asks for a minimum stay and an end date, never an upper
    // bound on the length: a fixed term with an end date already has one.
    tenancy: { term: term ?? "unknown", min_stay_months: minStay, max_stay_months: null, end_date: endDate },
    seeking_gender: gender,
    age_range: null,
    restrictions,
    shared_dinners_per_week: null,
    furnishing,
    cpr_registration: cprRegistration,
    contact_email: contactEmail,
    contact_phone: contactPhone,
    // "chat" is deliberately NOT added to the enum: it would put a value in
    // listingSchema that the prompt then has to explain to the model, for a
    // field nothing reads (see the known-issues list). With neither address nor
    // number the honest answer is that the text names no channel.
    contact_method: contactEmail ? "email" : contactPhone ? "phone" : "unknown",
    title,
    warnings: [],
  } satisfies ExtractedListing);

  // Settled once, here: the same composer that repairs a scraped title writes
  // one from the facts when the landlord stated none (or shouted). Downstream —
  // spam check, edit prefill, derived.title — then all see a real headline.
  data.title = titleFor(data, dwelling ?? "unknown");

  return { ok: true, value: { data, description, dwelling, contactChat } };
}

/**
 * derive() runs on manual rows too — rent_all_in, move-in cost and in_scope
 * come from the same code path as everything else — but the landlord chose the
 * boligtype from a radio and wrote a validated overskrift, so the text regexes
 * in dwellingFor() and the titleFor() repair must not get a vote.
 */
export function deriveManual(value: ManualListing): Derived {
  // No listedAt: a manual post is not a reshare — posted_at is now(), listed_at null.
  // Today as listedAt, not null: the anchor is what turns a stated slutdato
  // into a duration when no move-in date was given — with null, a fixed-term
  // sublet ending 1. dec derived stay_min_months null and answered only the
  // periodefilter's "Ikke oplyst" tick. A manual listing is listed the moment
  // it is validated (create), and on edit the anchor moves with the edit,
  // which shrinks the remaining duration honestly.
  const derived = derive(value.data, value.description, new Date().toISOString().slice(0, 10));
  // A blank boligtype select is the same silence as a post that never names its
  // dwelling, so the text reading stands (usually "unknown"); a picked radio
  // still beats the regexes.
  if (value.dwelling) derived.dwelling = value.dwelling;
  derived.title = value.data.title;
  // derive()'s scope gate exists to catch model misreadings of scraped prose: a
  // null neighborhood there means "somewhere unstated, likely off-metro", and
  // the swap/wanted regexes overrule a model that cannot be argued with. A
  // manual row has neither problem — validation already refused an off-METRO
  // place and a non-offer record_type, and a blank select is "not stated", the
  // silence includeUnknown shows. Moderation, not derive, is this pipeline's gate.
  derived.in_scope = 1;
  // Same reason as the two lines above. derive() verifies an open_ended claim
  // against the post text — 8 of 23 scraped rows had no wording behind it — but
  // here that text is an OPTIONAL beskrivelse, not the answer. Unchecked, the
  // verification demotes a landlord's own ticked "Ubegrænset" to "unknown" and
  // the detail page prints "Ikke oplyst i opslaget" over an explicit choice. A
  // radio is a statement; only prose needs verifying.
  if (value.data.tenancy.term === "open_ended" && derived.lease_term_resolved === "unknown") {
    derived.lease_term_resolved = "open_ended";
    // The floor derive() gives an open-ended tenancy, so the Lejeperiode
    // group's "Ubegrænset" and "Ikke oplyst i opslaget" ticks can never claim
    // the same row — see PERIODS in src/web/query.ts.
    derived.stay_min_months ??= 0;
  }
  return derived;
}

export type CreateResult =
  | { kind: "invalid"; errors: Record<string, string> }
  | { kind: "cap" }
  | { kind: "created"; id: string; title: string; description: string };

/** A person is watching a spinner, so the extractor's 90 s ceiling is the wrong
 *  one: a successful call takes 12-25 s. No withRetry either — a retry doubles
 *  both the wait and the bill for a button that is a convenience. */
const DRAFT_TIMEOUT_MS = 45_000;

/** What opret.html's prefill() consumes — ownerListingById()'s shape, minus the
 *  keys that page ignores. */
export type Draft = ExtractedListing & { derived: { dwelling: Dwelling }; text: string };

/**
 * A model reading of an ad text, shaped for the form. Pure and kept separate
 * from the call, so the part that can be wrong is the part a test can reach.
 */
export function draftShape(listing: ExtractedListing, text: string): Draft {
  // The two repairs extraction runs before it saves. The rules audit found 114
  // of 208 stored rules with no word on the subject anywhere in the post; a
  // checkbox the landlord never ticked is that error with their name on it.
  const repaired = repairContact(repairRestrictions(repairNeighborhood(listing), text));
  const derived = derive(repaired, text, null);
  return {
    ...repaired,
    // Never the model's own open_ended claim: 8 of 23 such rows had no wording
    // behind them, and deriveManual() deliberately trusts a ticked radio — so an
    // unverified claim written into that radio would bypass the check exactly
    // where it was built to fire. "unknown" ticks no radio, and the field asks.
    tenancy: { ...repaired.tenancy, term: derived.lease_term_resolved },
    // titleFor()'s repair, applied here rather than leaving "Hej" in the box for
    // the landlord to discover at step four.
    title: derived.title,
    // The form has no way to say "compulsory but unpriced", so a prefilled row
    // like that would be an error with no exit.
    monthly_extras: repaired.monthly_extras.filter((extra) => extra.dkk !== null),
    // Måneder XOR kroner in the form, both legal in the schema. Kroner is the
    // more precise statement, so it is the half that survives.
    deposit:
      repaired.deposit && repaired.deposit.dkk !== null
        ? { ...repaired.deposit, months: null }
        : repaired.deposit,
    prepaid_rent_months: repaired.prepaid_rent_dkk !== null ? null : repaired.prepaid_rent_months,
    derived: { dwelling: derived.dwelling },
    text,
  };
}

/**
 * Free text -> the reading the scraper gives a Facebook post. Never throws: the
 * caller answers 503 and the landlord fills the form in by hand, which is what
 * makes failing cheap. ./llm is imported lazily for the same reason spamCheck()
 * does it — it calls process.exit(1) without DEEPINFRA_API_KEY, and a web
 * container without the key must still boot.
 */
export async function draftFromText(
  text: string,
  repairText: string = text,
  timeoutMs: number = DRAFT_TIMEOUT_MS,
): Promise<Draft | null> {
  try {
    if (!process.env.DEEPINFRA_API_KEY) throw new Error("Missing DEEPINFRA_API_KEY");
    const { model } = await import("./llm");
    const { object } = await generateObject({
      model,
      schema: listingSchema,
      system: SYSTEM_PROMPT,
      // No wrapper in a paste, so it lands as the listing alone — which the
      // prompt's INPUT SHAPE section already reads that way. postedAt is today,
      // so a year-less date resolves as it would on a fresh post.
      prompt: buildUserPrompt({ text, postedAt: new Date().toISOString(), listedAt: null }),
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    // repairText: the words the repairs and text-regex derivations may read.
    // The chat passes the USER's messages alone — with the whole transcript,
    // the assistant asking "er det en lejlighed, et hus …?" was enough for
    // dwellingFor() to read a boligform nobody had stated.
    return draftShape(object, repairText);
  } catch (error) {
    console.error(`[udkast] ${describe(error)}`);
    return null;
  }
}

export async function createManualListing(
  user: AuthUser,
  payload: Record<string, unknown>,
): Promise<CreateResult> {
  const validated = validateManualPayload(payload);
  if (!validated.ok) return { kind: "invalid", errors: validated.errors };

  // Rejected listings do not count against the cap: rejection is terminal, and
  // it must not eat a slot forever.
  const [cap] = await sql<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM user_listings
    WHERE user_id = ${user.id} AND status <> 'rejected'`;
  if ((cap?.n ?? 0) >= MANUAL_CAP) return { kind: "cap" };

  const { data, description, contactChat } = validated.value;
  const derived = deriveManual(validated.value);
  const id = newId("m");

  // posts + listings + the moderation row land in ONE transaction; images and
  // the spam check happen after commit — a crash between leaves a photo-less
  // or pending post, which is harmless, never a half-created one. The post is
  // its own listing_group (self-canonical) and clustering never touches it.
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO posts (legacy_id, url, author_name, posted_at, text, content_hash, listing_group, source, raw)
      VALUES (${id}, '', ${user.name}, now(), ${description}, ${`post:${id}`}, ${id}, 'manual', ${payload}::jsonb)`;
    await tx`
      INSERT INTO listings (listing_group, model, schema_version, text_hash, source, data, derived)
      VALUES (${id}, 'manual', ${SCHEMA_VERSION}, ${textHash(description)}, 'manual', ${data}::jsonb, ${derived}::jsonb)`;
    await tx`
      INSERT INTO user_listings (listing_group, user_id, status, contact_chat)
      VALUES (${id}, ${user.id}, 'flagged', ${contactChat})`;
  });

  return { kind: "created", id, title: data.title, description };
}

export type UpdateResult =
  | { kind: "invalid"; errors: Record<string, string> }
  | { kind: "updated"; title: string; description: string };

export async function updateManualListing(
  id: string,
  payload: Record<string, unknown>,
): Promise<UpdateResult> {
  const validated = validateManualPayload(payload);
  if (!validated.ok) return { kind: "invalid", errors: validated.errors };

  const { data, description, contactChat } = validated.value;
  const derived = deriveManual(validated.value);
  await sql.begin(async (tx) => {
    // posted_at stays put: an edit is not a bump — Forny is.
    await tx`
      UPDATE posts SET text = ${description}, raw = ${payload}::jsonb
      WHERE legacy_id = ${id} AND source = 'manual'`;
    await tx`
      UPDATE listings SET data = ${data}::jsonb, derived = ${derived}::jsonb,
        text_hash = ${textHash(description)}, schema_version = ${SCHEMA_VERSION}, extracted_at = now()
      WHERE listing_group = ${id}`;
    // updated_at by hand, like every other write here: it is the ETag basis,
    // and without it a landlord who turns beskeder off stays writable to
    // everyone holding a warm cache of the listing.
    await tx`
      UPDATE user_listings SET contact_chat = ${contactChat}, updated_at = now()
      WHERE listing_group = ${id}`;
  });
  return { kind: "updated", title: data.title, description };
}

export interface OwnedListing {
  id: string;
  status: string;
}

/**
 * The one ownership lookup every /api/mine/:id branch shares. A foreign id
 * gets the same null (→ 404) as a missing one — a 403 would leak existence.
 */
export async function ownListing(id: string, userId: string): Promise<OwnedListing | null> {
  const rows = await sql<OwnedListing[]>`
    SELECT listing_group AS id, status FROM user_listings
    WHERE listing_group = ${id} AND user_id = ${userId}`;
  return rows[0] ?? null;
}


interface OwnRow {
  id: string;
  status: string;
  title: string;
  last_posted_at: Date | string;
  thumb: string | null;
}

/** Own listings for /api/mine — lastPostedAt lets konto compute "Skjult — forny". */
export async function listOwnListings(userId: string): Promise<unknown[]> {
  const rows = await sql<OwnRow[]>`
    SELECT ul.listing_group AS id, ul.status,
           COALESCE(l.derived->>'title', '') AS title,
           p.posted_at AS last_posted_at,
           img.thumb
    FROM user_listings ul
    JOIN posts p ON p.legacy_id = ul.listing_group
    LEFT JOIN listings l ON l.listing_group = ul.listing_group
    LEFT JOIN LATERAL (
      SELECT COALESCE(im.thumb_hash, im.hash) AS thumb
      FROM images im WHERE im.legacy_id = ul.listing_group
      ORDER BY im.position, im.hash
      LIMIT 1
    ) img ON true
    WHERE ul.user_id = ${userId}
    ORDER BY ul.created_at DESC`;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    lastPostedAt: iso(r.last_posted_at),
    thumb: r.thumb,
  }));
}

/** Owner toggle per the state machine: live ↔ deactivated, nothing else. */
export async function setOwnStatus(
  id: string,
  current: string,
  next: "live" | "deactivated",
): Promise<boolean> {
  const allowed =
    (current === "live" && next === "deactivated") || (current === "deactivated" && next === "live");
  if (!allowed) return false;
  // Compare-and-swap on the status read at request start: an admin reject
  // landing between that read and this write must win, or the owner's toggle
  // would silently lift the terminal state (same stance as moderateCreated's
  // guarded flip).
  const rows = await sql<Array<{ listing_group: string }>>`
    UPDATE user_listings SET status = ${next}, updated_at = now()
    WHERE listing_group = ${id} AND status = ${current}
    RETURNING listing_group`;
  return rows.length > 0;
}

/**
 * The landlord's bump — "Ryk op" in konto, `/renew` on the wire.
 *
 * It used to renew a lease on visibility: isFresh() lapsed a manual listing
 * after FRESH_DAYS and this pushed posted_at forward to restart that clock.
 * Since 2026-08-26 isFresh() exempts manual listings entirely, so there is no
 * clock left to restart and nothing here expires. Keep the route anyway, and
 * keep it doing exactly this: posted_at is also what ORDER.newest sorts on, so
 * without a bump a listing that never lapses would sink under every fresher
 * Facebook post and stay there — permanently live and permanently unseen.
 * Renaming it on the wire would break stored links for no gain; only the
 * user-facing label moved.
 */
export async function renewListing(id: string): Promise<void> {
  await sql`
    UPDATE posts SET posted_at = now(), last_seen_at = now()
    WHERE legacy_id = ${id} AND source = 'manual'`;
  // updated_at rides along: dataVersion() reads max(updated_at) and Postgres
  // does not auto-touch it.
  await sql`UPDATE user_listings SET updated_at = now() WHERE listing_group = ${id}`;
}

interface ModerationRow {
  id: string;
  status: string;
  title: string;
  text: string;
  contact_email: string | null;
  contact_phone: string | null;
  verdict: unknown;
  created_at: Date | string;
  photos: unknown;
}

/** json/jsonb comes back parsed, but a driver upgrade returning text must not break the panel. */
const asJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

const MODERATION_SELECT = `
  SELECT ul.listing_group AS id, ul.status, ul.spam_verdict AS verdict, ul.created_at,
         COALESCE(l.derived->>'title', '') AS title,
         COALESCE(p.text, '') AS text,
         l.data->>'contact_email' AS contact_email,
         l.data->>'contact_phone' AS contact_phone,
         ph.photos
  FROM user_listings ul
  JOIN posts p ON p.legacy_id = ul.listing_group
  LEFT JOIN listings l ON l.listing_group = ul.listing_group
  LEFT JOIN LATERAL (
    SELECT COALESCE(
      json_agg(json_build_object('hash', im.hash, 'thumb', im.thumb_hash) ORDER BY im.position, im.hash),
      '[]'::json
    ) AS photos
    FROM images im WHERE im.legacy_id = ul.listing_group
  ) ph ON true`;

const shapeModeration = (r: ModerationRow) => ({
  id: r.id,
  status: r.status,
  title: r.title,
  text: r.text,
  contactEmail: r.contact_email,
  contactPhone: r.contact_phone,
  verdict: asJson(r.verdict),
  createdAt: iso(r.created_at),
  photos: asJson(r.photos) ?? [],
});

/**
 * The admin queue: manual listings still awaiting review, oldest first. It used
 * to carry a second list of the last 20 listings in any status, for photo
 * spot-checks — photos never reach the spam model, so that list was the only
 * pair of eyes on them. It was removed on request, and with it the mitigation
 * CLAUDE.md's known-issues list used to name.
 */
export async function moderationQueue(): Promise<{ pending: unknown[] }> {
  // sql.unsafe for the shared SELECT text; there is no user input in it.
  const pending = await sql.unsafe<ModerationRow[]>(`${MODERATION_SELECT}
  WHERE ul.status = 'flagged'
  ORDER BY ul.created_at`);
  return { pending: pending.map(shapeModeration) };
}

/**
 * Admin verdicts. Approve only clears a post still awaiting review ('flagged') —
 * it must never override the owner's own 'deactivated', which is theirs alone to
 * lift. Reject is a takedown and applies from any status (spam that slipped live
 * or a deactivated post that turns out to be spam), and it is terminal.
 */
export async function adminSetStatus(id: string, status: "live" | "rejected"): Promise<boolean> {
  const rows =
    status === "live"
      ? await sql<Array<{ id: string }>>`
          UPDATE user_listings SET status = 'live', updated_at = now()
          WHERE listing_group = ${id} AND status = 'flagged'
          RETURNING listing_group AS id`
      : await sql<Array<{ id: string }>>`
          UPDATE user_listings SET status = 'rejected', updated_at = now()
          WHERE listing_group = ${id}
          RETURNING listing_group AS id`;
  return rows.length > 0;
}

/**
 * Owner deletes their own listing for good. The posts row is the parent, so
 * user_listings, listings and images cascade with it; ownership is enforced in
 * the same statement. agent_notified rows keyed on the id are left as harmless
 * orphans — they can never match a listing that no longer exists.
 */
export async function deleteOwnListing(id: string, userId: string): Promise<boolean> {
  const rows = await sql<Array<{ id: string }>>`
    DELETE FROM posts
    WHERE legacy_id = ${id} AND source = 'manual'
      AND EXISTS (SELECT 1 FROM user_listings WHERE listing_group = ${id} AND user_id = ${userId})
    RETURNING legacy_id AS id`;
  return rows.length > 0;
}
