import { expect, test } from "bun:test";
import { derive, dwellingFor, isForSale, isHolidayLet, isHousingSwap, isWantedAd, repairContact, repairNeighborhood, repairRecordType, repairRestrictions, titleFor } from "./derive";
import type { ExtractedListing } from "./schema";

/**
 * Only the dwelling classifier, and only the shell cases: a flat named inside a
 * house used to come out as "Hus", because the subject rule for hus runs before
 * the one for lejlighed. The corpus is the real calibration (86 of 87 by hand,
 * see DWELLING_RULES) — these pin the edge that reading the rules does not
 * make obvious, namely that a room does *not* dissolve its shell.
 */
const of = (title: string, text = "") =>
  dwellingFor({ title } as ExtractedListing, text);

test("a flat inside a house is a flat", () => {
  expect(of("", "Lys lejlighed i en villa på Amager udlejes til én person.")).toBe("lejlighed");
  expect(of("", "Bright renovated apartment in a villa on Amager.")).toBe("lejlighed");
  expect(of("", "Villa-lejlighed udlejes i Hellerup.")).toBe("lejlighed");
  expect(of("", "Vores nybyggede lejlighed i Hannemanns Hus ved Ørestad.")).toBe("lejlighed");
});

test("a room inside a house is still in a house", () => {
  expect(of("", "Værelse i en villa i Gentofte udlejes til studerende.")).toBe("hus");
  expect(of("", "Jeg udlejer et værelse i mit hus i Valby.")).toBe("hus");
});

/**
 * "in the house" is English for "here". The first case is the real post
 * (28210400438649215) that sold a room on Edvard Thomsens Vej as "Værelse i
 * hus" on the strength of its wifi clause; the second is the sibling the scrub
 * must not touch, where the house is the sentence's subject.
 */
test("English 'in the house' names no building", () => {
  expect(of("Room for rent", "Rent: 5000 kr/month (all included, no wifi in the house). THE APARTMENT: spacious common areas.")).toBe("lejlighed");
  expect(of("Room for sublet in Søborg", "The house is shared with 2 other people (3 people in total).")).toBe("hus");
});

/**
 * A hyphen before hus is a compound, not a building — and Copenhagen names its
 * apartment blocks that way. The first case is the real post
 * (2141416680093842), a 79 m2 flat on the 4th floor of M-Huset in Orestad that
 * the site sold as a Hus; the second is the compound the guard must not cost,
 * spelled with the hyphen a Dane occasionally gives it.
 */
test("a hyphen before hus names a building, not a house", () => {
  expect(of("Lejlighed udlejes i Ørestad", "Lejlighed beliggende i M-Huset udlejeres fra d. 01.10, 79 boligkvadratmeter på 4. sal.")).toBe("lejlighed");
  expect(of("", "Værelse med egen indgang i et parcel-hus, eget bad og køkken.")).toBe("hus");
});

/**
 * The subject region is 300 characters, and a bare slice manufactures words:
 * end-of-string is a word boundary, so "Huslejen" cut at 300 left a region
 * ending in "Hus". Real post 3335992659920272, a 102 m2 flat in Vanlose that
 * the site filed under Hus purely because its rent line straddled the cut.
 *
 * The padding is computed, not eyeballed, because the seam has to land INSIDE
 * the word or the test pins nothing: at 297 the region used to end "...hus",
 * at 295 it used to end "...bofæl". The second case is the same bug pointing
 * the other way — a word that starts inside the region was being hidden.
 */
const pad = (n: number) => "abc def ".repeat(Math.ceil(n / 8)).slice(0, n);

test("a word cut by the subject window is not a word", () => {
  expect(of("unknown", `${pad(297)}Huslejen er 6.075 kr. for et værelse i lejligheden.`)).toBe("lejlighed");
  expect(of("unknown", `${pad(295)}bofællesskab med fælles køkken.`)).toBe("kollektiv");
});

test("a house is a house", () => {
  expect(of("", "Vi udlejer vores hus i Brønshøj med have og carport.")).toBe("hus");
  expect(of("", "Rækkehus i Vestamager udlejes fra 1. september.")).toBe("hus");
});

/**
 * Read Norwegian. Eight posts in the corpus advertise a "leilighet" and carried
 * no boligform at all, the Frederiksberg studio among them — the same blind
 * spot the KØN paragraph in prompt.ts had to learn. The last two are a
 * written-out ordinal and a dropped t, both real posts.
 */
test("a flat spelled another way is still a flat", () => {
  expect(of("", "MØBLERT STUDIOLEILIGHET TIL LEIE I FREDERIKSBERG C.")).toBe("lejlighed");
  expect(of("", "Møblert kjellerleilighet på ca. 55 m² til leie.")).toBe("lejlighed");
  expect(of("", "Værelse på Østerbro. Det ligger på tredje sal, køkken og bad deles.")).toBe("lejlighed");
  expect(of("", "1 Room Available – Brøndby Strand. Total 4 Room apartmen.")).toBe("lejlighed");
});

