import { NEIGHBORHOODS, type ExtractedListing, type Neighborhood } from "./schema";

/**
 * Kommune per neighborhood, so "everything in Københavns Kommune" is one
 * filter. Keyed on the enum value rather than a display string — the previous
 * project kept two key conventions for the same map and it caused bugs.
 * Only the entries that differ from the neighborhood itself: the lookup falls
 * back to the neighborhood, so Frederiksberg needs no row.
 * Mirrored as KOMMUNE_OF in public/index.html, where the filter groups the
 * område list by kommune — a new entry here needs the same entry there, or the
 * filter shows the område under the wrong kommune.
 */
const KOMMUNE: Partial<Record<Neighborhood, string>> = {
  "Indre By": "København", Christianshavn: "København", Vesterbro: "København",
  "Nørrebro": "København", "Østerbro": "København", Nordhavn: "København",
  "Bispebjerg / Nordvest": "København", "Brønshøj-Husum": "København",
  "Vanløse": "København", Valby: "København", Sydhavn: "København",
  Amager: "København", "Islands Brygge": "København", "Ørestad": "København",
  Hellerup: "Gentofte", Skovlunde: "Ballerup",
};

/** The same lookup for a single name — the `kommune=` filter expands through it. */
export const kommuneFor = (neighborhood: Neighborhood): string =>
  KOMMUNE[neighborhood] ?? neighborhood;

/**
 * Neighborhoods we consider "greater Copenhagen" for the in-scope gate.
 * Exported for the udlejer form: its område dropdown offers exactly these, so
 * a manual listing can never be created out of scope.
 */
export const METRO = new Set<Neighborhood>([
  "Indre By", "Christianshavn", "Vesterbro", "Nørrebro", "Østerbro", "Nordhavn",
  "Bispebjerg / Nordvest", "Brønshøj-Husum", "Vanløse", "Valby", "Sydhavn",
  "Amager", "Islands Brygge", "Ørestad", "Frederiksberg", "Hellerup", "Gentofte",
  "Lyngby-Taarbæk", "Gladsaxe", "Herlev", "Skovlunde", "Ballerup", "Rødovre",
  "Glostrup", "Hvidovre", "Brøndby", "Albertslund", "Vallensbæk", "Ishøj",
  "Høje-Taastrup", "Tårnby", "Dragør",
]);

/**
 * Band used to decide whether an ambiguous price buys the room or the whole
 * home. Deliberately tight — it only has to separate a room rate from a
 * whole-flat rate, which differ by roughly an order of magnitude.
 */
const PLAUSIBLE_KR_PER_SQM = { min: 150, max: 900 };

/**
 * Band used to flag a listing as suspicious, which is a different question and
 * needs more headroom: a 10 m² room in Nordhavn genuinely runs near 1000 kr/m²
 * because the fixed cost of a room does not shrink with its floor area.
 */
const CREDIBLE_KR_PER_SQM = { min: 90, max: 1400 };

export type Dwelling =
  | "kolonihave" | "kollegium" | "kollektiv" | "anneks" | "hus" | "lejlighed" | "unknown";

/**
 * The subject region: the headline the model wrote, plus the opening of the
 * post. A Danish housing post names its dwelling in the first line; the same
 * word further down is as often a resident's biography ("hendes nyerhvervede
 * kolonihave"), a wish list ("lyst til at være en del af et bofællesskab") or
 * a flat refusal ("vi udlejer ikke til bofællesskaber").
 */
const SUBJECT_CHARS = 300;

/**
 * The subject region: the first SUBJECT_CHARS characters, rounded UP to a whole
 * word. A bare slice manufactures words, and end-of-string IS a word boundary —
 * so cutting "Huslejen" at 300 left a region ending in "Hus", `\bhus\b`
 * matched a rent line, and a 102 m2 flat in Vanlose was filed under Hus. The
 * same trap chops villakvarter to villa and husstand to hus.
 *
 * It cuts both ways, which is why the fix is here and not a guard in one rule:
 * a Husum listing lost its kollektiv reading because "bofællesskab" straddled
 * the boundary and the region only ever saw "bofælles". A word that STARTS
 * inside the region belongs to it. All four callers read the same region, so
 * they get the same answer.
 */
const subjectOf = (s: string) =>
  s.slice(0, SUBJECT_CHARS) + (s.slice(SUBJECT_CHARS).match(/^\S*/)?.[0] ?? "");

/**
 * Ordered — the first hit wins, so a kolonihavehus never falls through to hus,
 * and a kollektiv described as "vi bor i et hus" stays a kollektiv. Measured
 * over the whole corpus by hand: 86 of 87 in-scope listings classified
 * correctly, the miss being a flatshare that flatters itself as bofællesskab.
 */
