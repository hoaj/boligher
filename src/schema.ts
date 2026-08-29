import { z } from "zod";

/**
 * Closed facet vocabulary. Kommune is looked up from this value in code
 * (Skovlunde → Ballerup), so there is no separate municipality field.
 * Ordered by postnummer, lowest first — the filter list renders in this
 * order, so keep new entries in place.
 */
export const NEIGHBORHOODS = [
  "Indre By", // 1000
  "Christianshavn", // 1400
  "Vesterbro", // 1620
  "Frederiksberg", // 1800
  "Østerbro", // 2100
  "Nordhavn", // 2150
  "Nørrebro", // 2200
  "Amager", // 2300
  "Islands Brygge", // 2300
  "Ørestad", // 2300
  "Bispebjerg / Nordvest", // 2400
  "Sydhavn", // 2450
  "Valby", // 2500
  "Glostrup", // 2600
  "Brøndby", // 2605
  "Rødovre", // 2610
  "Albertslund", // 2620
  "Vallensbæk", // 2625
  "Høje-Taastrup", // 2630
  "Ishøj", // 2635
  "Hvidovre", // 2650
  "Greve", // 2670
  "Solrød", // 2680
  "Brønshøj-Husum", // 2700
  "Vanløse", // 2720
  "Herlev", // 2730
  "Skovlunde", // 2740
  "Ballerup", // 2750
  "Tårnby", // 2770
  "Dragør", // 2791
  "Lyngby-Taarbæk", // 2800
  "Gentofte", // 2820
  "Rudersdal", // 2840
  "Gladsaxe", // 2860
  "Hellerup", // 2900
  "Hørsholm", // 2970
  "Helsingør", // 3000
  "Hillerød", // 3400
  "Furesø", // 3500
  "Frederikssund", // 3600
  "Egedal", // 3650
  "Roskilde", // 4000
  "Køge", // 4600
  "Malmø", // 21xxx, Sverige
  // Stated, but off the map
  "Andet Danmark", "Uden for Danmark",
] as const;

export type Neighborhood = (typeof NEIGHBORHOODS)[number];

export const RECORD_TYPES = [
  "room_offer",
  "home_offer",
  "wanted",
  "not_a_listing",
  "not_housing",
] as const;

export const WARNINGS = [
  "home_not_yet_built",
  "rent_scope_unclear",
  "deposit_from_months",
  "unpriced_extras",
  "location_unconfirmed",
  "bilingual_conflict",
  "stock_photos",
  "self_contradictory",
] as const;