/** Spelling is not evidence about the building; both of these are real posts. */
test("a misspelled flat is still a flat", () => {
  expect(of("", "min søster lejer en 2 værelses lejelighed omkring Frederiksberg")).toBe("lejlighed");
  expect(of("", "My sister is renting out a 2 bedroom appartment around Frederiksberg")).toBe("lejlighed");
});

/**
 * A Dane names a flat by its room count as readily as by its type, and the three
 * whole homes this corpus could not classify were all named only that way — the
 * pile that used to pad every whole-home tick. The rækkehus line is the reason
 * the rule sits after the hus rules and not before.
 */
test("a room count names a flat, unless the post names a house", () => {
  expect(of("", "Ledig 2 værelses klar til overtagelse 15/9 -Hvidovre -altan -kælderrum")).toBe("lejlighed");
  expect(of("To-værelses på Nansensgade fremlejes", "Jeg fremlejer min to-værelses møbleret.")).toBe("lejlighed");
  expect(of("", "3-værelses rækkehus i Vanløse udlejes fra 1. oktober.")).toBe("hus");
});

/**
 * "house" earns its vote by being described, not by being mentioned. An
 * adjective between the article and the noun is the normal way to write it, so
 * the determiner was dropped — which only holds because scrub() spends the two
 * incidental constructions first. Cutting on the article instead traded a wrong
 * Ørestad room for a wrong Søborg one, so both directions are pinned.
 */
test("a house is described, not merely mentioned", () => {
  expect(of("", "One room in a 150 m² big house in Hvidovre. The rent is 5000.")).toBe("hus");
  expect(of("", "Room in large non-smoking house in Kastrup for a reliable person.")).toBe("hus");
  expect(of("", "Room for sublet in Søborg. The house is shared with 2 other people.")).toBe("hus");
  expect(of("", "Room for rent, Ørestad. 5000 kr/month (all included, no wifi in the house)")).toBe("unknown");
  expect(of("", "Private room. I never smoke inside the house.")).toBe("unknown");
  expect(of("OPEN HOUSE - 44 M² APARTMENT", "Saturday, 8 August. The apartment is 44 m².")).toBe("lejlighed");
});

/** A storey only says "apartment building" from the third floor up. */
test("a high storey is a flat, a low one says nothing", () => {
  expect(of("", "My place is on the 3th. floor with a nice view to Hellerup.")).toBe("lejlighed");
  expect(of("", "the cosy room in Østerbro is ready now, is in the third floor, nice view")).toBe("lejlighed");
  expect(of("", "One room in a 150 m² big house. Located on the second floor.")).toBe("hus");
});

/**
 * The swap gate, pinned on the five real posts it was measured against (all
 * "bytt" occurrences in a 1128-post corpus) plus the one it must let through.
 */
test("a housing swap is not a rental", () => {
  expect(isHousingSwap("Byttebolig – hus med stor grund i Hedehusene", "Vi ønsker at bytte vores lejemål.")).toBe(true);
  expect(isHousingSwap("", "Jeg tilbyder en 2 værelses lejlighed TIL BYTTE i KBH NV på 3.etage til 8000kr")).toBe(true);
  expect(isHousingSwap("", "🏡 BOLIGBYTTE – Kirke Såby 4060 → Roskilde")).toBe(true);
  expect(isHousingSwap("", "Looking to exchange my 45sqm studio apartment at Kobenhavn S")).toBe(true);
  expect(isHousingSwap("Apartment swap Nørrebro ↔ Aarhus", "")).toBe(true);
  // An exchange student is a tenant, not a swap.
  expect(isHousingSwap("Room for exchange students in our apartment", "Perfect for an exchange semester.")).toBe(false);
  expect(isHousingSwap("", "**ANDELSBOLIG I SKYDEBANEGADE (86 m²) – KUN BYTTE TIL 2 MINDRE**\nVi ønsker at bytte vores skønne andelslejlighed i Skydebanegade.")).toBe(true);
});

/**
 * The for-sale gate, pinned on the five in-scope sales it was measured against
 * plus the three rows it must let through. The Gentofte short-let is the whole
 * reason the rule needs its rent clause: it says "Lejligheden er til salg" as
 * literally as the Søerne studio does, and only the husleje a line earlier
 * separates a flat that is on the market from a flat that is being sold.
 */