const DWELLING_RULES: Array<{ key: Dwelling; re: RegExp; where: "subject" | "full" }> = [
  { key: "kolonihave", re: /kolonihave|haveforening|nyttehave|havelod|\bh\/f\b/, where: "subject" },
  { key: "kollegium", re: /kollegi(e|um|et)|studiebolig|\bdorm\b/, where: "subject" },
  // "kollektivtrafik" is the only word in the corpus carrying the stem without
  // the meaning; URLs are stripped in scrub() so a pasted group permalink
  // (…/groups/kollektiverikobenhavn/…) cannot classify the post on its own.
  { key: "kollektiv", re: /kollektiv(?!\s*trafik)|kollektivist|kollefamilie|\bco-?living\b/, where: "full" },
  // Unlike kollektiv, bofællesskab survives only in the subject region: six of
  // its eleven hits are an ordinary flatshare describing the tenant it wants.
  { key: "kollektiv", re: /bof(æ|ae)llesskab/, where: "subject" },
  // Rækkehus, villa and parcelhus fold into hus on purpose: the corpus holds
  // one of each, and a filter row per subtype would be permanently near-empty.
  // Split rækkehus out the day the counts justify their own row.
  // The optional hyphens ship WITH the name guard on the subject rule below and
  // are not decoration: "parcel-hus" is in the corpus, and once a hyphen stops
  // a hus from counting, a compound that spells itself with one has to be
  // named here or it falls through to lejlighed.
  { key: "hus", re: /r(æ|ae)kke-?hus|parcel-?hus|dobbelt-?hus|\bby-?hus\b|\btownhouse\b|\bvillaen\b/, where: "full" },
  // An anneks is a freestanding building on a house's plot, let as a whole
  // dwelling. It used to fold into hus, which sold a 6 m² garden building as
  // "Hus" — its own key now, and the filter row hides while the corpus holds
  // none, like Hus does. Subject only: a house offer that merely has one
  // names its hus up top anyway.
  { key: "anneks", re: /\banneks(et|er|erne)?\b|\bannexe?\b/, where: "subject" },
  // The article stays, deliberately, though it misses three genuine "room in a
  // big house" posts: dropping it for a bare \bhouses?\b was measured over the
  // corpus and cost more than it bought — six rows moved wrong, among them an
  // in-scope "OPEN HOUSE – 44 M² APARTMENT" and a flat whose only sin was "no
  // wifi in the house". English has no scrub() entry for "open house" the way
  // Danish has for "åbent hus", and incidental mentions outnumber descriptive
  // ones. Widen this only with a fix for both, measured the same way.
  // Bare \bhouse\b, no determiner: an adjective in between is the normal way to
  // write it ("a 150 m² big house", "large non-smoking house in Kastrup",
  // "a spacious and cozy house"), and all three are rooms genuinely inside
  // houses. Safe only because scrub() has already spent the two incidental
  // constructions — "open house" and "in/inside the house"; without those this
  // rule is a regression, so they ship together.
  // A hyphen before hus is a compound, not a building. Danish writes compounds
  // solid — "rækkehus", "sommerhus" — and \b already declines those, since the
  // preceding letter is a word character. It hyphenates only when the first
  // element is a letter, an abbreviation or a number, which is exactly how
  // Copenhagen names its apartment blocks: M-Huset in Ørestad, VM-Husene next
  // door. Without the guard, "Lejlighed beliggende i M-Huset" sold a 79 m²
  // flat on the 4th floor as a Hus — this rule reads the subject region, and
  // the building's name got there before the lejlighed rules could run.
  // Measured over 1807 stored listings, the guard moves that one row and no
  // other; the hyphenated house compounds it would otherwise cost are bought
  // back by the -? in the rule above.
  { key: "hus", re: /(?<!-)\bhus(et|ets|e|ene)?\b|\bvilla\b|\bhouse\b/, where: "subject" },
  // A Danish post names a flat by its room count as often as by its type:
  // "Ledig 2 værelses", "To-værelses på Nansensgade". After the hus rules on
  // purpose, so a "3-værelses rækkehus" still lands on hus.
  { key: "lejlighed", re: /\b(\d+|en|et|to|tre|fire|fem|seks)[\s-]*v(æ|ae)relses\b/, where: "subject" },
  // Spelling is not evidence about the building. "lejelighed" and "appartment"
  // are the misspellings this corpus actually produces, and one post used both —
  // it advertised a 2-værelses flat, came out with no boligform at all, and that
  // is how it ended up padding the Anneks tick.
  // Norwegian and Swedish posters advertise in their own spelling and are not
  // rare here: "MØBLERT STUDIOLEILIGHET TIL LEIE I FREDERIKSBERG C" read as no
  // boligform at all, because leje?lighed wants the Danish "lej" and the "hed"
  // ending. le[ji]e?lighe[dt] covers lejlighed, lejelighed, leilighet and
  // leilighed with one stem that is still distinctive enough not to catch
  // anything else. Same audit found the final t missing from "Total 4 Room
  // apartmen." — a misspelling is not evidence about the building, which is
  // already why appartment and lejelighed are in here.
  { key: "lejlighed", re: /le[ji]e?lighe[dt]|\bap{1,2}arte?men?t?s?\b|\bflat\b|\bflatmate\b|\bstudio\b|tagbolig|penthouse/, where: "full" },
  // Last resort, only reached when the post never names its dwelling: a storey
  // number is an apartment-building address — a hus has no "3. sal". The
  // English arm reads spelled-out and mispunctuated ordinals ("the third
  // floor", "the 3th. floor") but starts at the third: a house has a first and
  // a second floor too, and the corpus holds a 150 m² hus in Hvidovre that says
  // exactly that. Danish "1. etage" is left out for the same reason — a villa
  // has one, over a stueetage.
  // The Danish arm reads a written-out ordinal too — "det ligger på tredje sal"
  // is the same statement as "3. sal" and was the only reason one Østerbro room
  // carried no boligform. It starts at tredje for the reason the English arm
  // does: a hus has a første and an anden sal as well.
  { key: "lejlighed", re: /\d\.\s*sal\b|\b(tredje|fjerde|femte)\s+sal\b|\bopgang\b|\b(\d*[3-9](rd|th)|third|fourth|fifth)\.?\s*floor\b/, where: "full" },
];

/** Surface forms that mean something other than the building they name. */
const scrub = (s: string) =>
  s
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")                        // a pasted permalink is not a description
    .replace(/(å|aa)bent\s+hus|open\s+house/g, " fremvisning ") // a viewing, not a house
    .replace(/villa\s*-?\s*lejlighed(er)?/g, " lejlighed ") // a flat; the villa is only its shell
    // The same shell, spelled out: "lejlighed i en villa", "apartment in a
    // house", "lejligheden i Hannemanns Hus" — a flat keeps being a flat
    // whatever the building around it is called. Only a flat dissolves its
    // shell: "værelse i en villa" stays a hus, because there the building is
    // what the room sits in. The intervening words are \w+ on purpose, so a
    // comma or a full stop ends the phrase before it reaches an unrelated hus.
    .replace(/(lejlighed|apartment|flat)\w*\s+(i|in)\s+(\w+\s+){0,2}(villa|hus|house)\w*/g, " lejlighed ")
    // English for "here", not a building: "no wifi in the house", "I never
    // smoke inside the house". Same false friend as in-house, one preposition
    // away. A post that really is a house says so possessively or predicatively
    // ("the house is shared with 2 others"), which this leaves alone — which is
    // also why the rule below can drop its determiner: cutting on the article
    // instead was measured and traded one wrong row for another.
    .replace(/\b(in|inside)\s+(the|my|our)\s+house\b/g, " indendørs ")
    .replace(/in-house/g, " indendørs ");                   // "-" is a word boundary

export function dwellingFor(listing: ExtractedListing, postText: string): Dwelling {
  const title = scrub(listing.title ?? "");
  const body = scrub(postText);
  const region = {
    subject: `${title}\n${subjectOf(body)}`,
    full: `${title}\n${body}`,
  };
  for (const rule of DWELLING_RULES) if (rule.re.test(region[rule.where])) return rule.key;
  return "unknown";
}

/**
 * A byttebolig is not for rent: the poster wants to trade their own lease for
 * someone else's, so a reader with no flat to offer has nothing to apply for.
 * The model reads it as a perfectly good home_offer — it is one, just not a
 * rentable one — so the scope gate is the place to drop it.
 *
 * Subject region only, like the ambiguous dwelling rules: the one "byttebørs"
 * in the corpus is a clothes market buried in a kollektiv's amenity list, while
 * every real swap announces itself in its first line. The character window
 * keeps the two stems in one clause, so a kollektiv that bytter tjanser and
 * mentions its lejlighed a sentence later is not caught.
 */
const SWAP_RE =
  /bytt[^.!?\n]{0,25}(bolig|lejlighed|lejemål)|(bolig|lejlighed|lejemål)[^.!?\n]{0,25}bytt|\b(exchange|swap)\s+(my|our)\b[^.!?\n]{0,30}(apartment|flat|studio|home|house)|\b(apartment|flat|home|house)\s+(swap|exchange)\b/i;

export const isHousingSwap = (title: string, postText: string) =>
  SWAP_RE.test(`${scrub(title)}\n${subjectOf(scrub(postText))}`);