export const listingSchema = z.object({
  record_type: z
    .enum(RECORD_TYPES)
    .describe(
      "room_offer = a room in an occupied home is for rent. home_offer = a whole flat/house. " +
        "wanted = a person looking for somewhere to live. not_a_listing = bump/comment, no dwelling described. " +
        "not_housing = sailboat, andelsbolig sale, etc. Classify on the SUBJECT of søger/søges, never the verb.",
    ),

  neighborhood: z
    .enum(NEIGHBORHOODS)
    .nullable()
    .describe(
      "Exactly one value, or null if no place is stated at all. If a place IS stated but is off the list, " +
        'use "Andet Danmark"/"Uden for Danmark" — never null. Read only from address and transport sentences, ' +
        "never from resident bios (workplaces, hometowns, universities and commute targets are decoys).",
    ),
  neighborhood_raw: z
    .string()
    .nullable()
    .describe("The verbatim address/street/station fragment the neighborhood was read from."),

  room_sqm: z.number().nullable().describe("m² of the ROOM being let. Null unless written. Never divide a flat's area by a room count."),
  home_sqm: z.number().nullable().describe("m² of the whole dwelling."),
  rooms: z
    .number()
    .nullable()
    .describe(
      'Number of rooms (værelser) of the WHOLE dwelling, exactly as the post states it: "3-værelses lejlighed" -> 3, ' +
        '"lejligheden har 4 værelser" -> 4, "2 bedroom + living room" stays null unless a total is written. ' +
        "Null when no room count is stated. Never count listed rooms yourself, never read a resident count as rooms.",
    ),

  rent: z.object({
    dkk: z
      .number()
      .nullable()
      .describe(
        "Monthly rent in DKK for the advertised unit, single occupant. Anchor on husleje/lejen/leje/rent. " +
          'REJECT any number following depositum, indskud, forudbetalt, indflytningspris, "i alt" or "Move-In-Price" — ' +
          "the largest figure in a post is usually the move-in total, not the rent. " +
          "A lump sum priced for the whole stay belongs in period_total_dkk, never here.",
      ),
    period_total_dkk: z
      .number()
      .nullable()
      .describe(
        'One price for the WHOLE fixed-term stay ("13.000 kr. i alt for perioden", "8.500 for hele opholdet"). ' +
          "Only when the post prices the stay as a single total instead of a monthly rent. " +
          "Never a move-in sum of deposit + prepaid + rent.",
      ),
    couple_dkk: z.number().nullable().describe("The distinct second price when the room is also offered to a couple."),
    covers: z
      .enum(["room", "whole_home", "unclear"])
      .describe('"unclear" when a post gives a flat size, a room size and one unbound price. Do not guess from word order.'),
  }),

  monthly_extras: z
    .array(
      z.object({
        label: z.string().describe('Verbatim: "internet", "strøm", "fælles madordning", "forbrug".'),
        dkk: z.number().nullable().describe("Midpoint for a range. Null when compulsory but unpriced."),
      }),
    )
    .describe("Compulsory recurring monthly costs NOT in the headline rent. [] when none stated."),

  deposit: z
    .object({
      dkk: z.number().nullable().describe("Explicit kroner amount: depositum, indskud, or a refundable kollektiv andel."),
      months: z.number().nullable().describe('Multiplier when that is all the post gives ("3 måneders husleje"). Do NOT multiply.'),
    })
    .nullable(),

  prepaid_rent_months: z
    .number()
    .nullable()
    .describe('Forudbetalt leje as a multiplier ("3 måneders forudbetalt leje"). Do NOT multiply. Never part of deposit.'),
  prepaid_rent_dkk: z
    .number()
    .nullable()
    .describe("Forudbetalt leje as an explicit kroner amount. Never part of deposit, never the rent."),

  available_from: z
    .string()
    .nullable()
    .describe(
      "ISO YYYY-MM-DD. The EARLIEST move-in the post allows. Null when none is stated or move-in is " +
        '"med det samme" / "hurtigst muligt" / ASAP — never the post\'s own date.',
    ),
  application_deadline: z.string().nullable().describe("ISO YYYY-MM-DD. The ansøgningsfrist — not the move-in date, not the interview date."),

  tenancy: z.object({
    term: z
      .enum(["open_ended", "fixed_term", "unknown"])
      .describe('"open_ended" only when stated ("ubegrænset lejeperiode", "ingen tidsbegrænsning"); "fixed_term" when an end is stated; otherwise "unknown".'),
    min_stay_months: z
      .number()
      .nullable()
      .describe(
        'The SHORTEST stay the post offers, in WHOLE months, never a fraction: a minimum ("mindst ét år"), the low end of a range ' +
          '("6-12 måneder" -> 6), or a single stated length with no dates ("fremleje i 6 måneder" -> 6).',
      ),
    max_stay_months: z
      .number()
      .nullable()
      .describe(
        'The LONGEST stay the post offers, in WHOLE months, never a fraction: the high end of a range ("6-12 måneder" -> 12), a cap ' +
          '("op til 12 måneder"), or the same number as min_stay_months for a single stated length. ' +
          'Null when no upper bound is stated ("mindst ét år").',
      ),
    end_date: z
      .string()
      .nullable()
      .describe(
        'ISO YYYY-MM-DD. When the lease/fremleje ENDS, if the post states an end ("1. maj til 1. september", ' +
          '"frem til 31/12", "sublet until June"). A minimum stay is NOT an end date.',
      ),
  }),

  seeking_gender: z
    .enum(["any", "woman", "man", "nonbinary", "woman_or_nonbinary", "man_or_nonbinary"])
    .describe('"any" = no gender rule stated.'),
  age_range: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      is_soft: z.boolean().describe('true when the post softens the bounds ("med elastik i begge ender").'),
    })
    .nullable(),
  restrictions: z
    .array(
      z.enum([
        "no_children", "no_pets", "no_smoking_indoors", "no_couples",
        "couples_welcome", "children_welcome", "pets_welcome",
      ]),
    )
    .describe("Only rules the post STATES. Absence means unstated, never 'allowed'."),

  shared_dinners_per_week: z
    .number()
    .nullable()
    .describe('0 = "vi spiser ikke sammen", 7 = daily fællesspisning, 0.25 = a monthly fællesmiddag.'),

  furnishing: z.enum(["furnished", "partly_furnished", "unfurnished", "tenant_choice", "unknown"]),
  cpr_registration: z
    .enum(["allowed", "not_allowed", "unknown"])
    .describe(
      'Whether the tenant may register the address as their folkeregisteradresse. "allowed" and ' +
        '"not_allowed" only when the post says so in words; "unknown" for every post that never ' +
        "raises it. A sublet, a lease length or a contract implies neither.",
    ),
  contact_email: z.string().nullable().describe("From the body's explicit instruction only — never from the post author."),
  contact_phone: z
    .string()
    .nullable()
    .describe('Verbatim phone number from the body ("+45 12 34 56 78", "12345678") — never from the post author.'),
  contact_method: z
    .enum(["email", "phone", "facebook", "unknown"])
    .describe('The channel the post tells you to use. "facebook" = write here / PM / Messenger. "unknown" = no channel stated.'),

  title: z
    .string()
    .describe(
      "A neutral Danish headline you WRITE, max 70 chars, no emoji, no ALL CAPS. Describe the home: " +
        'what is offered, where, and the standout fact — "Værelse på 16 kvm i delelejlighed på Frederiksberg". ' +
        "Never quote a fragment of the post, never start mid-sentence, never use the poster's own headline verbatim, " +
        "and never open with punctuation.",
    ),

  warnings: z.array(z.enum(WARNINGS)).describe("Model-observable doubt only."),
});

