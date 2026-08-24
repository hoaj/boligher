/**
 * Local development fixtures. Writes synthetic posts and their extractions straight
 * into a THROWAWAY database, so the frontend can be built against the full range of
 * states — priced and priceless, roomy and unstated, fresh and expiring, facebook and
 * manual — without a single model call or Apify run.
 *
 * The extraction objects go through the real derive(), so `derived` and every generated
 * column are exactly what production would hold. Never point this at Railway.
 */
import { sql } from "../src/db/pg";
import { derive } from "../src/derive";
import { SCHEMA_VERSION, type ExtractedListing } from "../src/schema";

if (!process.env.DATABASE_URL?.includes("localhost")) {
  throw new Error("fixtures.ts refuses to run against anything but a localhost DATABASE_URL");
}

const HOODS = [
  "Nørrebro", "Vesterbro", "Østerbro", "Frederiksberg", "Amager", "Valby",
  "Indre By", "Bispebjerg / Nordvest", "Islands Brygge", "Sydhavn", "Vanløse",
  "Hvidovre", "Gentofte", "Lyngby-Taarbæk", "Roskilde",
] as const;

const base = (over: Partial<ExtractedListing>): ExtractedListing => ({
  record_type: "room_offer",
  neighborhood: "Nørrebro",
  neighborhood_raw: "Jagtvej",
  room_sqm: 16,
  home_sqm: 92,
  rooms: null,
  rent: { dkk: 6500, period_total_dkk: null, couple_dkk: null, covers: "room" },
  monthly_extras: [],
  deposit: { dkk: null, months: 3 },
  prepaid_rent_months: 1,
  prepaid_rent_dkk: null,
  available_from: "2026-09-01",
  application_deadline: null,
  tenancy: { term: "open_ended", min_stay_months: 6, max_stay_months: 12, end_date: null },
  seeking_gender: "any",
  age_range: null,
  restrictions: [],
  shared_dinners_per_week: null,
  furnishing: "unknown",
  cpr_registration: "unknown",
  contact_email: null,
  contact_phone: null,
  contact_method: "facebook",
  title: "Værelse i delelejlighed",
  warnings: [],
  ...over,
});

const TEXT = [
  "Vi søger en ny roomie til vores lejlighed. Værelset er lyst og vender mod gården. Der er fælles altan og vi spiser sammen et par gange om ugen. Skriv endelig hvis det lyder som noget for dig.",
  "Fremlejer mit værelse mens jeg er i udlandet. Alt er møbleret og du kan flytte ind med det samme. Der er vaskemaskine i kælderen og cykelparkering i gården.",
  "Dejlig lejlighed tæt på metroen udlejes. To værelser, badeværelse med bruser, og et køkken der faktisk kan bruges. Ingen husdyr desværre, da en af os er allergisk.",
  "Værelse i vores kollektiv bliver ledigt. Vi er fem og laver mad sammen hver aften. Man skal have lyst til at være en del af et fællesskab — det er ikke bare et værelse.",
  "Udlejer et værelse i en stor lejlighed. Der er rygning forbudt indendørs. Husleje inkluderer varme, men ikke el og internet.",
  "Sublet available for the autumn semester. The room is furnished and there is a desk. Rent includes utilities. Write in English or Danish.",
];

const rows: Array<{ id: string; data: ExtractedListing; text: string; days: number; source: "facebook" | "manual" }> = [];

let n = 0;
const push = (over: Partial<ExtractedListing>, days: number, source: "facebook" | "manual" = "facebook") => {
  n += 1;
  rows.push({ id: `fix-${String(n).padStart(3, "0")}`, data: base(over), text: TEXT[n % TEXT.length]!, days, source });
};

// A spread of rooms across the brokvarterer, priced and sized so the histogram has a shape.
const rents = [4200, 4800, 5200, 5400, 5800, 6100, 6300, 6500, 6800, 7000, 7200, 7400, 7600, 7900, 8200, 8600, 9200, 9800, 11500, 13200];
rents.forEach((dkk, i) => {
  push(
    {
      neighborhood: HOODS[i % HOODS.length]!,
      room_sqm: 12 + (i % 9) * 2,
      home_sqm: 70 + (i % 6) * 14,
      rent: { dkk, period_total_dkk: null, couple_dkk: null, covers: "room" },
      furnishing: (["furnished", "partly_furnished", "unfurnished", "unknown"] as const)[i % 4],
      cpr_registration: (["allowed", "not_allowed", "unknown"] as const)[i % 3],
      seeking_gender: (["any", "woman", "man", "nonbinary"] as const)[i % 4],
      tenancy: {
        term: i % 3 === 0 ? "fixed_term" : "open_ended",
        min_stay_months: [0, 3, 6, 12][i % 4]!,
        max_stay_months: [3, 6, 12, null][i % 4] ?? null,
        end_date: null,
      },
      restrictions: i % 5 === 0 ? ["no_smoking_indoors"] : i % 7 === 0 ? ["no_pets"] : [],
      title: `Værelse på ${12 + (i % 9) * 2} kvm i delelejlighed`,
      available_from: i % 4 === 0 ? null : `2026-${String(9 + (i % 3)).padStart(2, "0")}-01`,
    },
    i % 13,
  );
});