/**
 * A feriehus is not a lejemål. The same argument as the byttebolig above: the
 * model returns a perfectly good home_offer, because it is one — just not a
 * home anyone can move into. It is let by the stay, on dates, to a party of
 * eighteen, and the reader of this site is looking for somewhere to live.
 *
 * The post this was written for is "LUKSUS POOLHUS PÅ NORDFYN", and it reached
 * the front page because the model answered `neighborhood: "Nordhavn"` over its
 * own quoted fragment `Nordfyn` — a closed-enum snap onto the nearest-looking
 * entry. That half is deliberately NOT fixed here. Verifying the neighborhood
 * against the fragment was measured and is not available: 292 of 813 in-scope
 * rows carry a fragment that does not name the answer (Amagerbro → Amager,
 * Teglholmen → Sydhavn, "Kbh NV" → Nørrebro), and requiring the post to name
 * any metro place at all fails 46 real homes, which sit on streets no word list
 * holds. Of the 267 distinct fragments on in-scope listings, "Nordfyn" is the
 * only one that names a place outside greater Copenhagen — one bad geography in
 * 813 does not buy a geography rule, and it is the category that is wrong here
 * anyway. A holiday letting in Nordhavn would be just as wrong.
 *
 * The noun list is deliberately short of `sommerhus` and `cottage`, which are
 * the two words an ordinary housing post actually uses: people own one, sell
 * one, and lend one out. In the corpus "sommerhus" carries a scam warning about
 * a fantasist with a place in Toscana, a kollektiv's shared retreat, and a
 * pensioner made homeless because the buyer of hers takes over in December.
 * `poolhus` catches the post this is for; the rest of the list cannot mean
 * anything but a holiday letting.
 *
 * Subject region, like the two rules around it: a home whose amenity list
 * mentions a feriebolig is not one. Measured over 1794 listings the rule
 * matches 3, of which the other 2 the model had already called `wanted` and
 * `not_housing` itself — so it never reaches them, and no in-scope listing but
 * the intended one moves.
 */
const HOLIDAY_LET_RE =
  /feriehus|poolhus|ferielejlighed|feriebolig|ferieudlejning|holiday (home|house|apartment|rental|let)|vacation (home|rental)/;

export const isHolidayLet = (title: string, postText: string) =>
  HOLIDAY_LET_RE.test(`${scrub(title)}\n${subjectOf(scrub(postText))}`);

/**
 * A home that is being SOLD is not a home to rent, and the model classifies one
 * as a perfectly good home_offer — it is an offer, just not a rentable one. The
 * prompt has told it since the first draft that "Real andelsboliger cost six to
 * seven figures and are not_housing for this index" and it still answered
 * room_offer for a 1,4 mio. kr. andel, putting the asking price in `deposit` and
 * the boligydelse in `rent`. Same verdict as the three rules above: the model
 * will not be argued out of the direction of a post, so it is dropped at the
 * scope gate. Measured over 813 in-scope listings this moves 5, every one of
 * them a home for sale.
 *
 * FULL TEXT, unlike the swap, holiday and wanted rules. Those three announce
 * themselves in the first breath; a sale does not have to. The post this was
 * written for opens "Haves: Andelsbolig ✨ / Ønskes: lejebolig … i Odense" and
 * only says "Jeg sælger derfor min andelslejlighed" six paragraphs down, past
 * any subject window.
 *
 * THE RENT CLAUSE IS WHAT MAKES THE FULL TEXT SAFE, and it is a measured false
 * positive rather than caution: "Lejligheden er til salg, så der må ikke males"
 * is a real Gentofte short-let at 12.500 kr/md whose flat happens to be on the
 * market, and it is word-for-word the same claim as "Jeg har min studio til
 * salg". Only the rest of the post separates them. Two more in-scope rows carry
 * an incidental "sælger" and are kept by the same clause.
 *
 * The sale list holds verbs and the two price fields an andel sale prints
 * ("Andelsværdi: 2.017.292,10 kr.", "Samlet maksimalpris"), which no rental ever
 * does — 2 matches corpus-wide, both sales. Words merely implying ownership were
 * measured and dropped: `ejerforening` alone took a Vanløse kollektiv with it.
 */
const SALE_RE =
  /(?<!\p{L})(s(æ|ae)lge[rs]?|s(æ|ae)lges|salgs\p{L}*|til\s+salg|for\s+sale|andelsv(æ|ae)rdi|maksimalpris)(?!\p{L})/iu;

/** Any wording that prices or offers the home as a tenancy. */
const RENT_WORD_RE =
  /(?<!\p{L})(husleje\p{L}*|udlej\p{L}*|fremlej\p{L}*|lejes\s+ud|til\s+leje|for\s+rent|monthly\s+rent|rent\s+is|rent\s+per)(?!\p{L})/iu;

// Deliberately not scrub()ed: scrub disambiguates BUILDING nouns, and this rule
// reads verbs. Testing what was measured beats testing a rewritten string.
export const isForSale = (title: string, postText: string) => {
  const t = `${title}\n${postText}`;
  return SALE_RE.test(t) && !RENT_WORD_RE.test(t);
};

/**
 * A wanted-ad read as an offer. The model is told to classify on the subject of
 * søger and not the verb — it is the prompt's first rule and the schema field's
 * own description — and it still returns room_offer for a post whose every line
 * is two people asking a stranger for a home. These posts carry an emoji facts
 * block ("Husleje: op til 17.000", "Indflytning: 1. oktober", "Udlejes
 * umøbleret") with the exact shape of an offer's, and the shape outvotes the
 * prose. Two rewrites of the rule did not move it, so it is dropped at the scope
 * gate for the same reason isHousingSwap is: the model will not be argued out.
 *
 * Three conditions, and each one is a false positive measured on the corpus
 * rather than a guess. THE SEEKER MUST BE THE WRITER: position cannot decide it,
 * because "er du på udkig efter et værelse?" is an advert addressing its reader
 * and is word-for-word the same shape as a request. NO PERSON MAY STAND BETWEEN
 * THE VERB AND THE DWELLING: "vi søger to nye roommates til vores lejlighed" is
 * how half the room offers in the corpus open. AND THE DWELLING MUST NOT BE THE
 * WRITER'S OWN: "jeg søger en fremlejer til mit værelse" and "søger jeg en, der
 * kan overtage mit værelse" are offers whose seeker is first-person and whose
 * object is a person the regex cannot name — but the room is already theirs, and
 * a home you have is one you are letting, not looking for.
 *
 * Measured over 2525 posts: 304 match, 301 of them already classified wanted by
 * the model, and the 3 in-scope flips are three copies of the one post this was
 * written for. No listing that states a rent for a home it holds is touched.
 *
 * Subject region only, like the swap rule: a wanted-ad announces itself in its
 * first breath, while an offer deep in an amenity list may well be looking for a
 * sofa. The title alone would not do — this post's own title says "vores
 * kommende hjem", which the possessive guard correctly declines to read.
 */
const WANTED_RE =
  /\b(vi|jeg|vores|min|mit|mine)\b[^.!?\n]{0,40}?\b(søger|leder efter|på udkig efter)\b(?![^.!?\n]{0,30}\b(du|dig|pige|piger|dreng|drenge|fyr|fyre|roomie\w*|roommate\w*|lejer\w*|beboer\w*|bofælle\w*|person\w*|studerende|ven|veninde|kvinde|mand|folk|nogen)\b)[^.!?\n]{0,30}(?<!\b(mit|min|mine|vores|vort)\s)\b(lejlighed|bolig|værelse|hus|hjem|sted at bo)\b/;

export const isWantedAd = (title: string, postText: string) =>
  WANTED_RE.test(`${scrub(title)}\n${subjectOf(scrub(postText))}`);

/**
 * Suburbs the model reads correctly into neighborhood_raw but does not map to
 * the closed list. Only towns whose kommune is unambiguous belong here.
 */