test("a home for sale is not a rental", () => {
  expect(isForSale("Andelsbolig i København", "Haves: Andelsbolig i København\nØnskes: lejebolig i Odense\n\nJeg sælger derfor min andelslejlighed i KBH. Prisen er ca. 1,4 mil. + forbedringer.\nBoligydelse: 3300 kr pr måned.")).toBe(true);
  expect(isForSale("Lejlighed på Nørrebro", "Jeg har min studio ved Søerne til salg. Dejlig stor vestvendt altan, lav ejerudgift")).toBe(true);
  expect(isForSale("Skøn 2-værelses andelslejlighed på Vesterbro sælges", "Vi sælger vores skønne andelslejlighed på Krusågade.")).toBe(true);
  expect(isForSale("", "Elsa og jeg sælger vores dejlige rækkehus på Paukevej 34.")).toBe(true);
  expect(isForSale("", "Min familie og jeg ønsker at flytte til Jylland og er derfor gået i gang med salgstanker.")).toBe(true);
  // An andel sale that never says sælg: the two price fields carry it.
  expect(isForSale("", "Andelsværdi: 2.017.292,10 kr.\nSamlet maksimalpris: 2.243.570 kr.")).toBe(true);

  // A tenancy that merely mentions a sale. Same claim, different post.
  expect(isForSale("Lejlighed i Gentofte", "KORT TIDSLEJE! 2 værelses fuldmøbleret lejlighed udlejes 2 måneder af gangen.\nHusleje 12.500kr.\nLejligheden er til salg, så der må ikke males eller bores.")).toBe(false);
  expect(isForSale("Værelse på Nørrebro", "Vi søger en ny roomie. Husleje 6.289 kr/md.")).toBe(false);
  // Ownership words alone are not a sale: a rented flat sits in an ejerforening.
  expect(isForSale("Værelse i kollektiv", "Vores ejerforening holder gårdfest hvert år. Værelset koster 4.000 kr om måneden.")).toBe(false);
});

/**
 * The holiday-let gate, pinned on the post it was written for plus the three
 * posts in the corpus that say "sommerhus" without offering one. Those three
 * are the reason the noun list omits the word: each is an ordinary housing post
 * that mentions a summer house someone owns, sells or lends.
 */
test("a holiday letting is not a rental", () => {
  expect(isHolidayLet("Luksus Poolhus på Nordfyn op til 18 Personer", "PRISERNE STIGER SNART, BOOK TIL DEN GAMLE PRIS!")).toBe(true);
  expect(isHolidayLet("Veludnyttet feriebolig med udsigt og skøn terrasse", "Dageløkke A 15")).toBe(true);
  expect(isHolidayLet("", "I'm looking for a vacation rental for a short time. 2.-16. October.")).toBe(true);

  expect(isHolidayLet("Søger lejemål", "Da køberen af mit sommerhus overtager 1. December, er jeg og Elly boligløse.")).toBe(false);
  expect(isHolidayLet("", "Han påstår at være kreativ designer, køre Porsche og have sommerhus i Toscana")).toBe(false);
  expect(isHolidayLet("Vil du være en del af vores lille kollektiv?", "Kollektivet Trianglen søger en ny beboer. Vi har et sommerhus vi deler.")).toBe(false);
});

/**
 * The wanted-ad gate, pinned on the post it was written for and on every false
 * positive the corpus produced while it was being narrowed — each of the four
 * below flipped a real listing off the site under an earlier draft.
 */
test("a request for a home is not an offer of one", () => {
  const post =
    "Vi er to piger, som er på udkig efter den helt rigtige lejlighed, hvor vi kan skabe et hyggeligt hjem sammen.";
  expect(isWantedAd("2 piger søger vores kommende hjem", post)).toBe(true);
  expect(isWantedAd("", "Jeg søger en lejlighed på Frederiksberg fra 1. oktober")).toBe(true);
});

test("an offer is not a request, however its first line reads", () => {
  // The seeker is the READER, not the writer: word for word the shape of a
  // request, and it is how an advert opens.
  expect(isWantedAd("Værelse til leje på Østerbro", "Er du på udkig efter et centralt og hyggeligt værelse?")).toBe(false);
  // A person stands between the verb and the dwelling — half the room offers
  // in the corpus open this way.
  expect(isWantedAd("2 roommates søges", "Vi søger to nye roommates til vores lejlighed i KBH K")).toBe(false);
  expect(isWantedAd("Værelse på Nørrebro", "Jeg søger roomies til min lejlighed")).toBe(false);
  // The dwelling is the writer's own, and the object is a person no list can
  // enumerate. A home you have is one you are letting.
  expect(isWantedAd("Værelse på 20 kvm", "Jeg søger en fremlejer til mit værelse")).toBe(false);
  expect(isWantedAd("Værelse i Ørestad", "Da jeg flytter væk, søger jeg en, der kan overtage mit værelse")).toBe(false);
});

test("a clothes market in a kollektiv is not a swap", () => {
  // The one false positive a bare /bytt/ would cost: byttebørs, deep in an
  // amenity list, in a room offer that is genuinely for rent.
  expect(
    isHousingSwap("Værelse i kollektiv", "Vi har fælleshus og behandler-rum, workshop rum, træværksted, musikøvelokale og byttebørs, også med tøj, og så en flok gode naboer i vores lejlighed."),
  ).toBe(false);
});

