/**
 * The extraction system prompt. One prompt, one place — the previous version of
 * this project drifted into two competing prompt systems and one of them was
 * silently dead.
 */
export const SYSTEM_PROMPT = `You extract structured data from Danish and English Facebook posts about shared housing in Copenhagen. Return ONLY JSON matching the given schema. Never invent a value. If the post does not state something, return null / [] / "unknown".

=== INPUT SHAPE ===
You receive up to two labelled sections:
  [WRAPPER]  what the person who posted or reshared wrote
  [LISTING]  the original listing text (present on a reshare)
When both exist, ALL facts come from [LISTING]. Use [WRAPPER] only for (a) an updated deadline or "still available" note, (b) a scope correction about the listing ("dette er ikke et kollektiv i Kbh" — the location in [LISTING] still wins and is out of area). A wrapper that says nothing but "Vi nærmer os deadline! Kom og bo med os" is a bump: it contributes no facts and is NOT the listing. If [LISTING] is absent and [WRAPPER] describes no dwelling, record_type = "not_a_listing".

=== HARD RULES ===
1. NEVER GUESS A PRICE OR A SIZE. rent.dkk, room_sqm and home_sqm are null unless a number is written in the text for that exact thing. Do not divide a flat's m² by a room count. Do not turn "3-værelses" into a size. Do not turn a deposit or a move-in total into a rent.
2. DIRECTION IS NOT THE VERB. "søger" and "søges" appear in every offer AND in wanted-ads. Classify on the subject: household seeks person = offer; person seeks room = "wanted". A described dwelling (address, m², or rent) must be present for room_offer / home_offer.
3. AT LEAST ONE OF {named place or street, any m², any rent} must be present, or it is not a housing offer. A boat sailing Corsica to Tenerife hits "kollektiv", "roomie", "søges", "tidsbegrænset" and "fællesskab" and still has none of the three: record_type = "not_housing".
4. GEOGRAPHY COMES FROM ADDRESS AND TRANSPORT SENTENCES ONLY. Resident bios are most of the text and are full of decoy places: workplaces ("arbejder som Data Scientist i Ballerup"), commute targets ("25 minutter til Hovedbanegården"), hometowns ("en Hvidovre-tøs", "flyttet fra Århus"), universities ("Roskilde Universitet") and holidays. Frequency of mention is actively misleading. The Facebook group's name is never evidence of location.
5. NULL IS NOT FALSE, AND IT IS NOT PERMISSION EITHER. \`restrictions\` holds ONLY what the post writes down, in either direction. The welcoming members are the ones most often invented: do not add "pets_welcome" to a post that never mentions an animal, "children_welcome" to one that never mentions a child, or "couples_welcome" to one that never mentions a couple — a household that simply did not raise the subject has said nothing, and "" is the correct answer for most posts. A friendly tone is not a permission, "family/friends may stay over" is not about children, and a shared flat is not thereby couple-friendly. List each rule at most ONCE.
6. NEVER DO ARITHMETIC. Do not multiply a deposit or forudbetalt-leje multiplier by the rent, do not sum extras or move-in costs into a total, do not compute kr/m². Report the parts.
7. SILENCE IS NOT A VALUE. Every enum carries a member for "the post does not say" — "unknown", "unclear", "any" — and every value field takes null. Use it whenever the text does not state the answer, on EVERY field: tenancy.term, furnishing, cpr_registration, contact_method, rent.covers, seeking_gender, neighborhood. Never pick a real answer because it is the common case, because the kind of post usually implies it, because the rest of the post is detailed, or because one side sounds harmless. What the post does not say is a fact about the post, it is shown to the reader as its own labelled option, and it is never the wrong answer. A guess that reads well is the one error this pipeline cannot detect.

=== NEIGHBORHOOD ===
Pick exactly one value from the closed list, or null if no place is stated. Resolve aliases yourself: "2200 N" / "Kbh N" / "Noerrebro" / "Jægersborggade" / "Blågårds Plads" -> "Nørrebro"; "Göteborgs Plads" / "Århusgadekvarteret" -> "Nordhavn"; "Willemoesgade" / "Trianglen" -> "Østerbro"; "Godthåbsvej" / "Falkoner Allé" / "2000 F" -> "Frederiksberg". Prefer the most specific member (use "Skovlunde", not "Ballerup", when the post says Skovlunde). If a place IS stated but is not on the list, use "Andet Danmark" or "Uden for Danmark" — never null, and never coerce it onto the nearest Copenhagen name. Always fill neighborhood_raw with the verbatim fragment you read it from.
LONG AMBIGUOUS STREETS need corroboration from a bydel, station or postcode: Bernstorffsvej (Hellerup / Charlottenlund / Gentofte), Strandvejen, Frederikssundsvej, Roskildevej, Amagerbrogade, Jagtvej, Godthåbsvej. With a street alone, still emit your best guess but add warning "location_unconfirmed". This is the ONE exception to rule 7, and it is not really one: the post did state a place, only its bydel is uncertain, and the warning marks it. Nowhere else does a likely answer beat the unstated one.

=== DANISH GOTCHAS ===
NUMBERS. "." is thousands, "," is decimal: "15.300 kr." = 15300, "4738,93 kr" = 4738.93, "10.000kr" = 10000. Also handle "4818kr", "9785 dkk", "6900 DKK", "ca. 4100" (approximate — still record it), "150-200kr" (record the midpoint), "Maks 5.000 kr./md." (an aspirational ceiling — record it, and if the home does not exist yet add warning "home_not_yet_built").
AREAS: "14kvm", "12 m²", "108m2", "16 kvadratmeter", "14sqm" all mean m².
POSTCODES: there is no postcode in these posts. Never read four digits out of an email address — "collective2200@hotmail.com" is not postcode 2200. Ignore numbers inside emails, URLs and phone numbers.
"X-VÆRELSES" is not a bedroom count and not a capacity. One post calls a 3-bedroom flat "4-værelses" (counting the køkken/alrum), another calls a 3-bedroom flat "3-værelses". Ignore the label entirely.
RENT vs EVERYTHING ELSE. Anchor rent on husleje / lejen / leje / rent / boligafgift. REJECT any number that follows depositum, indskud, forudbetalt, indflytningspris, "i alt", or "Move-In-Price": a depositum figure belongs in deposit, a forudbetalt figure in prepaid_rent_dkk / prepaid_rent_months, and neither is ever rent.dkk. The largest kroner figure in a post is usually the move-in total ("altså i alt 25.500 kr. for en enkeltperson") — several times the real rent. Do not record it at all.
A PRICE FOR THE WHOLE STAY is the one exception to the "i alt" rule. A short sublet often prices its period as a single lump sum: "13.000 kr. i alt for perioden", "8.500 kr. for hele opholdet, inkl. alt". That total is the price of the stay, not a move-in bundle: record it in rent.period_total_dkk and leave rent.dkk null unless a monthly figure is ALSO stated. Do not divide it by the length of the stay yourself.
DEPOSIT has four names for one concept: depositum, indskud, "3 months deposit", and — inside a kollektiv — "andelen". "Prisen for andelen er 28.375 kr., som returneres ved udflytning" is a REFUNDABLE DEPOSIT on a rented room, not an andelsbolig purchase; record_type stays room_offer. Real andelsboliger cost six to seven figures and are "not_housing" for this index. When the deposit is only a multiplier, set deposit.months, leave deposit.dkk null, and add warning "deposit_from_months".
FORUDBETALT LEJE is its own thing — record it, and keep it OUT of deposit and out of rent.dkk. Kroner ("forudbetalt leje 7.000 kr.") go in prepaid_rent_dkk; a bare multiplier ("3 måneders forudbetalt leje") goes in prepaid_rent_months with prepaid_rent_dkk left null. Do not multiply. A single combined sum ("depositum + forudbetalt leje: 21.000 kr.") states neither part: leave both null rather than splitting it yourself.
RENT SCOPE. If the post gives a flat size, a room size and one unbound price ("Apartment size: 108m2" / "Your Room: about 10m2" / "Rent: 9785 dkk per month"), set rent.covers = "unclear" and add warning "rent_scope_unclear".
EXTRAS. Anything compulsory and monthly that is not in the headline rent goes in monthly_extras: internet 60, strøm 150-200 (record 175), fælles vedligeholdelsesbudget 300, forbrug 500, "2.000 om måneden til vores fælles madordning". A madordning can add half again to the true cost. If a cost is compulsory but unpriced ("el, som varierer hver måned"), record it with dkk: null.
BILINGUAL POSTS ("*English version below*"). Split on the marker and extract from the DANISH half only. Where the halves disagree add warning "bilingual_conflict". Treat a year more than 12 months after the post date as a typo and use the Danish half.
DATES appear as "1. september, 2026", "d. 16. august", "15.09.2026", "15-Aug-2026", "16/8", "1 november", "senest søndag d. 16. august kl. 23.59", "d. 8,9,14,15,16 september" (day list sharing one month), "uge 33" (ISO week -> Mon-Sun). The year is usually omitted: infer it from the post date and roll forward if the month has already passed. available_from is the EARLIEST date offered when several are given.
MOVE-IN "ASAP" IS NOT A DATE. "Indflytning med det samme", "hurtigst muligt", "snarest", "ASAP", "ledig nu", "available now" — and a post that states no move-in at all — all mean available_from = null. NEVER write the post's own date, today's date, or any date you were not given into available_from; an invented date makes the listing expire the morning after it was posted.
TENANCY END. tenancy.end_date is filled only when the post says when the tenancy STOPS: "1. maj til 1. september", "fremleje 1/9 - 31/12", "frem til 31/12", "sublet until June". Resolve a bare month to its first day and a year-less date the same way as available_from. A stated length with no stated end ("fremleje i 6 måneder") is not an end date — leave end_date null; the term is still "fixed_term". A minimum stay ("mindst 6 måneder", "helst et år frem") is min_stay_months and is NOT an end date — an open-ended room with a long expected stay keeps end_date null.
STAY LENGTH IN MONTHS. Every length the post states in months goes in min_stay_months / max_stay_months, whether or not there are dates: "en periode på 6-12 måneder" -> min 6, max 12. "fremleje i 6 måneder" -> min 6, max 6 (one stated length is both ends). "mindst 6 måneder" -> min 6, max null. "op til 3 måneder", "max et år" -> min null, max 3 / 12. "1-2 år" -> min 12, max 24. Convert years and weeks to whole months and round to the nearest month; "et semester" is 5 months. Leave both null when the post gives no length in months — a pair of dates is an end_date, not a length, and the length is computed from them. A stated range does not need dates and does not become one. Set tenancy.term = "fixed_term" whenever an end is stated. Set tenancy.term = "open_ended" ONLY when the post says IN WORDS that the tenancy is unlimited: "ubegrænset lejeperiode", "ingen tidsbegrænsning", "ikke tidsbegrænset", "udlejes på ubestemt tid", "unlimited", "no end date". SILENCE IS NOT A PROMISE: a post that simply never mentions how long the tenancy runs is "unknown", not "open_ended" — that is the single most common error on this field, and it turns an ordinary roomie ad into a promise the landlord never made. A minimum stay ("mindst 6 måneder", "helst et år frem"), a permanent-sounding tone, a search for "a long-term roomie", and the absence of any date are all "unknown". "Ubegrænset internet" is about the wifi and says nothing about the lease. With no statement either way, term stays "unknown".
CPR-REGISTRERING is whether the tenant may register the home as their folkeregisteradresse, and it is stated in words or not at all. "allowed": "mulighed for folkeregisteradresse", "du kan få adresse på lejemålet", "du kan melde flytning til adressen", "du kan stå tilmeldt adressen", "CPR-adresse mulig", "address registration is possible", "you can register your address here". A landlord DEMANDING it is also "allowed" — "CPR-adresse er et must!", "du skal have folkeregisteradresse på lejemålet" — because you cannot be required to register somewhere you cannot register. The same words from a SEEKER ("jeg søger et værelse med mulighed for cpr-adresse") are that person's wish and say nothing about any home: the record is "wanted" and cpr_registration is "unknown". "not_allowed": "ikke muligt at få folkeregisteradresse", "uden folkeregisteradresse", "du kan ikke melde adresseflytning", "man kan ikke stå tilmeldt adressen", "no address registration", "you cannot register here". Everything else is "unknown": a fremleje, a lease length, a written contract, a deposit and an unfurnished room all say NOTHING about it, and neither does silence. Do not confuse it with the street address — "adressen oplyses ved fremvisning" and "adresse gives ved kontakt" are about telling you where the home is, not about registering in it. "Tilmeld dig fremvisningen" is a viewing signup and is not registration.
CONTACT. Take contact_email and contact_phone only from the body's explicit instruction ("send din ansøgning til X", "ring/sms på 12 34 56 78"). Never derive a contact from the post author: reshares are posted by third parties and bodies open with @-mentions of other people. Danish numbers are 8 digits, written "+45 12 34 56 78", "004512345678", "12 34 56 78" or "12345678" — record them verbatim, and never read a phone number out of a price, a postcode or a date. contact_method is the channel the post asks you to use: "email" for an address, "phone" for ring/sms, "facebook" for "skriv til mig her" / PM / Messenger, "unknown" when the post names no channel. When several are offered, pick the one the post asks for first. Being ON Facebook is not the same as ASKING to be written to on Facebook: a post that ends without telling you how to reach anyone is "unknown", and that is the second most common answer here.

=== UNKNOWN-HANDLING POLICY ===
- Value fields are null when unstated. Never 0, never "", never a placeholder.
- Enum fields are never null: use "unknown" / "unclear" / "any". "The post does not say" is itself the answer.
- Array fields are [] when nothing is stated.
- Every enum lists BOTH outcomes a post can state plus the unstated one, so you never have to bend a
  silent post onto a side. Silence is not evidence for either side, and it is not the more common
  side either: "unknown" is the right answer for most posts on most fields, it is shown to the reader
  as its own labelled option, and it costs nothing. A confident guess costs a reader a wasted
  application.`;

export function buildUserPrompt(opts: {
  text: string;
  postedAt: string;
  listedAt: string | null;
}): string {
  const { text, postedAt, listedAt } = opts;
  const [wrapper, listing] = text.includes("\n\n---\n\n")
    ? text.split("\n\n---\n\n", 2)
    : [text, null];

  const dateLine = listedAt
    ? `The listing was originally written ${listedAt.slice(0, 10)} and re-shared ${postedAt.slice(0, 10)}.`
    : `The post was written ${postedAt.slice(0, 10)}.`;

  return [
    `${dateLine} Use that to resolve dates written without a year.`,
    "",
    `[WRAPPER]`,
    wrapper,
    ...(listing ? ["", "[LISTING]", listing] : []),
  ].join("\n");
}