const RAW_ALIASES: ReadonlyArray<[string, Neighborhood]> = [
  ["Søborg", "Gladsaxe"], ["Bagsværd", "Gladsaxe"],
  ["Kastrup", "Tårnby"],
  ["Vangede", "Gentofte"], ["Dyssegård", "Gentofte"], ["Charlottenlund", "Gentofte"],
  ["Lyngby", "Lyngby-Taarbæk"],
  ["Brønshøj", "Brønshøj-Husum"], ["Husum", "Brønshøj-Husum"], ["Tingbjerg", "Brønshøj-Husum"],
  // The town is one word with its quarter, so the bare kommune name never
  // matches inside it; and English posts drop the ø.
  ["Brøndbyøster", "Brøndby"], ["Brøndbyvester", "Brøndby"], ["Brondby", "Brøndby"],
  ["Vigerslev", "Valby"],
  ["Bispebjerg", "Bispebjerg / Nordvest"],
  ["Værløse", "Furesø"], ["Farum", "Furesø"],
  ["Hedehusene", "Høje-Taastrup"], ["Taastrup", "Høje-Taastrup"], ["Tåstrup", "Høje-Taastrup"],
  ["Holte", "Rudersdal"], ["Birkerød", "Rudersdal"], ["Nærum", "Rudersdal"],
  ["Karlslunde", "Greve"],
  ["Sorgenfri", "Lyngby-Taarbæk"], ["Virum", "Lyngby-Taarbæk"],
  // Streets and acronyms only when a real post stranded on them; they match
  // solely inside the model's own quoted fragment, never the post body.
  ["Else Alfelts Vej", "Ørestad"],
  ["OMK", "Sydhavn"], // Otto Mønsteds Kollegium, Rektorparken
];

/**
 * Whole-word containment with Danish letters intact: \b treats æøå as a word
 * edge, so "Rødovrevej" would wrongly match a bare \b-delimited "Rødovre".
 */
const wordIn = (raw: string, name: string) =>
  new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "iu").test(raw);

/**
 * gemma reliably quotes the place fragment into neighborhood_raw and then, for
 * suburbs, still answers "Andet Danmark": 38 of the first 219 rows, roughly one
 * offer in six wrongly pushed out of scope — with the fragment literally naming
 * a list entry ("Gentofte", "Rødovre Station", "Husum torv"). The fragment plus
 * the closed list settles those deterministically, so like the title it is
 * repaired once in code rather than re-paid to the model. Only a single
 * unambiguous hit is repaired; "Valby, Vanløse eller Rødovre" stays the
 * model's call.
 */
export function repairNeighborhood(listing: ExtractedListing): ExtractedListing {
  const raw = listing.neighborhood_raw;
  if (!raw) return listing;
  // The model used to fail here by saying nothing ("Andet Danmark"); it now also
  // fails by answering a confident wrong kommune — "Køge" for a post whose every
  // line says Kgs. Lyngby, "Uden for Danmark" for a Virum sublet — while still
  // quoting the right place in neighborhood_raw. So the trigger is any answer
  // that would drop the listing, not the two spellings of silence. An answer
  // already inside METRO is left alone, so this can only ever move a listing
  // into scope, never out of one.
  if (listing.neighborhood !== null && METRO.has(listing.neighborhood)) return listing;

  const hits = new Set<Neighborhood>();
  for (const name of NEIGHBORHOODS) {
    if (name === "Andet Danmark" || name === "Uden for Danmark") continue;
    if (wordIn(raw, name)) hits.add(name);
  }
  for (const [alias, name] of RAW_ALIASES) if (wordIn(raw, alias)) hits.add(name);

  if (hits.size !== 1) return listing;
  return { ...listing, neighborhood: [...hits][0]! };
}

/**
 * The subject each rule is about — never its direction. A post that discusses
 * pets at all may say either thing about them; a post that never mentions an
 * animal cannot have stated a pet rule.
 *
 * Deliberately loose, and every false match is the safe kind: "et par uger"
 * keeps a couples rule, "rygsæk" keeps a smoking rule. The gate only fires
 * when the post carries NO word on the subject at all.
 *
 * Loose stops at the start of a word, though. A bare "ryg" matched every
 * Islands/Enghave Brygge address and a bare "dyr" matched "dyrket" and "dyrt",
 * so an invented rule survived on exactly the posts most likely to carry those
 * strings; a bare "hund" matched "hundrede". Found by the 2026-10-08 audit.
 */
const W = "(?<!\\p{L})";
const RESTRICTION_SUBJECT: Record<string, RegExp> = {
  no_pets: new RegExp(`kæledyr|husdyr|${W}dyr(?!k|t(?!\\p{L}))|allerg|pets?\\b|\\bkat|${W}hund(?!red)|\\bdog`, "u"),
  pets_welcome: new RegExp(`kæledyr|husdyr|${W}dyr(?!k|t(?!\\p{L}))|pets?\\b|\\bkat|${W}hund(?!red)|\\bdog`, "u"),
  no_smoking_indoors: new RegExp(`${W}(?:ikke-?)?(?:ryg|røg)|smok|tobak|snus|cigar`, "u"),
  no_children: /børn|barn|children|kids?\b|familie/,
  children_welcome: /børn|barn|children|kids?\b|familie/,
  no_couples: /\bpar\b|kærest|couple|to personer|2 personer|single|alene/,
  couples_welcome: /\bpar\b|kærest|couple|to personer|2 personer/,
};

/**
 * Drop rules the post never raised, and collapse duplicates.
 *
 * The prompt has said "an absent rule is not permission" since the first
 * version, and the model hands them out anyway: measured over the corpus,
 * 25 of 25 in-scope `pets_welcome` and 12 of 13 `children_welcome` had no word
 * about an animal or a child anywhere in the post, and one three-line ad came
 * back with `no_couples` listed three times. The detail page prints these as
 * "Regler", so an invented one is a rule the landlord never made — the same
 * failure `open_ended` had, and it gets the same cure: the claim is verified
 * against the text and dropped when nothing backs it. Free, since a rederive
 * re-checks the whole corpus with no model call.
 *
 * Direction is NOT checked. A post that discusses pets and has its polarity
 * misread keeps the rule: only the wording can settle that, the reader has the
 * wording, and guessing here would trade a visible error for a silent one.
 *
 * Manual listings never reach this: extraction and rederive are the only
 * callers, and both are `source = 'facebook'` only. A landlord's own ticks are
 * their statement, not a reading of prose.
 */
export function repairRestrictions<T extends ExtractedListing>(listing: T, postText: string): T {
  const text = postText.toLowerCase();
  // No text is not evidence that the post said nothing — it is a listing whose
  // posts have been re-clustered away. Dedupe still applies; the subject gate
  // needs something to read.
  const kept = listing.restrictions.filter(
    (rule, i, all) =>
      all.indexOf(rule) === i && (!text.trim() || (RESTRICTION_SUBJECT[rule]?.test(text) ?? true)),
  );
  return kept.length === listing.restrictions.length ? listing : { ...listing, restrictions: kept };
}

/**
 * Drop a contact the model filled with a placeholder instead of leaving null.
 *
 * `contact_email` and `contact_phone` are nullable strings, but the prompt
 * teaches the word "unknown" one clause away, for `contact_method` — so the
 * model reaches for it here too. Measured over the corpus: 3 of the 216 rows
 * carrying a contact held the literal string "unknown" in BOTH fields, and one
 * held "[redacted]" for an address Facebook had stripped out of the body
 * itself. The detail page prints the value verbatim, so each one became a chip
 * reading "Kontakt på unknown" — a channel the post never offered, on the one
 * line a reader acts on.
 *
 * The test is the loosest that can only ever reject a non-contact: an address
 * has an @, a number has a digit. Reaching for a stricter reading is the
 * mistake here — `looksLikeEmail()` from the landlord form rejects
 * "mathildekjeldahl03@gmail.com, mikkeline9@gmail.com", a real pair of
 * addresses one post gave, and deleting a contact the post did state is worse
 * than the chip being cured. Verified against all 216: exactly the 4 go.
 *
 * Free corpus-wide — a rederive re-checks it with no model call.
 */