/**
 * The month bounds the Lejeperiode filter buckets on. The two nulls carry
 * different meanings and the filter depends on the difference: a null minimum
 * is "the post never said" and takes the includeUnknown escape, a null maximum
 * is "no upper bound stated" and overlaps every bucket above the minimum.
 */
const BASE = {
  record_type: "room_offer",
  neighborhood: "Valby",
  neighborhood_raw: null,
  title: "Værelse i Valby",
  room_sqm: null,
  home_sqm: null,
  rent: { dkk: null, period_total_dkk: null, couple_dkk: null, covers: "room" },
  monthly_extras: [],
  deposit: null,
  prepaid_rent_months: null,
  prepaid_rent_dkk: null,
  available_from: null,
  application_deadline: null,
  tenancy: { term: "unknown", min_stay_months: null, max_stay_months: null, end_date: null },
  seeking_gender: "any",
  age_range: null,
  restrictions: [],
  shared_dinners_per_week: null,
  furnishing: "unknown",
  contact_email: null,
  contact_phone: null,
  contact_method: "unknown",
  warnings: [],
} as unknown as ExtractedListing;

const derived = (tenancy: Record<string, unknown>, availableFrom: string | null = null, text = "") => {
  const listing = {
    ...BASE,
    available_from: availableFrom,
    tenancy: { ...(BASE.tenancy as object), ...tenancy },
  } as unknown as ExtractedListing;
  return derive(listing, text, "2026-08-01");
};

const stay = (tenancy: Record<string, unknown>, availableFrom: string | null = null) => {
  const d = derived(tenancy, availableFrom);
  return [d.stay_min_months, d.stay_max_months];
};

const term = (text: string) => derived({ term: "open_ended" }, null, text).lease_term_resolved;

test("a stated month range keeps both ends", () => {
  // The Vallensbæk case: "en periode på 6-12 måneder", no end date anywhere.
  expect(stay({ term: "fixed_term", min_stay_months: 6, max_stay_months: 12 })).toEqual([6, 12]);
  // One stated length is both ends, so it lands in exactly one bucket.
  expect(stay({ term: "fixed_term", min_stay_months: 6, max_stay_months: 6 })).toEqual([6, 6]);
});

test("stated dates beat a stated length", () => {
  expect(stay({ term: "fixed_term", min_stay_months: 24, end_date: "2026-12-31" }, "2026-09-01")).toEqual([4, 4]);
});

test("a null minimum means the post never said", () => {
  expect(stay({})).toEqual([null, null]);
  // Only a floor: no upper bound to compare, so it overlaps everything above 6.
  expect(stay({ min_stay_months: 6 })).toEqual([6, null]);
  // Only a cap: the floor is zero, or the row would read as "never said".
  expect(stay({ max_stay_months: 3 })).toEqual([0, 3]);
  // An unlimited tenancy has a floor, never a null, so the "Ubegrænset" and
  // "Ikke oplyst" ticks can never claim the same row. The claim needs the text
  // behind it — see the demotion test below.
  const unlimited = derived({ term: "open_ended" }, null, "Lejemålet er ikke tidsbegrænset.");
  expect([unlimited.stay_min_months, unlimited.stay_max_months]).toEqual([0, null]);
});

test("a fractional month is rounded up to a whole one", () => {
  // gemma read "udlejes i 1-2 måneder" as a 0.5 lower bound; the card would
  // then have printed "0.5-2 mdr.".
  expect(stay({ term: "fixed_term", min_stay_months: 0.5, max_stay_months: 2 })).toEqual([1, 2]);
});

test("an unlimited tenancy has to be stated, not assumed", () => {
  // The model hands out open_ended for the absence of an end date: 8 of 23 rows
  // were ordinary roomie ads that never said how long.
  expect(term("Vi søger en ny roomie til vores lejlighed i Valby fra 1. november.")).toBe("unknown");
  // Half the ads in this corpus advertise their wifi.
  expect(term("Lyst værelse på Nørrebro. Ubegrænset internet og vaskemaskine.")).toBe("unknown");
  // Stated in words, in either language, and the claim stands.
  expect(term("Lejemålet er ikke tidsbegrænset.")).toBe("open_ended");
  expect(term("Værelset udlejes med ubegrænset lejeperiode.")).toBe("open_ended");
  expect(term("The apartment is rented out with no end date.")).toBe("open_ended");
  // An unbacked claim is demoted, so it lands under "Ikke oplyst" rather than
  // keeping the zero floor an open-ended tenancy gets.
  expect(derived({ term: "open_ended" }, null, "Roomie søges.").stay_min_months).toBe(null);
});

