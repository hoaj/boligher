import { AREA_UNKNOWN, parseFilters, type Filters } from "./web/query";

/**
 * What a gemt søgning is CALLED.
 *
 * Its own module, not `src/web/server.ts`, for the reason `src/i18n.ts` is its
 * own module: `src/jobs/notify.ts` writes the digest mail in the worker
 * container, and importing the server there would start `Bun.serve` inside a
 * cron job and the run would never exit. Both callers need one answer — a mail
 * whose subject names the søgning differently from the row that saved it is two
 * names for one thing.
 *
 * ponytail: every name here stays Danish in both languages, deliberately. The
 * name is DATA — it is written into `agents.name` once — and translating at
 * write time would freeze whichever language the user happened to be in. Both
 * surfaces print translated chips beside it from the same query, so an English
 * reader is not left guessing.
 */

const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
const dayFmt = new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short" });

/** Same rendering as index.html's shortDate(), so the name reads like the chip. */
function shortDate(iso: string): string {
  const date = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  const text = dayFmt.format(date);
  return date.getFullYear() === new Date().getFullYear() ? text : `${text} ${date.getFullYear()}`;
}

// Chip spellings lifted from index.html's filter panel (data-label attributes
// and chipsFor()), so a composed agent name reads exactly like the chips the
// user was looking at when they pressed Gem.
const FORM_LABEL: Record<string, string> = {
  vaerelse: "værelse", lejlighed: "lejlighed", hus: "hus",
  anneks: "anneks", kolonihave: "kolonihavehus",
  // Qualified like the Møblering and Lejeperiode ones: three groups now have an
  // "Ikke oplyst" tick, and a composed agent name saying it three times over
  // would name none of them.
  unknown: "boligform ikke oplyst",
};
const TYPE_LABEL: Record<string, string> = {
  room_offer: "værelse", home_offer: "helt lejemål",
};
const FURNISHING_LABEL: Record<string, string> = {
  furnished: "møbleret", partly_furnished: "delvist møbleret", unfurnished: "umøbleret",
  tenant_choice: "møblering valgfri", unknown: "møblering ikke oplyst",
};
const CPR_LABEL: Record<string, string> = {
  allowed: "cpr-registrering mulig", not_allowed: "cpr-registrering ikke mulig",
  unknown: "cpr-registrering ikke oplyst",
};
const SOURCE_LABEL: Record<string, string> = {
  facebook: "Facebook", manual: "opslået på boligher", heimstaden: "Heimstaden", kereby: "Kereby",
  letsstay: "Lets Stay", balder: "Balder", akf: "AKF", newsec: "Newsec",
};
const PERIOD_LABEL: Record<string, string> = {
  lt3: "under 3 mdr.", "3to6": "3-6 mdr.", "6to12": "6-12 mdr.",
  "12plus": "mere end 1 år", open: "ubegrænset", unknown: "periode ikke oplyst",
};
// The panel's four ticks first. The raw schema values below them are the wire
// tokens this filter took before the ticks existed: GENDER_BUCKET matches on the
// four, so such a link now matches nothing — the labels are only here so one
// that survives somewhere still reads in Danish rather than as a raw token.
const GENDER_LABEL: Record<string, string> = {
  woman: "kvinde", man: "mand", other: "andet køn",
  unknown: "alle køn / ikke oplyst",
  nonbinary: "non-binær",
  woman_or_nonbinary: "kvinde eller non-binær", man_or_nonbinary: "mand eller non-binær",
};
const ROOMS_LABEL: Record<string, string> = {
  "1": "1 værelse", "2": "2 værelser", "3": "3 værelser", "4": "4 værelser",
  "5plus": "5+ værelser", unknown: "antal værelser ikke oplyst",
};

/**
 * One phrase for a range whose ends are both optional, spelled exactly as
 * index.html's chip for the same filter. Null when neither end is set, so the
 * caller pushes nothing.
 */
function rangeLabel(min: number | null, max: number | null, unit: string): string | null {
  // Both thumbs on one stop is reachable by pushing, and "40-40 kvm" names it
  // twice.
  if (min !== null && min === max) return `${nf.format(min)} ${unit}`;
  if (min !== null && max !== null) return `${nf.format(min)}-${nf.format(max)} ${unit}`;
  if (min !== null) return `mindst ${nf.format(min)} ${unit}`;
  if (max !== null) return `maks. ${nf.format(max)} ${unit}`;
  return null;
}