export function repairContact<T extends ExtractedListing>(listing: T): T {
  const email = listing.contact_email?.includes("@") ? listing.contact_email : null;
  const phone = /\d/.test(listing.contact_phone ?? "") ? listing.contact_phone : null;
  return email === listing.contact_email && phone === listing.contact_phone
    ? listing
    : { ...listing, contact_email: email, contact_phone: phone };
}

/**
 * A room count is not an offer of a room. "4 værelser", "3-værelses",
 * "2 badeværelser" and "Bright 3-Room in Amager" measure the dwelling, so they
 * are masked out before the search below — the way scrub() spends "åbent hus"
 * before the hus rules read it.
 *
 * SOVEVÆRELSE belongs here beside badeværelse, and leaving it out is what let
 * the reported Frederiksberg flat through: "Lejligheden indeholder: 1
 * soveværelser, Lys stue, Køkken, Badeværelse" is the inventory of a
 * 2-værelses flat let whole, every værelse in it masked except that one, and
 * the bare stem then read a room on offer out of the home's own bedroom. It is
 * the corpus's last unmasked decoy compound: 66 soveværelse against 230
 * badeværelse, and every other prefix — kollegie-, gæste-, par-, pendler-,
 * kælder-, enkelt- — genuinely does offer a room and must keep its veto.
 * English "bedroom" deliberately does NOT join it, because "each bedroom costs
 * 6500 DKK/month" is how a flat let one room at a time prices itself.
 */
const maskRoomCounts = (s: string) =>
  s
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/(bade?|sove)værelse\w*|bath\s?-?rooms?|(living|dining|laundry|utility)\s*-?\s*rooms?/g, " ")
    // Danish counts the dwelling in the plural or in the -s adjective:
    // "4 værelser", "3-værelses", "min 2 værelses lejlighed". The SINGULAR is
    // left alone on purpose — "jeg udlejer et værelse i min lejlighed" is an
    // offer of one room, and masking it would flip the commonest room ad there is.
    // The number is as often spelled out as written, and then written solid:
    // "etværelses", "to-værelses", "stor toværelses på 68kvm". DWELLING_RULES
    // has read that form since it was written; this mask knew only digits, so
    // the flat's own room count read as a room on offer and held a reported
    // Søborg etværelses at "Værelse". Measured over the corpus the spelled-out
    // form appears 24 times and is a count every time — never the genitive
    // "et værelses størrelse", which is the only other thing it could be.
    .replace(/\b(\d+[.,]?\d*|en|et|to|tre|fire|fem|seks|syv|otte|ni|ti)\s*-?\s*værelses\b/g, " ")
    .replace(/\b(\d+|to|tre|fire|fem|seks|syv|otte|ni|ti)\s*-?\s*værelser\b/g, " ")
    // English counts the dwelling by naming it right after: "2 bedroom
    // apartment", "1-bedroom/studio apartment", "four room flat". Bare "1 room"
    // is NOT masked - "I have 1 room for a short period" is an offer of it.
    // The dwelling noun is kept, as the Danish rule keeps "lejlighed" after
    // "2-værelses": WHOLE_HOME_LET below reads it.
    .replace(/\b(\d+|one|two|three|four|five|six)[\s/-]*(bed[\s-]?)?rooms?[\s/-]+(?=apartment|flat|house|home|apt|studio)/g, " ")
    // The hyphen carries it alone, though: "Bright 3-Room in Amager" is the
    // dwelling's size, never a room on offer.
    .replace(/\b\d+\s*-\s*(bed\s?-?)?rooms?\b/g, " ");

/**
 * Any wording that puts a room on offer, or leaves somebody living there.
 * "bedroom" is in here for "each bedroom costs 6500 DKK/month" — a flat let
 * one room at a time — which the count mask above deliberately leaves standing.
 */
const ROOM_ON_OFFER =
  /værelse|roomie|room\s?-?mate|flat\s?-?mate|house\s?-?mate|medbeboer|bofælle|sambo|kollektiv|kollegi|\b(bed\s?-?)?rooms?\b|delelejlighed|shared\s+(apartment|flat|house|room)/;

/**
 * A rent quoted BY THE ROOM is a room on offer, whatever the first line says
 * the flat is: "Each bedroom costs 6500 DKK/month", "Pris pr. værelse: 4.000
 * kr." Both posts in the corpus that say it open by letting the whole home —
 * "private 2 bedroom apartment available for rent", "Lejlighed med 4 værelser
 * udlejes" — and the second one then offers the rooms singly a line further
 * down, so the subject rules below read them as homes and hang a room's rent
 * on a flat. The price is the offer, and it is the one wording that says so
 * after the subject has already spoken.
 */
const ROOM_PRICED_ALONE =
  /\b(pr\.?|per)\s*-?\s*(v(æ|ae)relse|room)|\b(each|every|hvert)\s+(bed\s?-?)?(room|v(æ|ae)relse)/;

/**
 * The writer letting the whole home, in the words a Danish post opens with:
 * "Jeg udlejer min lejlighed", "Lejlighed til leje", "Lejligheden udlejes",
 * "renting out my apartment". The verb arm walks at most two words from the
 * verb to the determiner ("udlejer derfor min") and five from there to the
 * dwelling, and refuses to step over a room, wherever in the word it sits:
 * "udlejer et værelse i min lejlighed" and "udlejer vores gæsteværelse i
 * lejligheden" cannot reach the lejlighed. It refuses "andel" too, so "min
 * andel af lejligheden" — the writer's share of a flat, which is a room —
 * cannot reach it either, while "min andelslejlighed" is the noun itself and
 * matches. "en"/"et" are determiners here for "Vi udlejer en dejlig
 * lejlighed", safe for the same reason: "udlejer et værelse" stops at the
 * room. Read on the masked text, so "2-værelses lejlighed" is a lejlighed
 * here too.
 *
 * The noun arm walks two words as well, and for the same reason the verb arm
 * does: "studio apartment available for rent" and "lejligheden er til leje"
 * are the ordinary way to write it, and the glued form this arm used to demand
 * is the exception. It carries the same room veto, so "lejlighed med værelse
 * til leje" still cannot reach the leje — position alone would not save that
 * one, since the lejlighed is what stands first.
 */
const HOME_NOUN =
  "(le[ji]e?lighed\\w*|andel(?!\\s+af\\b)\\w*|bolig\\w*|lejem(å|aa)l\\w*|r(æ|ae)kkehus\\w*|villa\\w*|\\bhus(et)?\\b|apartment\\w*|flat\\b|house\\b|home\\b|studio\\b)";