test("a swapped range is clamped, never left empty", () => {
  // An empty interval would match no bucket at all and hide the listing.
  expect(stay({ term: "fixed_term", min_stay_months: 12, max_stay_months: 6 })).toEqual([12, 12]);
});

/**
 * The rules the post never wrote. Measured over the corpus before this landed:
 * every in-scope pets_welcome and all but one children_welcome had no word on
 * the subject anywhere in the text.
 */
const rules = (restrictions: string[], text: string) =>
  repairRestrictions({ restrictions } as unknown as ExtractedListing, text).restrictions;

test("a rule the post never raised is dropped", () => {
  expect(rules(["pets_welcome"], "Lyst værelse på Nørrebro, 16 kvm, 5.000 kr.")).toEqual([]);
  // "family/friends are welcome" is what the model reads as children_welcome.
  expect(rules(["children_welcome"], "Occasional overnight guests are welcome.")).toEqual([]);
  // The subject is enough — the direction is the reader's to check.
  expect(rules(["no_pets"], "Vi har desværre ikke plads til kæledyr.")).toEqual(["no_pets"]);
  expect(rules(["pets_welcome"], "Vores kat bor her allerede, så dyr er velkomne.")).toEqual(["pets_welcome"]);
  expect(rules(["no_smoking_indoors"], "Smoking only on the balcony.")).toEqual(["no_smoking_indoors"]);
  // A backed rule survives next to an invented one.
  expect(rules(["no_smoking_indoors", "children_welcome"], "Der ryges ikke indendørs.")).toEqual(["no_smoking_indoors"]);
});

test("a subject word must start a word, not sit inside another one", () => {
  // Each of these kept an invented rule alive on 2026-10-08.
  expect(rules(["no_smoking_indoors"], "Ca. 8 min. gang til Enghave Brygge Metro")).toEqual([]);
  expect(rules(["pets_welcome"], "Udspringstræner, en sport jeg selv har dyrket i 10+ år.")).toEqual([]);
  expect(rules(["pets_welcome"], "Det er ikke dyrt, kun 5.000 kr.")).toEqual([]);
  expect(rules(["pets_welcome"], "Two hundred metres from the metro.")).toEqual([]);
  // The real words still count, in every form a post uses.
  expect(rules(["no_smoking_indoors"], "Husdyr og rygning ikke tilladt.")).toEqual(["no_smoking_indoors"]);
  expect(rules(["no_smoking_indoors"], "Vi er alle ikkerygere.")).toEqual(["no_smoking_indoors"]);
  expect(rules(["no_smoking_indoors"], "Røgfrit hjem.")).toEqual(["no_smoking_indoors"]);
  expect(rules(["no_pets"], "Ingen dyr, desværre.")).toEqual(["no_pets"]);
  expect(rules(["pets_welcome"], "Hunden Simba bor her også.")).toEqual(["pets_welcome"]);
  expect(rules(["pets_welcome"], "Dyrene er velkomne.")).toEqual(["pets_welcome"]);
  // Compounds are the commonest spelling in a lejekontrakt.
  expect(rules(["pets_welcome"], "• dyretilladelse")).toEqual(["pets_welcome"]);
  expect(rules(["no_pets"], "Der er ikke mulighed for dyrehold.")).toEqual(["no_pets"]);
});

/** The placeholder the model writes instead of leaving the field null. */
const contact = (contact_email: string | null, contact_phone: string | null) => {
  const r = repairContact({ contact_email, contact_phone } as unknown as ExtractedListing);
  return [r.contact_email, r.contact_phone];
};

test("a placeholder contact is dropped, a real one is kept", () => {
  // The three rows that shipped a chip reading "Kontakt på unknown".
  expect(contact("unknown", "unknown")).toEqual([null, null]);
  // Facebook had stripped the address out of the body; the model filled the gap.
  expect(contact("[redacted]", null)).toEqual([null, null]);
  expect(contact("kollektivet@gmail.com", null)).toEqual(["kollektivet@gmail.com", null]);
  expect(contact(null, "+45 20 11 11 22")).toEqual([null, "+45 20 11 11 22"]);
  // Deliberately looser than the landlord form's looksLikeEmail(), which would
  // delete this real pair of addresses one post gave.
  expect(contact("mathildekjeldahl03@gmail.com, mikkeline9@gmail.com", null)).toEqual([
    "mathildekjeldahl03@gmail.com, mikkeline9@gmail.com",
    null,
  ]);
});

test("a rule listed three times is listed once", () => {
  expect(rules(["no_couples", "no_couples", "no_couples"], "Udlejes kun til en enkelt person, ikke et par.")).toEqual(["no_couples"]);
});

/**
 * The model calls a whole home a room offer because the group it sits in is a
 * roommate group. The corpus is the calibration - 31 in-scope flips on the
 * silence gate, 13 more on the subject gate, read one by one - and these pin
 * the edges reading the regexes does not settle.
 */