// Whole homes, so the boligform group has every tick populated.
const homes: Array<[string, number, number]> = [
  ["lejlighed", 54, 7900], ["lejlighed", 68, 10400], ["lejlighed", 42, 8100],
  ["lejlighed", 81, 12800], ["hus", 128, 19500], ["hus", 96, 16200],
  ["anneks", 34, 6900], ["kolonihave", 45, 5200],
];
homes.forEach(([kind, sqm, dkk], i) => {
  push(
    {
      record_type: "home_offer",
      neighborhood: HOODS[(i + 3) % HOODS.length]!,
      room_sqm: null,
      home_sqm: sqm,
      // Every third home states no room count, so the tile's "Ikke oplyst" shows.
      // Spredt over hakkene, med to boliger der intet oplyser, så filterets
      // seks hak alle har et tal at vise på en udviklingsdatabase.
      rooms: [1, 3, null, 5, 4, 2, null, 3][i] ?? null,
      rent: { dkk, period_total_dkk: null, couple_dkk: null, covers: "whole_home" },
      furnishing: i % 2 === 0 ? "unfurnished" : "partly_furnished",
      cpr_registration: "allowed",
      title: `${kind === "lejlighed" ? "Lejlighed" : kind === "hus" ? "Hus" : kind === "anneks" ? "Anneks" : "Kolonihavehus"} på ${sqm} kvm`,
      neighborhood_raw: kind,
    },
    i % 11,
  );
});

// The states the design has its own boards for: no price, no size, no area, expiring.
push({ rent: { dkk: null, period_total_dkk: null, couple_dkk: null, covers: "unclear" }, title: "Værelse udlejes — pris aftales" }, 2);
push({ rent: { dkk: null, period_total_dkk: 13000, couple_dkk: null, covers: "room" }, title: "Kort fremleje, samlet pris for perioden" }, 4);
push({ room_sqm: null, home_sqm: null, title: "Værelse i kollektiv" }, 5);
push({ neighborhood: null, neighborhood_raw: null, title: "Værelse tæt på centrum" }, 6);
push({ application_deadline: "2026-08-22", title: "Værelse med ansøgningsfrist" }, 1);
push({ available_from: "2026-08-19", title: "Værelse ledigt i morgen" }, 3);

// Kollektiv and kollegium, which the shared tick maps to.
push({ neighborhood_raw: "kollektiv", title: "Værelse i kollektiv på Nørrebro", shared_dinners_per_week: 3 }, 1);
push({ neighborhood_raw: "kollektiv", title: "Plads i vores bofællesskab", shared_dinners_per_week: 7 }, 7);
push({ neighborhood_raw: "kollegium", title: "Kollegieværelse med eget bad" }, 9);

// Two landlord-authored listings, which must never re-enter the pipeline.
push({ title: "Lyst værelse tæt på Amagerbro", contact_email: "udlejer@eksempel.dk", contact_method: "email", furnishing: "partly_furnished", cpr_registration: "allowed" }, 0, "manual");
push({ record_type: "home_offer", room_sqm: null, home_sqm: 58, rooms: 2, rent: { dkk: 11400, period_total_dkk: null, couple_dkk: null, covers: "whole_home" }, title: "Møbleret 2-værelses på Frederiksberg", contact_email: "udlejer@eksempel.dk", contact_method: "email", neighborhood: "Frederiksberg" }, 1, "manual");

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5).toISOString();

await sql`DELETE FROM listings WHERE listing_group LIKE 'fix-%'`;
await sql`DELETE FROM posts WHERE legacy_id LIKE 'fix-%'`;

for (const row of rows) {
  const postedAt = iso(row.days);
  await sql`
    INSERT INTO posts (legacy_id, url, group_url, group_title, author_name, author_id,
                       posted_at, listed_at, text, content_hash, listing_group, raw)
    VALUES (${row.id}, ${`https://example.invalid/${row.id}`},
            ${"https://www.facebook.com/groups/kollektiverikobenhavn"}, ${"Kollektiver i København"},
            ${"Fixture Forfatter"}, ${`author-${row.id}`},
            ${postedAt}, ${postedAt}, ${row.text}, ${row.id}, ${row.id}, ${"{}"}::jsonb)
    ON CONFLICT (legacy_id) DO UPDATE SET posted_at = EXCLUDED.posted_at, listing_group = EXCLUDED.listing_group
  `;
  const derived = derive(row.data, row.text, postedAt);
  await sql`
    INSERT INTO listings (listing_group, model, schema_version, text_hash, data, derived, source)
    VALUES (${row.id}, ${row.source === "manual" ? "manual" : "fixture"}, ${SCHEMA_VERSION},
            ${row.id}, ${row.data}::jsonb, ${derived}::jsonb, ${row.source})
    ON CONFLICT (listing_group) DO UPDATE SET data = EXCLUDED.data, derived = EXCLUDED.derived, source = EXCLUDED.source
  `;
}

const [{ n: total }] = await sql`SELECT count(*)::int AS n FROM listings WHERE in_scope`;
console.log(`${rows.length} fixtures written, ${total} in scope`);
process.exit(0);