/* ---------- the short name ---------- */

// Capitalised, because this half opens the name. Nothing else in the file needs
// a second spelling of a boligform, so these five are the only duplicates.
const HEAD_FORM: Record<string, string> = {
  vaerelse: "Værelse", lejlighed: "Lejlighed", hus: "Hus",
  anneks: "Anneks", kolonihave: "Kolonihavehus",
};
/** The four whole-home forms — index.html's "En bolig" tile and HOME_FORMS in
    src/web/query.ts are the same set. */
const HOME_FORM_SET = ["lejlighed", "hus", "anneks", "kolonihave"];
const HEAD_DWELLING: Record<string, string> = {
  kollektiv: "Kollektiv", kollegium: "Kollegie",
};

/**
 * WHAT is being looked for, or null when the filters name no kind at all.
 * Null is not a failure: the name falls back to "Lejemål i …", and two søgninger
 * that both land there are told apart by uniqueAgentName() adding the criterion
 * they actually differ on. Naming every form in the set is what made the old
 * name long.
 */
function headForm(f: Filters): string | null {
  const dwellings = [...new Set(f.dwellings)];
  // The panel's own "Kun kollektiv/kollegie" tick is exactly this pair.
  if (dwellings.length === 2) return "Kollektiv/kollegie";
  if (dwellings.length === 1) return HEAD_DWELLING[dwellings[0]!] ?? null;
  // Several boligformer are named, not dropped (2026-10-17, on request): a set
  // used to name none of them, and with no place either the name fell all the
  // way to "Alle lejemål" — a search for værelse or lejlighed called "all".
  // Two read "Værelse eller lejlighed", more read "Værelse m.fl." like the
  // places do, and the whole-home set behind the "En bolig" tile is "Bolig".
  // "Ikke oplyst" is a chip, not a kind, so it never stands in the name.
  const forms = [...new Set(f.forms)].filter((form) => form !== "unknown" && HEAD_FORM[form]);
  if (forms.length === HOME_FORM_SET.length && HOME_FORM_SET.every((form) => forms.includes(form))) return "Bolig";
  if (forms.length === 1) return HEAD_FORM[forms[0]!]!;
  if (forms.length === 2) return `${HEAD_FORM[forms[0]!]} eller ${FORM_LABEL[forms[1]!]}`;
  if (forms.length > 2) return `${HEAD_FORM[forms[0]!]} m.fl.`;
  // The wire token this axis carried before Boligform existed; a stored søgning
  // or an old link can still be on it.
  if (!f.forms.length && f.types.length === 1) {
    return f.types[0] === "room_offer" ? "Værelse" : "Helt lejemål";
  }
  return null;
}

/**
 * WHERE, or null. "Nørrebro m.fl." rather than three names: the remaining
 * områder are still chips under the name, and the row is read at a glance.
 * AREA_UNKNOWN is not a place, so it never stands here — it is a chip, and a
 * søgning that carries only it reads "i hele byen", which is true of it.
 */
function headPlace(f: Filters): string | null {
  const places = [...f.kommuner, ...f.neighborhoods.filter((name) => name !== AREA_UNKNOWN)];
  if (!places.length) return null;
  return places.length === 1 ? places[0]! : `${places[0]} m.fl.`;
}

/**
 * The name a gemt søgning gets: what, and where. Two of eleven filter groups,
 * because a name is a handle and not an inventory — the chips beside it carry
 * the rest, and `AGENT_CAP` is five, so a name never has to be unique in the
 * world, only among one person's five.
 *
 * "i {sted}" and not "på": every område takes the same preposition here, the
 * way index.html's own `titleInHood` ("Lejemål i Nørrebro") already spells it.
 * Getting "på Nørrebro" but "i Gentofte" right needs a table of every område's
 * idiom, which goes silently wrong the day NEIGHBORHOODS gains one.
 */
export function shortAgentName(f: Filters): string {
  const what = headForm(f);
  const where = headPlace(f);
  if (what && where) return `${what} i ${where}`;
  if (what) return `${what} i hele byen`;
  if (where) return `Lejemål i ${where}`;
  return "Alle lejemål";
}

/**
 * The criteria a colliding name reaches for, most identifying first. Spelled
 * exactly as the matching chip in index.html's criteriaChips(), which is not
 * decoration: the row drops any chip its name already says, so a name built
 * from these never prints the same phrase twice.
 */