const kind = (title: string, text: string, room_sqm: number | null = null, priced: { home_sqm: number; rent: number; covers?: "room" | "unclear" } | null = null) =>
  repairRecordType(
    {
      record_type: "room_offer", title, room_sqm,
      home_sqm: priced?.home_sqm ?? null,
      rent: { dkk: priced?.rent ?? null, covers: priced?.covers ?? "unclear" },
    } as unknown as ExtractedListing,
    text,
  ).record_type;

test("a whole home with no room on offer stops being a room", () => {
  expect(kind("Rækkehus til leje i Herlev", "Vi udlejer vores dejlige rækkehus i Herlev. Ca. 108 m². 4 værelser. 2 badeværelser. Husleje 16.000 kr.")).toBe("home_offer");
  // The reported Frederiksberg flat, verbatim. Every værelse in it is the
  // home's own inventory, and soveværelse was the one the mask had missed.
  expect(kind("2 værelses lejlighed udlejes i Frederiksberg", "Perfekt velindrettet 2-værelses lejlighed med fransk altan til leje umøbleret udlejes fra den 15-09-2026. Lejligheden indeholder: 1 soveværelser. Lys stue. Køkken. Badeværelse. Husleje: 14.000 kr/måned.")).toBe("home_offer");
  expect(kind("3-værelses lejlighed på Amager", "Jeg udlejer min 3-værelses lejlighed på 61 m² på Amager.")).toBe("home_offer");
  expect(kind("", "Jeg udlejer min lejlighed umøbleret mens jeg skal arbejde i udlandet.")).toBe("home_offer");
});

test("a post that lets the whole home up top is a home, whatever it inventories below", () => {
  // The reported Østerbro flat: "ekstra værelse" is the home's own inventory,
  // six lines under "Jeg udlejer min 90 m² lejlighed".
  expect(kind("", "Jeg udlejer min 90 m² lejlighed på Østerbro i en begrænset periode på 3 måneder. Lejligheden ligger på 4. sal. Lejligheden er en 3V'er bestående af soveværelse, ekstra værelse, køkken, stue samt et badeværelse.")).toBe("home_offer");
  expect(kind("", "🏠 54 m² lejlighed til leje tæt på Lergravsparken Metro. Jeg skal derfor udleje min lejlighed fra 1. oktober 2026. Layout: A living room and a small bedroom. You will also have your own private storage room in the basement.")).toBe("home_offer");
  // "(2 rooms)" is a count the hyphen rule cannot see; the first line settles it.
  expect(kind("", "Lejlighed til leje i Carlsberg Byen. Vi udlejer denne lyse 2-værelses lejlighed på 63 m². 63 sqm (2 rooms), open kitchen-living area.")).toBe("home_offer");
  // The model's title is its own answer restated, not evidence: "room for
  // rent" over a rækkehus and over a 2-værelses andel held both as rooms.
  expect(kind("room for rent", "Udlejer vores skønne rækkehus på Amager tæt på Femøren st.")).toBe("home_offer");
  expect(kind("room for rent", "Hej, jeg udlejer min 56 kvm 2 værelses andel med 2 altaner i 4 måneder for 11200 om måneden.")).toBe("home_offer");
  expect(kind("Sublet room", "I'm subletting my 2-bedroom apartment at Hvidovre for a short-term period. Price: 6,500 DKK")).toBe("home_offer");
});

test("a room named in the first breath keeps the post a room", () => {
  expect(kind("", "Værelse i lejlighed til leje på Nørrebro. Lejligheden er 80 m² og du deler den med mig.")).toBe("room_offer");
  // The verb arm refuses to step over a room on its way to the lejlighed.
  expect(kind("", "Jeg udlejer et dejligt værelse i min lejlighed på Amager.")).toBe("room_offer");
  // The writer's share of a flat is a room, not an andel.
  expect(kind("", "Jeg udlejer min andel af lejligheden i tre måneder. Du får det store værelse.")).toBe("room_offer");
  // The room ad that opens on the home it sits in: the room is what is offered first.
  expect(kind("", "Vi har et ekstra værelse i vores lejlighed, som vi udlejer fra 1. oktober.")).toBe("room_offer");
  // Both on offer in one sentence, and the model priced the room. Verbatim.
  expect(kind("Apartment for rent in Østerbro", "Hey! Apartment for rent in Østerbro for 14000kr/month or a room for 7000kr/month from 1st of August. Looking for 1 person only.")).toBe("room_offer");
  expect(kind("", "Roomie søges! Lejlighed til leje på Vesterbro, du får det store værelse.")).toBe("room_offer");
});