/**
 * `amenities` is stored beside the model's answer but is deliberately NOT part
 * of `listingSchema`, so it never reaches the structured call.
 *
 * Probed on the real pair the day it shipped: SYSTEM_PROMPT + buildUserPrompt +
 * listingSchema answered 3 of 4 posts in 10-15 s, while the same schema with one
 * `amenities` enum array added answered 1 of 4 and timed out on the other three.
 * That is the constrained-decoding stall CLAUDE.md documents, reproduced. The
 * field is filled by its own unconstrained call instead — see judgeAmenities()
 * in src/amenities.ts — which is why the type is written by hand here rather
 * than inferred.
 */
export type ExtractedListing = z.infer<typeof listingSchema> & {
  amenities?: Array<"balcony" | "terrace" | "washing_machine" | "dishwasher">;
};

/**
 * Bump when the schema, the prompt, or the extraction model changes materially,
 * so stale rows re-extract. 4 = the move from GLM-5.2 to gemma-4-31B-it: two
 * models reading the same post make slightly different judgement calls, and a
 * corpus half-extracted by each is not comparable across cards.
 *
 * The asap move-in rule (available_from null for "med det samme" etc.)
 * deliberately did NOT bump: derive.ts reaches the same verdict for old rows
 * from the stored date and the posting day, so re-extracting the corpus would
 * buy nothing.
 *
 * 5 = rent.period_total_dkk. Short sublets priced as one lump sum ("13.000 kr.
 * i alt for perioden") tripped the anti-move-in-total rule on "i alt" and came
 * out priceless; the stored extractions hold no number to rederive from, so
 * only a re-extraction can recover the price.
 *
 * cpr_registration deliberately did NOT bump: a row extracted before it existed
 * simply has no key, the generated column reads NULL, and the filter counts
 * that as "Ikke oplyst" — which is exactly what an unread post is. New posts
 * carry it from the next ingest, and the corpus turns over in FRESH_DAYS
 * anyway, so a re-extraction of 300+ posts would buy two weeks of coverage.
 */
export const SCHEMA_VERSION = 5;