const WHOLE_HOME_LET = new RegExp(
  `(udlejer|fremlejer|udleje|fremleje|overtage)\\s+(?:(?!\\S*(v(æ|ae)relse|room|andel))\\S+\\s+){0,2}(min|mit|vores|vor|vort|denne|dette|hele|en|et)\\s+(?:(?!\\S*(v(æ|ae)relse|room|andel))\\S+\\s+){0,5}${HOME_NOUN}` +
    `|${HOME_NOUN}\\s+(?:(?!\\S*(v(æ|ae)relse|room|andel))\\S+\\s+){0,2}(til\\s+(leje|fremleje)|lejes\\s+ud|udlejes|fremlejes|for\\s+rent|to\\s+rent|to\\s+let|for\\s+sublet)` +
    `|(rent|renting|sublet|subletting)\\s+(out\\s+)?(my|our|this|the\\s+whole|the\\s+entire)\\s+(?:(?!\\S*room)\\S+\\s+){0,3}${HOME_NOUN}`,
);

/**
 * The model reads a whole home as a room offer whenever the post sits in a
 * roommate group, which all ten of them are. Measured over the corpus: of the
 * in-scope room_offers that state no room size, a large minority name no room
 * anywhere in the post — "Jeg udlejer min 3-værelses lejlighed på 61 m²",
 * "Apartment Takeover / New Tenants Needed", "RÆKKEHUS TIL LEJE I HERLEV".
 * The reader is then sold a 108 m² rækkehus as "Værelse i hus", with its size
 * blanked (a room offer's size is its room, deliberately) and the whole home
 * invisible to the kvm filter, which reads room_sqm for a room offer.
 *
 * Two prompt attempts were measured on the real prompt+schema pair and neither
 * shipped: the clause reads 7 of 7 correctly but pushed four of seven calls
 * past the 90 s timeout, and rewritten to sit inside an existing section it
 * scored 4/4 and then 0/4 on the same four posts. That is the trap CLAUDE.md
 * documents about varying either half of the proven pair, so the correction is
 * made here instead — free, deterministic, and it reaches the stored corpus
 * through `bun run rederive` rather than only the posts bought from now on.
 *
 * The first gate is SILENCE: flip when the post offers no room at all. A
 * stated room size smaller than the home is the model reading one, so that
 * alone keeps its answer.
 * The second is the SUBJECT, for the post that names a room only in its
 * inventory: measured 2026-09-01 it moves 16 of 298 stored room offers with
 * no room size, every one read by hand a whole home, five of them held back
 * by nothing but the model's own "room for rent" title. The third is the
 * PRICE, for the post whose subject offers nothing in words — 7 more, same
 * day, same reading. Every false match still errs toward keeping what the
 * model said, the bias repairRestrictions() takes.
 * ponytail: a post that lets the whole home in its first sentence and prices
 * it room by room in the next flips wrong; none in the corpus does today, and
 * the room word in that split is where to look if one appears.
 */
export function repairRecordType<T extends ExtractedListing>(listing: T, postText: string): T {
  // A stated room size is the model reading a room — unless it is the whole
  // home's. The reported Vanløse flat came back room_sqm 48 over home_sqm 48,
  // and a room the size of the home is the home, so that size gate stands
  // aside and the text rules below decide. Measured 2026-09-02: two stored
  // room offers carry a room size at or above the home's, both whole homes.
  const roomRead = listing.room_sqm !== null && (listing.home_sqm === null || listing.room_sqm < listing.home_sqm);
  if (listing.record_type !== "room_offer" || roomRead) return listing;
  const text = maskRoomCounts(`${listing.title ?? ""}\n${postText}`);
  // No text is a listing whose posts have been re-clustered away, not a post
  // that mentioned no room — the same guard repairRestrictions() carries.
  if (!text.trim()) return listing;
  if (!ROOM_ON_OFFER.test(text)) return { ...listing, record_type: "home_offer" };
  // A room with a price of its own is the offer, and it outranks every rule
  // below: those read the post's opening, and a flat let one room at a time
  // opens by describing the flat.
  if (ROOM_PRICED_ALONE.test(text)) return listing;
  // The post names a room somewhere. Silence over the whole text is the
  // wrong question for a post that opens "Jeg udlejer min 90 m² lejlighed"
  // and inventories its rooms six lines down — soveværelse and badeværelse
  // are masked, "ekstra værelse", "a small bedroom" and "storage room" are
  // not, and each was a whole flat sold as "Værelse". So the SUBJECT decides,
  // by what it puts on offer FIRST: "Jeg udlejer min lejlighed" ahead of the
  // inventory is a home, "Værelse i lejlighed til leje" is a room. Position
  // rather than absence, because "ekstra værelse" sat 310 characters into
  // the Østerbro post and 290 into a shorter draft of it — a rule that turns
  // on which side of the window an inventory word falls is not a rule. The
  // model's title is left out on purpose — "room for rent" over a
  // 2-værelses andel was the title corroborating its own record_type, which
  // is no evidence at all.
  const subject = subjectOf(maskRoomCounts(postText));
  const home = subject.search(WHOLE_HOME_LET);
  const room = subject.search(ROOM_ON_OFFER);
  if (home >= 0) {
    if (room >= 0 && room < home) return listing;
    // "Apartment for rent for 14000kr/month or a room for 7000kr/month" offers
    // both, and the model priced the room — flipping it would hang the room's
    // rent on the flat. A room in the SENTENCE that lets the home is the post
    // still talking about what is on offer; one in a later sentence is
    // inventory. That split is measured: it keeps that one post and no other.
    const sentence = subject.slice(home).match(/^[^.!?\n]*/)?.[0] ?? "";
    if (ROOM_ON_OFFER.test(sentence)) return listing;
    return { ...listing, record_type: "home_offer" };
  }
  // The subject offers a room, in as many words: the text wins over the sum.
  if (room >= 0) return listing;
  // Third, the price, for the post that never says it is letting anything —
  // "Så er der frisk lejlighed på Hørkær", "mulighed for at overtage en fed
  // New Yorker-lejlighed", "4 værelser i Ørestad Syd". The band is the one
  // derive() already resolves an unbound price with, and it already calls
  // these rents whole_home; the record type only follows. Measured over the
  // 71 stored room offers stating a rent and a home size: every room prices
  // at 127 kr/m² or under, every whole home at 138 or over, so the floor of
  // 150 flips 7 and none of them wrong, and lets three homes stand rather
  // than move the constant for them. The model's own "covers: room" is a
  // reading and keeps its answer.
  const rate = listing.rent.dkk !== null && listing.home_sqm ? listing.rent.dkk / listing.home_sqm : null;
  if (
    listing.rent.covers !== "room" &&
    rate !== null &&
    rate >= PLAUSIBLE_KR_PER_SQM.min &&
    rate <= PLAUSIBLE_KR_PER_SQM.max
  ) {
    return { ...listing, record_type: "home_offer" };
  }
  return listing;
}

export interface Derived {
  kommune: string | null;
  rent_all_in_dkk: number | null;
  deposit_dkk: number | null;
  prepaid_rent_dkk: number | null;
  /** Cash due at move-in: first month all-in, plus deposit, plus prepaid rent. */
  move_in_cost_dkk: number | null;
  rent_per_sqm: number | null;
  /** What `rent.covers: "unclear"` was resolved to, and how. */
  rent_covers_resolved: "room" | "whole_home" | null;
  /** Stated dates beat the model's own `tenancy.term` label. */
  lease_term_resolved: "open_ended" | "fixed_term" | "unknown";
  duration_months: number | null;
  /**
   * How long a tenant may stay, in whole months — what the period filter reads.
   * The two nulls do not mean the same thing: a null minimum is "the post says
   * nothing about length", a null maximum is "no upper bound was stated". The
   * filter needs to tell an open-ended room from one whose length was never
   * mentioned, and only the minimum can carry that.
   */
  stay_min_months: number | null;
  stay_max_months: number | null;
  /** A fixed term the post itself offers to extend ("mulighed for forlængelse"). */
  extension_possible: boolean;
  in_scope: 0 | 1;
  /** Model warnings plus the ones only code can see. */
  warnings: string[];
  /** A title that always describes the home, in Danish. See titleFor(). */
  title: string;
  /** What the dwelling is — read from the post text, never from the model. */
  dwelling: Dwelling;
  /**
   * Move-in is "med det samme" / "hurtigst muligt" / unstated. The stored
   * available_from is discarded for these rows — card and detail print no
   * date; the realistic move-in date (the coming 1st) depends on today and
   * is computed in the query, like expiry.
   */
  move_in_asap: boolean;
}