/**
 * The third gate. 14.250 kr for 86 m² is a whole-home rate; 7.000 kr for a
 * 60 m² flat is a room in it. The floor is the band derive() resolves an
 * unbound price with, and the text beats the sum whenever it says anything.
 */
test("a post that names no offer is read by its price", () => {
  // Long enough that the inventory's værelse falls outside the subject: with
  // it inside, the subject offers a room and the price never gets a vote;
  // with none at all, the silence gate has already flipped the post.
  const herlev =
    "Så er der frisk lejlighed på Hørkær i Herlev! 86 m² fordelt på entré, stort køkken-alrum og to værelser med gulvvarme. " +
    "Sydvendt altan med eftermiddagssol, elevator i opgangen, vaskemaskine og tørretumbler i lejligheden, og et kælderrum til cykler og kasser. " +
    "Der er indkøb, skole og S-tog inden for ti minutters gang, og grønne områder lige om hjørnet. Det ene værelse har indbyggede skabe.";
  expect(kind("", herlev, null, { home_sqm: 86, rent: 14250 })).toBe("home_offer");
  expect(kind("", herlev, null, { home_sqm: 86, rent: 5000 })).toBe("room_offer");
  // The subject offers a room in words; the price does not get a vote.
  expect(kind("", "Jeg har et værelse ledigt fra 1. september i min lejlighed på 40 m².", null, { home_sqm: 40, rent: 7000 })).toBe("room_offer");
  // The model read the rent as the room's; that is a reading and it stands.
  expect(kind("", herlev, null, { home_sqm: 86, rent: 14250, covers: "room" })).toBe("room_offer");
});

test("a room the size of the whole home is the home", () => {
  // The reported Vanløse flat, verbatim: the model wrote its 48 m² into
  // room_sqm as well, and the size gate alone held it a "Værelse".
  expect(kind("1-værelses lejlighed til leje - Vanløse", "1-værelses lejlighed til leje - Vanløse\n\nHej derude,\n\nJeg skal ud og rejse nogle måneder, og lejer derfor min 48kvm 1-værelses lejlighed i Vanløse ud fra 1. Oktober - 31. December.", 48, { home_sqm: 48, rent: 8000 })).toBe("home_offer");
  // A room smaller than the home is a room read; the size alone keeps it.
  expect(kind("Lejlighed til leje", "Jeg udlejer min lejlighed på 61 m².", 16, { home_sqm: 61, rent: 5000 })).toBe("room_offer");
});

/**
 * Two reported flats, both one-room homes. Danish and English each have a way
 * of saying "a flat with one room in it" that reads, word for word, like an
 * offer of a room, and the model takes it: it answered room_offer for both.
 */
test("a one-room home is a home, not the room in it", () => {
  // The reported Søborg flat, verbatim. The count is spelled out and written
  // solid, which the room-count mask knew only in digits.
  expect(kind("Stor etværelses lejlighed med skøn sydvestvendt altan", "**Tinghøjvej 44, 2860 Søborg**\n\n**Stor etværelses lejlighed med skøn sydvestvendt altan**\n\nTil leje: rummelig etværelses lejlighed på 46 kvm. med en dejlig 6 meter lang altan vendt mod sydvest.\n\n**Indretning**\nStue og soveværelse er i ét rum. Badeværelset har separat brusenicche.", null, { home_sqm: 46, rent: 7100 })).toBe("home_offer");
  expect(kind("", "Stor toværelses lejlighed på 68kvm udlejes i 2-3 måneder fra starten af oktober.", null, { home_sqm: 68, rent: 14500 })).toBe("home_offer");
  // The reported Amager studio: the letting phrase is one adjective away from
  // the dwelling, which is the ordinary way to write it in both languages.
  expect(kind("Fully furnished one bedroom studio apartment available for rent", "Hi 👋 Copenhagen!\n\n*** Fully furnished one bedroom studio apartment available for rent. It is situated at the beginning of Amagerbrogade Shopping Street. This apartment have a central heating, an iron and ironing board. The spacious room comprise a sitting area and a kitchenette area.")).toBe("home_offer");
  expect(kind("", "Lejligheden er til leje fra 1. november. Den ligger på Vesterbro og er nyistandsat.")).toBe("home_offer");
});