function extraLabels(f: Filters): string[] {
  const extras: string[] = [];
  if (f.search) extras.push(`“${f.search}”`);
  const rent = rangeLabel(f.rentMin, f.rentMax, "kr.");
  if (rent) extras.push(rent);
  for (const value of f.rooms) extras.push(ROOMS_LABEL[value] ?? value);
  for (const value of f.periods) extras.push(PERIOD_LABEL[value] ?? value);
  for (const value of f.furnishing) extras.push(FURNISHING_LABEL[value] ?? value);
  const sqm = rangeLabel(f.roomSqmMin, f.roomSqmMax, "kvm");
  if (sqm) extras.push(sqm);
  for (const value of f.cpr) extras.push(CPR_LABEL[value] ?? value);
  for (const value of f.sources) extras.push(SOURCE_LABEL[value] ?? value);
  for (const value of f.gender) extras.push(GENDER_LABEL[value] ?? value);
  if (f.availableFrom) extras.push(`indflytning senest ${shortDate(f.availableFrom)}`);
  return extras;
}

/**
 * The short name, made distinct from the names this account already shows.
 * Uniqueness is only ever needed among five rows, so the cheap answer is the
 * right one: add the first criterion the twin does not have, and fall back to a
 * number only when the two søgninger differ in nothing a name can carry.
 */
export function uniqueAgentName(f: Filters, taken: Set<string>): string {
  const base = shortAgentName(f);
  if (!taken.has(base)) return base;
  for (const extra of extraLabels(f)) {
    const candidate = `${base}, ${extra}`;
    if (!taken.has(candidate)) return candidate;
  }
  // AGENT_CAP is 5, so this cannot run away; the bound is here so a raised cap
  // cannot turn it into a spin either.
  for (let n = 2; n <= 99; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

/**
 * The name every søgning carried before names got short: the whole criteria
 * list, joined. Kept ONLY to recognise one — a stored name equal to this is the
 * old generator's, not a person's, so it is re-derived at read time rather than
 * rewritten in the table. That is the upgrade path this field's own note
 * proposed, and it is why there is no backfill: nothing stored changes, and a
 * søgning somebody actually named is untouched because it matches neither form.
 */
export function legacyAgentName(f: Filters): string {
  const parts: string[] = [];
  if (f.search) parts.push(`"${f.search}"`);
  for (const form of f.forms) parts.push(FORM_LABEL[form] ?? form);
  const dwellings = [...new Set(f.dwellings)];
  if (dwellings.length === 2 && dwellings.includes("kollektiv") && dwellings.includes("kollegium")) {
    parts.push("kollektiv/kollegie");
  } else {
    parts.push(...dwellings);
  }
  parts.push(...f.kommuner);
  for (const value of f.neighborhoods) {
    parts.push(value === AREA_UNKNOWN ? "område ukendt" : value);
  }
  for (const value of f.furnishing) parts.push(FURNISHING_LABEL[value] ?? value);
  for (const value of f.cpr) parts.push(CPR_LABEL[value] ?? value);
  for (const value of f.types) parts.push(TYPE_LABEL[value] ?? value);
  for (const value of f.gender) parts.push(GENDER_LABEL[value] ?? value);
  for (const value of f.rooms) parts.push(ROOMS_LABEL[value] ?? value);
  for (const value of f.periods) parts.push(PERIOD_LABEL[value] ?? value);
  const rent = rangeLabel(f.rentMin, f.rentMax, "kr.");
  if (rent) parts.push(rent);
  const sqm = rangeLabel(f.roomSqmMin, f.roomSqmMax, "kvm");
  if (sqm) parts.push(sqm);
  if (f.availableFrom) parts.push(`indflytning senest ${shortDate(f.availableFrom)}`);
  if (f.qualityOnly) parts.push("kun opslag med pris, boligform og område");
  return parts.length ? parts.join(", ") : "Alle opslag";
}

/** `agents.name` slices at 120, so the comparison has to slice too. */
const STORED_LIMIT = 120;

/**
 * What to CALL the row: the stored name, unless it is the long one the old
 * generator wrote, in which case the short name derived from the same query.
 * One function for the list, the mail and /konto — the row and the mail
 * announcing different names for one søgning is the bug this prevents.
 */
export function displayAgentName(name: string, query: string): string {
  const f = parseFilters(new URL(`http://x/?${query}`));
  return name === legacyAgentName(f).slice(0, STORED_LIMIT) ? shortAgentName(f) : name;
}