/**
 * Whole months from start to end, rounding up once past the half-month mark, so
 * "1. maj til 16. september" reads as the 4½-month sublet it is rather than 4.
 * Null when a side is missing or the lease ends before it starts.
 */
function monthsBetween(startIso: string | null, endIso: string | null): number | null {
  if (!startIso || !endIso) return null;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null;

  const start = new Date(startMs);
  const anchorAt = (months: number) =>
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, start.getUTCDate());

  let months =
    (new Date(endMs).getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (new Date(endMs).getUTCMonth() - start.getUTCMonth());
  // The calendar-month difference overshoots whenever the end day is earlier in
  // the month than the start day (1. maj → 30. juni is not yet two full months),
  // and again when a short month absorbs the anchor day (31. jan + 1 month).
  while (months > 0 && anchorAt(months) > endMs) months--;

  const leftoverDays = (endMs - anchorAt(months)) / 86_400_000;
  return leftoverDays > 15 ? months + 1 : months;
}

/**
 * The 1st a mover can realistically hit, seen from `iso`: the next one, or the
 * following month's when the next is under a week away. Used here only as the
 * lease-duration anchor for asap listings; the query applies the same rule to
 * current_date for the move-in filter, where "seen from" must mean today.
 */
export function nextFirst(iso: string | null): string | null {
  if (!iso) return null;
  const t = Date.parse(iso.slice(0, 10));
  if (Number.isNaN(t)) return null;
  const d = new Date(t + 6 * 86_400_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/**
 * The model is told to write a Danish headline and often does not: gemma has
 * returned "Hej", "Unknown", and shouted fragments of the poster's own subject
 * line. The prompt cannot be relied on to hold, and the browser is the wrong
 * place to repair it — every future consumer (a digest mail, an OG tag) would
 * have to repeat the repair. So the title is settled once, here.
 *
 * A model title is kept only if it reads like a written headline. Otherwise one
 * is composed from the extracted facts, which beats a fragment anyway.
 */
const PAA = new Set<string>([
  "Nørrebro", "Vesterbro", "Østerbro", "Amager", "Frederiksberg", "Islands Brygge",
]);

/**
 * The composed kind never says "bolig": it covers a room, a flat and
 * everything else, so it disambiguates nothing. A whole home is named by its
 * dwelling; "Lejemål" is the honest generic when the text never says.
 */
const TITLE_KIND: Record<Dwelling, string> = {
  lejlighed: "Lejlighed", hus: "Hus", anneks: "Anneks", kollektiv: "Kollektiv",
  kollegium: "Kollegium", kolonihave: "Kolonihavehus", unknown: "Lejemål",
};

/**
 * The normalisation titleFor() applies before judging a title. Exported so
 * manual-listing validation enforces the exact same rule — a title that
 * validates there is one titleFor() keeps verbatim.
 */
export function normalizeTitle(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[^\p{Letter}\p{Number}]+/u, "");
}

/** ALL-CAPS test shared with manual-listing validation, same reason as above. */
export function isShouted(title: string): boolean {
  const letters = title.replace(/[^\p{Letter}]/gu, "");
  return letters.length > 6 && letters === letters.toUpperCase();
}

/**
 * A title that is nothing but the category: 43 of 2048 stored titles read
 * "room for rent" where the prompt asked for a Danish headline, five of them
 * over whole homes. The composed title below says strictly more.
 */
const STUB_TITLE = /^(sublet\s+)?(rooms?|v(æ|ae)relse|lejlighed|apartment)(\s+(for\s+(rent|sublet)|to\s+let|available|til\s+leje))?$/i;

export function titleFor(listing: ExtractedListing, dwelling: Dwelling = "unknown"): string {
  const raw = normalizeTitle(listing.title ?? "");
  const usable =
    raw.length >= 12 && raw.length <= 90 && !isShouted(raw) && !/^unknown$/i.test(raw) && !STUB_TITLE.test(raw);
  if (usable) return raw;

  const kind = listing.record_type === "home_offer" ? TITLE_KIND[dwelling] : "Værelse";
  // "Værelse på 414 kvm" is what the whole-home fallback once composed from a
  // room offer that only stated its kollektiv's total area. A room's size is
  // room_sqm or nothing; the fallback belongs to whole homes only.
  const size = kind === "Værelse" ? listing.room_sqm : (listing.room_sqm ?? listing.home_sqm);
  const where = listing.neighborhood;

  const parts = [kind];
  if (size) parts.push(`på ${size} kvm`);
  if (where) parts.push(`${PAA.has(where) ? "på" : "i"} ${where}`);

  // Never return a bare "Værelse": with nothing to add, even a salvaged
  // fragment carries more than the category alone.
  return parts.length > 1 ? parts.join(" ") : raw || parts[0]!;
}

export function derive(listing: ExtractedListing, postText: string, listedAt: string | null): Derived {
  const dwelling = dwellingFor(listing, postText);
  // Widened to string[]: code appends warnings the model cannot see
  // (implausible kr/m²), which are not part of the extraction enum.
  const warnings: string[] = [...listing.warnings];

  // "Indflytningsklart med det samme", "hurtigst muligt", "ASAP" and a post
  // that names no move-in at all mean the same thing: the room is free now.
  // The model kept answering these with the post's own date — six of the ten
  // rows carrying it had no asap wording, pure invention — and expires_on
  // falls back to available_from, so the listing expired the morning after it
  // was posted. A date on or before the posting day is therefore evidence of
  // "available now", never a real constraint, and is discarded.
  const postedOn = listedAt?.slice(0, 10) ?? null;
  const moveInAsap =
    listing.available_from === null || (postedOn !== null && listing.available_from <= postedOn);

  // A stated end date is evidence; tenancy.term is an assertion, and posts that
  // spell out "1. maj til 1. september" still label themselves "open_ended".
  // An asap sublet still has a length: it runs from the 1st a mover could
  // realistically hit at posting time, not from the discarded date.
  const moveInAnchor = moveInAsap ? nextFirst(postedOn) : listing.available_from;
  const durationMonths = monthsBetween(moveInAnchor, listing.tenancy.end_date);
  // "Ubegrænset" is a promise a landlord makes in words, and the model hands it
  // out for the mere absence of an end date: 8 of 23 open_ended rows had no such
  // wording anywhere in the post — ordinary roomie ads that simply never
  // mentioned how long. So the claim is verified against the text, the same way
  // extension_possible is read from it below, and demoted to "unknown" when
  // nothing backs it up. Free: a rederive re-checks the whole corpus with no
  // model call. The internet lookahead matters — "ubegrænset internet" is in
  // half the ads in this corpus and says nothing about the lease.
  const claimsUnlimited =
    /ubegræns\w*\b(?!\s*(?:internet|wi-?fi|wifi|data|fiber|bredbånd|forbrug))|ingen tidsbegræns|ikke tidsbegræns|uden tidsbegræns|ingen slutdato|ubestemt tid|open[- ]ended|unlimited (?:lease|rental|period|tenancy|contract)|no end date|indefinite|permanent (?:lease|rental|contract|tenancy)|fast lejemål|langtidsleje|længerevarende leje/i.test(
      postText,
    );
  const leaseTerm =
    listing.tenancy.end_date !== null || durationMonths !== null
      ? "fixed_term"
      : listing.tenancy.term === "open_ended" && !claimsUnlimited
        ? "unknown"
        : listing.tenancy.term;
  // The length the filter buckets on. Dates beat a stated length for the same
  // reason they beat tenancy.term: "1/9 - 31/12" is evidence, "6-12 måneder" is
  // an offer. An open-ended tenancy and a stated cap both get a floor of zero,
  // so a null minimum keeps its one meaning: the post never said.
  // gemma answered "udlejes i 1-2 måneder" with a lower bound of 0.5, and a card
  // printing "0.5-2 mdr." is a worse reading than the half month it rounds away.
  // A stated length is at least one month; the zero floor an open-ended tenancy
  // gets below is set directly and never passes through here.
  const wholeMonths = (n: number | null | undefined) =>
    n == null ? null : Math.max(1, Math.round(n));
  const statedMin = wholeMonths(listing.tenancy.min_stay_months);
  const statedMax = wholeMonths(listing.tenancy.max_stay_months);
  const stayMin =
    durationMonths ?? statedMin ?? (leaseTerm === "open_ended" || statedMax !== null ? 0 : null);
  const cappedAt = durationMonths ?? statedMax;
  // A swapped range would otherwise be an empty interval, matching no bucket at
  // all — the one failure mode that hides a listing rather than over-showing it.
  const stayMax = cappedAt !== null && stayMin !== null ? Math.max(cappedAt, stayMin) : cappedAt;

  // Not in the extraction schema: the flag is read from the post text so it
  // costs no re-extraction. The lookbehind window rejects "uden mulighed for
  // forlængelse" / "kan ikke forlænges" without missing the plain offers.
  const extensionPossible =
    leaseTerm === "fixed_term" &&
    /forlæng/i.test(postText) &&
    !/(?:ikke|uden|ingen)(?:\W+\w+){0,3}\W*forlæng/i.test(postText);

  // A lump sum for the stay ("13.000 kr. i alt for perioden") is a real price,
  // not a move-in total; normalise it to the monthly figure every filter, sort
  // and card speaks. That needs the stay's length: a lump sum with no dates
  // stays unpriced, and so does a sub-month stay — zero whole months is
  // nothing to divide by, and one would overstate a two-week rent.
  const monthlyRent =
    listing.rent.dkk ??
    (listing.rent.period_total_dkk !== null && durationMonths !== null && durationMonths >= 1
      ? Math.round(listing.rent.period_total_dkk / durationMonths)
      : null);

  const extras = listing.monthly_extras.reduce((sum, e) => sum + (e.dkk ?? 0), 0);
  const rentAllIn = monthlyRent === null ? null : monthlyRent + extras;
  if (listing.monthly_extras.some((e) => e.dkk === null) && !warnings.includes("unpriced_extras")) {
    warnings.push("unpriced_extras");
  }

  // The model reports deposit as either kroner or a multiplier; only here do we
  // multiply, and only when both halves are actually present.
  const depositDkk =
    listing.deposit?.dkk ??
    (listing.deposit?.months != null && monthlyRent != null
      ? listing.deposit.months * monthlyRent
      : null);

  // Forudbetalt leje is real cash at move-in but never refundable deposit, so
  // it is resolved the same way and kept in its own column.
  const prepaidDkk =
    listing.prepaid_rent_dkk ??
    (listing.prepaid_rent_months != null && monthlyRent != null
      ? listing.prepaid_rent_months * monthlyRent
      : null);

  // What a tenant actually has to have in the bank. Unknown rent makes the
  // whole total meaningless, so it stays null rather than reporting a partial.
  const moveInCost = rentAllIn === null ? null : rentAllIn + (depositDkk ?? 0) + (prepaidDkk ?? 0);

  // Resolve an ambiguous price by plausibility rather than by word order:
  // 9785 kr for a 108 m² Nordhavn flat is a quarter of market, so it's the room.
  let resolved: Derived["rent_covers_resolved"] = null;
  if (listing.rent.covers === "unclear" && rentAllIn !== null) {
    const roomRate = listing.room_sqm ? rentAllIn / listing.room_sqm : null;
    const homeRate = listing.home_sqm ? rentAllIn / listing.home_sqm : null;
    const plausible = (r: number | null) =>
      r !== null && r >= PLAUSIBLE_KR_PER_SQM.min && r <= PLAUSIBLE_KR_PER_SQM.max;
    if (plausible(roomRate) && !plausible(homeRate)) resolved = "room";
    else if (plausible(homeRate) && !plausible(roomRate)) resolved = "whole_home";
  }

  const covers = listing.rent.covers === "unclear" ? resolved : listing.rent.covers;
  // A room price over the whole home's area is not a rate: 4100 kr for a room
  // in a 414 m² kollektiv came out at 15 kr/m² and tripped the implausibility
  // warning. A price that buys a room divides by the room or not at all; only
  // an unresolved price on a whole-home offer keeps the fallback.
  const buysRoom = covers === "room" || (covers === null && listing.record_type !== "home_offer");
  const sqm = buysRoom
    ? listing.room_sqm
    : covers === "whole_home"
      ? listing.home_sqm
      : (listing.room_sqm ?? listing.home_sqm);
  const rentPerSqm = rentAllIn !== null && sqm ? Math.round((rentAllIn / sqm) * 10) / 10 : null;

  if (rentPerSqm !== null && (rentPerSqm < CREDIBLE_KR_PER_SQM.min || rentPerSqm > CREDIBLE_KR_PER_SQM.max)) {
    warnings.push("implausible_rent_per_sqm");
  }

  const inScope =
    (listing.record_type === "room_offer" || listing.record_type === "home_offer") &&
    listing.neighborhood !== null &&
    METRO.has(listing.neighborhood) &&
    !warnings.includes("home_not_yet_built") &&
    !isHousingSwap(listing.title ?? "", postText) &&
    !isHolidayLet(listing.title ?? "", postText) &&
    !isForSale(listing.title ?? "", postText) &&
    !isWantedAd(listing.title ?? "", postText)
      ? 1
      : 0;

  return {
    kommune: listing.neighborhood ? (KOMMUNE[listing.neighborhood] ?? listing.neighborhood) : null,
    rent_all_in_dkk: rentAllIn,
    deposit_dkk: depositDkk,
    prepaid_rent_dkk: prepaidDkk,
    move_in_cost_dkk: moveInCost,
    rent_per_sqm: rentPerSqm,
    rent_covers_resolved: resolved,
    lease_term_resolved: leaseTerm,
    duration_months: durationMonths,
    stay_min_months: stayMin,
    stay_max_months: stayMax,
    extension_possible: extensionPossible,
    in_scope: inScope,
    warnings,
    title: titleFor(listing, dwelling),
    dwelling,
    move_in_asap: moveInAsap,
  };
}