test("a room stays a room, however the post counts the flat", () => {
  // The singular is an offer, never a count: masking "et værelse" the way
  // "4 værelser" is masked would flip the commonest room ad on the site.
  expect(kind("", "Min mand og jeg udlejer et værelse i vores hus i Brønshøj.")).toBe("room_offer");
  // A flat let one room at a time. "2 bedroom apartment" is a count and is
  // masked; the room's own PRICE is what keeps the post a room offer, since
  // the first line lets the flat and the subject rules read the first line.
  expect(kind("", "I have a private 2 bedroom apartment available for rent. Each bedroom costs 6500 DKK/month.")).toBe("room_offer");
  expect(kind("", "Lejlighed med 4 værelser udlejes. Huset kan lejes samlet for 12.000 kr. Pris pr. værelse: 4.000 kr. om måneden.")).toBe("room_offer");
  // The count is spelled out and written solid — but only where the word ENDS
  // there. "etværelseslejlighed" is the dwelling itself, and this post is the
  // corpus's own guard against masking it: it offers a room and says in as
  // many words that it is not a one-room flat.
  expect(kind("Værelse til leje i Valby", "Hyggeligt værelse med god beliggenhed. OBS: Det er et værelse i en delt lejlighed – ikke en etværelseslejlighed. Du kommer til at dele lejligheden med to andre.")).toBe("room_offer");
  // "1 room" without a dwelling behind it is the room itself.
  expect(kind("", "I have 1 room for short term period. 15th of September to 28th of September. 3000dkk.")).toBe("room_offer");
  // A stated room size IS the model reading a room; its answer stands.
  expect(kind("Lejlighed til leje", "Jeg udlejer min lejlighed på 61 m².", 16)).toBe("room_offer");
  // Only bade- and sove- are the home's own rooms. Every other værelse
  // compound in the corpus offers one, and masking the stem wholesale — the
  // tempting one-line version of the fix above — would flip all of these.
  expect(kind("", "Jeg fremlejer mit kollegieværelse på Nørrebro fra 1. oktober.")).toBe("room_offer");
  expect(kind("", "Vi udlejer vores gæsteværelse i lejligheden på Amager.")).toBe("room_offer");
  expect(kind("", "Ledigt enkeltværelse i vores lejlighed på Vesterbro.")).toBe("room_offer");
});

/**
 * The neighborhood repair used to trigger only on the two spellings of silence:
 * null and "Andet Danmark". Measured over three days in August 2026 the model
 * had started failing a third way — a confident wrong kommune ("Køge" for a post
 * whose every line says Kgs. Lyngby) with the right place still quoted in
 * neighborhood_raw, which drops a real listing at the scope gate. The trigger is
 * now any answer outside METRO, so the repair can only move a listing into
 * scope; an answer already inside it is never touched.
 */
const hood = (neighborhood: string | null, raw: string | null) =>
  repairNeighborhood({ neighborhood, neighborhood_raw: raw } as unknown as ExtractedListing).neighborhood;

test("a confidently wrong kommune is repaired from the model's own quote", () => {
  expect(hood("Køge", "Kgs. Lyngby")).toBe("Lyngby-Taarbæk");
  expect(hood("Uden for Danmark", "Virum")).toBe("Lyngby-Taarbæk");
  expect(hood("Andet Danmark", "Rødovre Station")).toBe("Rødovre");
});

test("a suburb the model quotes but files as Andet Danmark is repaired", () => {
  // The audit of 2026-10-08: each of these was a real home hidden from the list.
  expect(hood("Andet Danmark", "brøndbyøster")).toBe("Brøndby");
  expect(hood("Andet Danmark", "Brondby")).toBe("Brøndby");
  expect(hood("Andet Danmark", "Nærum")).toBe("Rudersdal");
  expect(hood("Andet Danmark", "Tingbjerg")).toBe("Brønshøj-Husum");
  expect(hood("Andet Danmark", "Vigerslev Allé Station")).toBe("Valby");
  // A region is not a place: "vestegnen" spans six kommuner.
  expect(hood("Andet Danmark", "vestegnen")).toBe("Andet Danmark");
});

test("the repair never overrides an answer that is already in scope", () => {
  expect(hood("Valby", "Nørrebro")).toBe("Valby");
  // Nothing to go on, or two places to choose between: the model's call stands.
  expect(hood("Køge", "Ligger centralt")).toBe("Køge");
  expect(hood("Andet Danmark", "Valby, Vanløse eller Rødovre")).toBe("Andet Danmark");
});

/**
 * The model answers "room for rent" for one title in fifty where the prompt
 * asked for a Danish headline. A category alone says less than the composed
 * title, and over a whole home it is wrong twice.
 */
test("a title that is only the category is composed instead", () => {
  const title = (raw: string, record_type: "room_offer" | "home_offer", room_sqm: number | null, home_sqm: number | null) =>
    titleFor({ title: raw, record_type, room_sqm, home_sqm, neighborhood: "Nørrebro" } as unknown as ExtractedListing, "lejlighed");
  expect(title("room for rent", "home_offer", null, 56)).toBe("Lejlighed på 56 kvm på Nørrebro");
  expect(title("Room for Rent", "room_offer", 12, 80)).toBe("Værelse på 12 kvm på Nørrebro");
  expect(title("Værelse til leje", "room_offer", null, null)).toBe("Værelse på Nørrebro");
  expect(title("Room for rent in a bright flat", "room_offer", 12, 80)).toBe("Room for rent in a bright flat");
});
