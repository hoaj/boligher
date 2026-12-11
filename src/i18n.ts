/**
 * The server's dictionary: every string the server writes to a user — API error
 * bodies, the two HTML shells, and the mails.
 *
 * It lives here and not in src/web/server.ts because src/jobs/notify.ts needs
 * the same mail strings and runs in the WORKER container: importing server.ts
 * would start Bun.serve inside a cron job and the run would never exit. It is
 * not in src/mail.ts either — that file holds the transport and no user-facing
 * text, which is what keeps it readable.
 *
 * Form (the browser dictionaries in public/*.html copy it):
 *   T[lang][key] is a string; {name} in it is replaced from `vars`.
 *   A missing key falls back to Danish, then to the key itself — never to
 *   "undefined" on someone's screen.
 *   Danish is the source language: an English string may be missing, a Danish
 *   one may not.
 *
 * Two words that are NOT synonyms, and the reason each has its own key:
 *   listing/lejemål — an ad on boligher (what the site publishes)
 *   post/opslag     — the Facebook post it was scraped from
 * "Åbn opslaget på Facebook" must never become "Åbn lejemålet på Facebook".
 *
 * The four pages under public/admin/ stay Danish on purpose: an internal panel
 * for one operator, where translating is work nobody reads. Their API errors go
 * through this file anyway, because carving them out would cost more than it
 * saves.
 */

export type Lang = "da" | "en";

/**
 * The language of a request that has no session behind it. Browsers send the
 * list already in preference order, so the q-values are not parsed.
 */
export function acceptLang(header: string | null): Lang {
  for (const part of (header ?? "").split(",")) {
    const tag = part.split(";")[0]!.trim().toLowerCase();
    if (tag.startsWith("da")) return "da";
    if (tag.startsWith("en")) return "en";
  }
  return "da";
}

const DA = {
  // --- shared answers ---
  methodNotAllowed: "Metoden er ikke understøttet",
  badRequest: "Ugyldig anmodning",
  notFound: "Findes ikke",
  serverError: "Der skete en fejl",
  busy: "Der er travlt lige nu. Prøv igen om et øjeblik",
  mustBeLoggedIn: "Du skal være logget ind",
  adminKeyBad: "Adgangsnøglen mangler eller er forkert",
  toFrontPage: "Til forsiden",
  myAccount: "Min konto",
  // The same two units public/konto.html spells out; the digest prints them.
  unitKr: "kr.",
  unitSqm: "kvm",

  // --- login, signup, reset ---
  notAnEmail: "Det ligner ikke en mailadresse",
  passwordTooShort: "Adgangskoden skal være mindst {n} tegn",
  tooManyAttempts: "For mange forsøg. Prøv igen om et kvarter",
  emailTaken: "Der findes allerede en konto med den adresse. Log ind, eller vælg Glemt adgangskode",
  badCredentials: "Forkert mailadresse eller adgangskode",
  resetLinkSpent: "Linket er udløbet eller allerede brugt. Bed om et nyt",
  accountGone: "Kontoen findes ikke længere",
  wrongCurrentPassword: "Den nuværende adgangskode er forkert",
  badRole: "Ugyldig rolle",
  badLang: "Ugyldigt sprog",
  verifyLinkBad:
    "Linket er udløbet eller ugyldigt. Log ind og bed om en ny bekræftelsesmail under Min konto.",
  emailInUse: "En anden konto bruger allerede den mailadresse.",

  // --- mail caps ---
  mailCooldown: "Vi sendte lige en mail til den adresse. Vent ti minutter, før du beder om en ny",
  mailDailyCap: "Du har nået dagens grænse for mails",
  mailFlowCap: "Der går for mange mails ud lige nu. Prøv igen i morgen",
  mailSendFailed: "Vi kunne ikke sende mailen. Prøv igen om et par minutter",

  // --- gemte søgninger ---
  unknownFilter: "Ukendt filter: {key}",
  agentCap: "Du kan højst have {n} gemte søgninger. Slet en, før du gemmer en ny",
  agentNeedsFilter: "Vælg mindst ét filter, før du gemmer søgningen",

  // --- afmeldingssiden ---
  // Three states of /agent/afmeld: a spent link, the question, and the answer.
  unsubGoneTitle: "Linket virker ikke længere",
  unsubGone: "Linket virker ikke længere. Dine gemte søgninger ligger under {account}.",
  unsubAskTitle: "Slå mailen fra?",
  unsubAsk:
    "Vil du slå mailen fra for den gemte søgning \"{name}\"? Søgningen bliver liggende på din konto.",
  unsubButton: "Slå mailen fra",
  unsubDoneTitle: "Mailen er slået fra",
  unsubDoneLead: "Du får ikke flere mails om \"{name}\".",
  unsubKeptTitle: "Søgningen er der stadig",
  unsubKeptBody:
    "Vi har kun slukket mailen. Filtrene ligger under bogmærket, og du kan slå mailen til igen med ét tryk.",
  unsubUndo: "Slå mailen til igen",
  unsubSeeListings: "Se lejemålene",
  unsubManage: "Styr alle mine gemte søgninger",
  unsubNoLogin:
    "Linket i mailen virker uden login. Ellers skulle du finde din adgangskode frem, hver gang du ville afmelde. Det slukker kun mailen for denne ene søgning og sletter ikke noget.",
  unsubOnTitle: "Mailen er slået til igen",
  unsubOnLead: "Du får igen mail om \"{name}\", så snart et nyt lejemål matcher.",

  // --- udlejerens egne lejemål ---
  listingCap: "Du kan højst have {n} lejemål på boligher",
  tooManyImages: "Du kan højst uploade {n} billeder",
  imageTooBig: "Hvert billede må højst fylde 5 MB",
  imageUnreadable: "Vi kunne ikke læse billedet. Brug JPEG, PNG, WebP eller GIF",
  imagesSaveFailed: "Vi kunne ikke gemme billederne. Prøv igen om lidt.",
  missingContentLength: "Anmodningen mangler Content-Length",
  requestTooLarge: "Anmodningen er for stor",
  badStatus: "Ugyldig status",
  listingFlaggedLocked: "Lejemålet afventer kontrol og kan ikke ændres endnu",
  listingRejectedLocked: "Lejemålet er afvist efter kontrol og kan ikke genaktiveres",
  listingSameStatus: "Lejemålet har allerede den status",
  listingNotFound: "Lejemålet findes ikke",
  listingInactive: "Lejemålet er ikke længere aktivt",
  draftTooLong: "Teksten er for lang. Højst {n} tegn",
  draftFailed: "Vi kunne ikke læse teksten lige nu. Udfyld felterne selv, eller prøv igen om lidt",

  // --- grupper og rapporter ---
  notAGroupLink:
    "Det ligner ikke et link til en Facebook-gruppe. Kopiér adressen fra gruppens forside",
  tooManySuggestions: "For mange forslag lige nu. Prøv igen om en time",
  tooMuchFeedback: "Der er kommet mange beskeder lige nu. Prøv igen om en time",
  emptyFeedback: "Skriv en besked først",
  pickReportReason: "Vælg hvad der er galt med lejemålet",
  alreadyReported: "Lejemålet er lige blevet rapporteret. Vi kigger på det",

  // --- mails ---
  signupMailSubject: "Bekræft din konto på boligher",
  signupMailIntro: "Der er oprettet en konto på boligher med denne mailadresse.",
  // Mailene har en knap nu, ikke et link i en sætning. Leden siger hvad der er
  // sket, knappen hvad man gør — derfor gentager ingen af dem sit emnefelt.
  signupMailAsk: "Tryk på knappen for at bekræfte adressen og tage kontoen i brug.",
  signupMailCta: "Bekræft min konto",
  signupMailFooter:
    "Linket virker i 24 timer. Har du ikke selv oprettet kontoen, behøver du ikke gøre noget. Kontoen kan ikke bruges, før adressen er bekræftet.",

  resetMailSubject: "Nulstil din adgangskode på boligher",
  resetMailAsk: "Der er bedt om en ny adgangskode til din boligher-konto.",
  resetMailCta: "Vælg ny adgangskode",
  resetMailFooter:
    "Linket virker i én time. Har du ikke bedt om at nulstille, kan du se bort fra mailen. Din adgangskode er uændret.",

  verifyMailSubject: "Bekræft din mailadresse på boligher",
  verifyMailHello: "Hej{name},",
  verifyMailAsk: "Du har tilføjet denne adresse til din boligher-konto.",
  verifyMailCta: "Bekræft mailadresse",
  verifyMailFooter: "Linket virker i 24 timer. Har du ikke bedt om denne mail, kan du se bort fra den.",

  digestSubjectOne: "1 nyt lejemål i din gemte søgning \"{name}\"",
  digestSubjectMany: "{n} nye lejemål i din gemte søgning \"{name}\"",
  digestHeadingOne: "1 nyt lejemål",
  digestHeadingMany: "{n} nye lejemål",
  // The name arrives already quoted and marked up, so the sentence stays one
  // string instead of three fragments the translator cannot see the order of.
  digestInSearch: "i din søgning {name}",
  digestMore: "…og {n} mere",
  // One label for both places a lejemål is opened from: the button under a
  // single listing, and the line under every row when there are several.
  digestOpen: "Se lejemålet",
  digestCriteria: "Kriterier",
  digestWhy:
    "Du får denne mail, fordi du har gemt søgningen \"{name}\" med mail slået til. Vi sender, så snart der er noget nyt — og kun så.",
  digestAllSearches: "Alle mine søgninger",
  digestPrivacy: "Privatliv",
  digestUnsubscribe: "Slå mailen fra for denne søgning",
  digestFallbackTitle: "Lejemål",
  // Same wording as the card: what we know is that we did not find a price,
  // not that the post left it out.
  digestNoPrice: "Ingen pris fundet",
  digestAvailable: "ledig {date}",

  // --- abonnement ---
  // The answer to turning a bell on without a subscription. 402 with this
  // text; the page draws the teaser with the price from its own /api/me.
  agentMailNeedsSub: "Mail om nye lejemål kræver et abonnement",
  subNotConfigured: "Betaling er ikke sat op endnu. Prøv igen senere",
  subAlreadyActive: "Du har allerede et aktivt abonnement",
  subNone: "Du har ikke noget abonnement",
  subEnded: "Abonnementet er udløbet. Tegn et nyt for at få mail igen",
  subNeedsEmail: "Bekræft din mailadresse, før du opgraderer",

  // --- kriterielinjen i mailen ---
  // The chip spellings from public/index.html, so the line under the heading
  // reads exactly like the filter chips the search was saved from. The site
  // composes these in the browser; the worker cannot reach that dictionary.
  rangeExact: "{from} {unit}",
  rangeBetween: "{from}-{to} {unit}",
  rangeAtLeast: "mindst {from} {unit}",
  rangeAtMost: "maks. {to} {unit}",
  chipMore: "+{n}",
  chipRoom: "værelse",
  chipFlat: "lejlighed",
  chipHouse: "hus",
  chipAnnex: "anneks",
  chipAllotment: "kolonihavehus",
  chipFormUnknown: "boligform ikke oplyst",
  // The card's own words for a listing with no område, so the filter that
  // reaches those listings reads like the listings it reaches.
  chipAreaUnknown: "område ukendt",
  chipShared: "kollektiv/kollegie",
  chipWholeHome: "helt lejemål",
  chipFurnished: "møbleret",
  chipPartlyFurnished: "delvist møbleret",
  chipUnfurnished: "umøbleret",
  chipTenantChoice: "møblering valgfri",
  chipFurnishingUnknown: "møblering ikke oplyst",
  chipCprAllowed: "cpr-registrering mulig",
  chipCprNot: "cpr-registrering ikke mulig",
  chipCprUnknown: "cpr-registrering ikke oplyst",
  chipSourceFacebook: "Facebook",
  chipSourceManual: "opslået på boligher",
  chipSourceHeimstaden: "Heimstaden",
  chipSourceKereby: "Kereby",
  chipSourceLetsStay: "Lets Stay",
  chipSourceBalder: "Balder",
  chipSourceAkf: "AKF",
  chipSourceNewsec: "Newsec",
  chipRooms1: "1 værelse",
  chipRooms2: "2 værelser",
  chipRooms3: "3 værelser",
  chipRooms4: "4 værelser",
  chipRooms5plus: "5+ værelser",
  chipRoomsUnknown: "antal værelser ikke oplyst",
  chipWoman: "kvinde",
  chipMan: "mand",
  chipOtherGender: "andet køn",
  chipAnyGender: "alle køn / ikke oplyst",
  chipPeriodLt3: "under 3 mdr.",
  chipPeriod3to6: "3-6 mdr.",
  chipPeriod6to12: "6-12 mdr.",
  chipPeriod12plus: "mere end 1 år",
  chipPeriodOpen: "ubegrænset",
  chipPeriodUnknown: "periode ikke oplyst",
  chipMoveIn: "indflytning senest {date}",
  chipQuality: "kun lejemål med pris, boligform og område",

  // --- beskeder ---
  // Svarene fra /api/beskeder. "Kan ikke skrives til" dækker fire ting med
  // vilje: intet lejemål, ikke udgivet, skrabet fra Facebook, eller en udlejer
  // der ikke har slået beskeder til. De er alle sammen "her kan du ikke skrive".
  msgClosed: "Der kan ikke skrives til dette lejemål",
  msgOwnListing: "Det er dit eget lejemål",
  msgEmpty: "Skriv en besked først",
  msgTooLong: "Beskeden må højst være på {n} tegn",
  msgThreadCap: "Du har skrevet til mange nye lejemål i dag. Prøv igen i morgen",

  // --- beskedmail ---
  msgMailSubject: "Ny besked om {title}",
  msgMailIntro: "{name} har skrevet til dig om {title}.",
  msgMailCta: "Svar på boligher",
  msgMailFooter:
    "Du får denne mail, fordi nogen har skrevet til dig om et lejemål på boligher. Svar på siden — der sendes ikke en mail for hver besked, kun når en samtale har noget nyt, du ikke har set.",
  /** Navnet mangler på en konto uden profilnavn; rollen er sandere end en tom streng. */
  msgMailSomeone: "En bruger",
  msgMailNoTitle: "dit lejemål",

  // --- landingssider (/lejemaal, /vaerelser, /lejligheder) og /huslejer ---
  // Danish at the bare path and English at ?lang=en, the front page's own
  // pattern; src/web/seo.ts picks the language from the query.
  seoPlaceAll: "København og omegn",
  /** The one kommune that is also a landing and reads differently in English. */
  seoCopenhagen: "København",
  seoHeadAll: "Lejemål i {place}",
  seoHeadRooms: "Værelser til leje i {place}",
  seoHeadFlats: "Lejligheder til leje i {place}",
  seoLede: "{n} lejemål fra Facebook-grupperne de sidste {days} dage. Hvert lejemål står her én gang, også når det er slået op i flere grupper.",
  seoLedeOne: "1 lejemål fra Facebook-grupperne de sidste {days} dage.",
  seoEmpty: "Der er ingen lejemål her lige nu. Listen opdateres hver time.",
  seoDescription: "{head}: {n} aktuelle lejemål fra Facebook-grupperne, samlet ét sted og opdateret hver time. Filtrér på pris, størrelse og lejeperiode.",
  seoOpenAll: "Se listen med filtre",
  seoMore: "…og {n} mere på listen",
  seoOtherKinds: "Andre boligtyper",
  seoPlaces: "Områder",
  seoNoPrice: "Ingen pris fundet",

  // The site's chrome on /huslejer: the same words public/index.html paints.
  siteTagline: "Lejemål fra Facebook-opslag samlet ét sted",
  siteNavListings: "Lejemål",
  siteNavPrices: "Prisudvikling",
  siteNavCreate: "Opret lejemål",
  siteNavMessages: "Beskeder",
  siteNavAccount: "Konto",
  /** The DA/EN switch's name, in the page's own language. */
  siteLanguage: "Sprog",
  siteFootNote: "Vi henter de fleste opslag automatisk fra offentlige boliggrupper på Facebook, og en sprogmodel læser dem igennem. Modellen kan tage fejl. Pris, størrelse og område på kortene er modellens læsning af teksten, ikke udlejerens ord. Tjek altid det originale opslag på Facebook, før du handler på et tal.",
  siteFootGroups: "Se hvilke Facebook-grupper opslagene kommer fra",
  siteFootBrowse: "Se også:",
  siteFootAll: "Alle lejemål",
  siteFootRooms: "Værelser til leje",
  siteFootFlats: "Lejligheder til leje",

  // --- /huslejer ---
  rentsTitle: "Huslejer i København og omegn",
  rentsLead: "Sådan har medianhuslejen for værelser og lejligheder udviklet sig måned for måned, i alt, efter område og efter udlejer, over alt det boligher har læst siden {month}.",
  rentsLeadEmpty: "Huslejen for værelser og lejligheder i København og omegn.",
  rentsUpdated: "Opdateret {date}.",
  rentsExplain: "Medianen er den midterste husleje: halvdelen af lejemålene med pris koster mere, halvdelen mindre. Et lejemål tæller i den måned, det første gang blev slået op, også når det siden er udløbet. Huslejen er lejen plus de faste udgifter, opslaget nævner. Vil du vælge filtre selv, så brug {link}, som viser gennemsnittet.",
  rentsNow: "{label}, de sidste {days} dage: {figures} i median.",
  rentsNowLabel: "Lige nu",
  rentsNowRoom: "et værelse {kr}",
  rentsNowFlat: "en lejlighed {kr}",
  rentsAnd: " og ",
  rentsRooms: "Værelser",
  rentsFlats: "Lejligheder",
  rentsRoomsNoun: "værelser",
  rentsFlatsNoun: "lejligheder",
  rentsRoomOne: "et værelse",
  rentsFlatOne: "en lejlighed",
  rentsCap: "{label} · medianhusleje",
  rentsUntil: "{month} (til og med {day})",
  rentsSoFar: "{month}, hidtil",
  rentsCardHint: "Median pr. måned af {n} {noun} med pris siden {month}.",
  rentsCardLink: "Se gennemsnittet i Prisudvikling",
  rentsBadge: "{pct} fra {from} til {to}",
  rentsAria: "{label}: medianhusleje pr. måned fra {from} til {to}. Tallene står også i tabellerne under grafen.",
  rentsByArea: "Efter område",
  rentsByOwner: "Efter udlejer",
  rentsWithPrice: "{n} med pris",
  rentsTable: "Alle måneder som tabel",
  rentsArea: "Område",
  rentsOwner: "Udlejer",
  rentsTotal: "I alt",
  rentsTooFew: "for få",
  rentsThin: "For få {noun} med pris til en median: {names}.",
  rentsFeedNote: "Fra {month} er lejemål direkte fra udlejerne med ({names}): de er {n} af {total} {noun} med pris i {monthName} og trækker medianen {dir} til {median}, mens opslagene fra Facebook alene ligger på {facebook}.",
  rentsUp: "op",
  rentsDown: "ned",
  rentsMore: "{pct} mere",
  rentsLess: "{pct} mindre",
  rentsQTrend: "Hvordan har medianhuslejen for {one} udviklet sig?",
  rentsATrend: "Medianen for {one} var {a} i {from} og {b} i {to}, {moved}.",
  rentsATrendOne: "Medianen for {one} var {b} i {to}.",
  rentsALatest: "I {month} er den {c}.",
  rentsQAreas: "Hvilke områder er steget og faldet mest?",
  rentsAAreas: "For {noun} er medianen {bits}.",
  rentsRose: "steget mest i {say}",
  rentsFell: "faldet mest i {say}",
  rentsSay: "{area}, fra {a} i {from} til {b} i {to} ({pct})",
  rentsAAreasTail: "Hvert område er målt fra sin første til sin seneste hele måned med mindst {n} lejemål med pris.",
  rentsQOwners: "Hvordan ligger udlejernes priser i forhold til private udlejere på Facebook?",
  rentsAOwnersAll: "Alle {n} {noun} med pris kommer indtil videre fra Facebook-grupperne.",
  rentsAOwnersMost: "{n} af de {total} {noun} med pris kommer fra Facebook-grupperne; udlejerne selv har endnu for få til en median.",
  rentsAOwners: "I {month} er medianen for {noun} fra Facebook-grupperne {fb}, mod {list}.",
  rentsQNow: "Hvad koster det at leje i København lige nu?",
  rentsANowRoom: "Et værelse koster typisk {kr} om måneden, medianen af {n} værelser med pris.",
  rentsANowFlat: "En lejlighed koster typisk {kr}, medianen af {n} lejligheder med pris.",
  rentsANowTail: "Begge tal er over de lejemål, der er slået op de sidste {days} dage.",
  rentsQSource: "Hvor kommer tallene fra?",
  rentsASource: "Fra boligopslag i de offentlige Facebook-grupper for bolig i København og omegn, fra lejemål slået op direkte på boligher, og fra udlejernes egne lister ({feeds}). Under \"efter udlejer\" står de hver for sig. Huslejen er den månedlige leje plus de faste månedlige udgifter, opslaget nævner, fx aconto. Alle tal er medianer: den midterste husleje, så halvdelen koster mere og halvdelen mindre. Et lejemål tæller i den måned, det første gang blev slået op, også når det siden er udløbet, og én gang, også når det er slået op i flere grupper. En sprogmodel læser opslagene, så et enkelt tal kan være forkert; medianen tåler det bedre end et gennemsnit. Tallene opdateres hver time.",
  rentsFaq: "Spørgsmål og svar",
  rentsDescTrend: "Hvordan har huslejen i København udviklet sig?",
  rentsDescNow: "Hvad koster det at leje i København?",
  rentsDescSince: "Medianhusleje for {nouns} måned for måned siden {month}, efter område og udlejer.",
  rentsDescRoom: "Et værelse koster typisk {kr} om måneden lige nu.",
  rentsDescHourly: "Opdateret hver time.",
  // The front page's <title> and description, which the server writes for
  // /?lang=en. The Danish pair is the static one in public/index.html.
  frontTitle: "boligher · lejemål i København",
  frontDescription: "Boligopslag fra Facebook-grupperne i København og omegn. Hvert lejemål står her én gang, og du kan filtrere på pris, størrelse, bydel og periode.",

} as const;

export type Key = keyof typeof DA;

/** Danish is the source; a key missing here falls back to it. */
const EN: Partial<Record<Key, string>> = {
  methodNotAllowed: "That method is not supported",
  badRequest: "Invalid request",
  notFound: "Not found",
  serverError: "Something went wrong",
  busy: "Things are busy right now. Try again in a moment",
  mustBeLoggedIn: "You need to be logged in",
  adminKeyBad: "The access key is missing or wrong",
  toFrontPage: "To the front page",
  myAccount: "My account",
  unitKr: "kr.",
  unitSqm: "sqm",

  notAnEmail: "That does not look like an email address",
  passwordTooShort: "The password must be at least {n} characters",
  tooManyAttempts: "Too many attempts. Try again in fifteen minutes",
  emailTaken: "That address already has an account. Log in, or choose Forgot password",
  badCredentials: "Wrong email address or password",
  resetLinkSpent: "The link has expired or has already been used. Ask for a new one",
  accountGone: "The account no longer exists",
  wrongCurrentPassword: "The current password is wrong",
  badRole: "Invalid role",
  badLang: "Invalid language",
  verifyLinkBad:
    "The link has expired or is invalid. Log in and ask for a new confirmation mail under My account.",
  emailInUse: "Another account already uses that address.",

  mailCooldown: "We just sent a mail to that address. Wait ten minutes before asking for another",
  mailDailyCap: "You have reached today's mail limit",
  mailFlowCap: "Too many mails are going out right now. Try again tomorrow",
  mailSendFailed: "We could not send the mail. Try again in a few minutes",

  unknownFilter: "Unknown filter: {key}",
  agentCap: "You can keep at most {n} saved searches. Delete one before saving a new one",
  agentNeedsFilter: "Choose at least one filter before saving the search",

  unsubGoneTitle: "This link no longer works",
  unsubGone: "This link no longer works. Your saved searches are under {account}.",
  unsubAskTitle: "Turn off the mail?",
  unsubAsk:
    "Turn off the mail for the saved search \"{name}\"? The search stays on your account.",
  unsubButton: "Turn off the mail",
  unsubDoneTitle: "The mail is off",
  unsubDoneLead: "You get no more mail about \"{name}\".",
  unsubKeptTitle: "The search is still there",
  unsubKeptBody:
    "We only turned off the mail. The filters are under the bookmark, and you can turn the mail back on with one tap.",
  unsubUndo: "Turn the mail back on",
  unsubSeeListings: "See the listings",
  unsubManage: "Manage all my saved searches",
  unsubNoLogin:
    "The link in the mail works without a login. Otherwise you would have to dig out a password every time you wanted to unsubscribe. It only turns off the mail for this one search, and it deletes nothing.",
  unsubOnTitle: "The mail is back on",
  unsubOnLead: "You get mail about \"{name}\" again, as soon as a new listing matches.",

  listingCap: "You can have at most {n} listings on boligher",
  tooManyImages: "You can upload at most {n} photos",
  imageTooBig: "Each photo may be at most 5 MB",
  imageUnreadable: "We could not read the photo. Use JPEG, PNG, WebP or GIF",
  imagesSaveFailed: "We could not save the photos. Try again shortly.",
  missingContentLength: "The request is missing Content-Length",
  requestTooLarge: "The request is too large",
  badStatus: "Invalid status",
  listingFlaggedLocked: "The listing is awaiting review and cannot be changed yet",
  listingRejectedLocked: "The listing was rejected after review and cannot be reactivated",
  listingSameStatus: "The listing already has that status",
  listingNotFound: "The listing does not exist",
  listingInactive: "The listing is no longer active",
  draftTooLong: "The text is too long. At most {n} characters",
  draftFailed: "We could not read the text right now. Fill the fields in yourself, or try again shortly",

  notAGroupLink:
    "That does not look like a link to a Facebook group. Copy the address from the group's front page",
  tooManySuggestions: "Too many suggestions right now. Try again in an hour",
  tooMuchFeedback: "A lot of messages have come in just now. Try again in an hour",
  emptyFeedback: "Write a message first",
  pickReportReason: "Choose what is wrong with the listing",
  alreadyReported: "The listing was just reported. We are looking into it",

  signupMailSubject: "Confirm your boligher account",
  signupMailIntro: "An account was created on boligher with this email address.",
  signupMailAsk: "Press the button to confirm the address and start using the account.",
  signupMailCta: "Confirm my account",
  signupMailFooter:
    "The link works for 24 hours. If you did not create the account yourself, do nothing. The account cannot be used until the address is confirmed.",

  resetMailSubject: "Reset your boligher password",
  resetMailAsk: "A new password has been requested for your boligher account.",
  resetMailCta: "Choose a new password",
  resetMailFooter:
    "The link works for one hour. If you did not ask to reset it, ignore this mail. Your password is unchanged.",

  verifyMailSubject: "Confirm your email address on boligher",
  verifyMailHello: "Hi{name},",
  verifyMailAsk: "You have added this address to your boligher account.",
  verifyMailCta: "Confirm email address",
  verifyMailFooter: "The link works for 24 hours. If you did not ask for this mail, ignore it.",

  digestSubjectOne: "1 new listing in your saved search \"{name}\"",
  digestSubjectMany: "{n} new listings in your saved search \"{name}\"",
  digestHeadingOne: "1 new listing",
  digestHeadingMany: "{n} new listings",
  digestInSearch: "in your search {name}",
  digestMore: "…and {n} more",
  digestOpen: "See the listing",
  digestCriteria: "Criteria",
  digestWhy:
    "You get this mail because you saved the search \"{name}\" with mail turned on. We send as soon as there is something new — and only then.",
  digestAllSearches: "All my searches",
  digestPrivacy: "Privacy",
  digestUnsubscribe: "Turn off the mail for this search",
  digestFallbackTitle: "Listing",
  digestNoPrice: "No price found",
  digestAvailable: "available {date}",

  agentMailNeedsSub: "Mail about new listings needs a subscription",
  subNotConfigured: "Payments are not set up yet. Try again later",
  subAlreadyActive: "You already have an active subscription",
  subNone: "You have no subscription",
  subEnded: "The subscription has ended. Take out a new one to get mail again",
  subNeedsEmail: "Confirm your email address before you upgrade",

  rangeExact: "{from} {unit}",
  rangeBetween: "{from}-{to} {unit}",
  rangeAtLeast: "at least {from} {unit}",
  rangeAtMost: "at most {to} {unit}",
  chipMore: "+{n}",
  chipRoom: "room",
  chipFlat: "flat",
  chipHouse: "house",
  chipAnnex: "annex",
  chipAllotment: "allotment house",
  chipFormUnknown: "type of home not stated",
  chipAreaUnknown: "area unknown",
  chipShared: "shared living/dormitory",
  chipWholeHome: "whole home",
  chipFurnished: "furnished",
  chipPartlyFurnished: "partly furnished",
  chipUnfurnished: "unfurnished",
  chipTenantChoice: "furnishing optional",
  chipFurnishingUnknown: "furnishing not stated",
  chipCprAllowed: "CPR registration possible",
  chipCprNot: "CPR registration not possible",
  chipCprUnknown: "CPR registration not stated",
  chipSourceFacebook: "Facebook",
  chipSourceManual: "posted on boligher",
  chipSourceHeimstaden: "Heimstaden",
  chipSourceKereby: "Kereby",
  chipSourceLetsStay: "Lets Stay",
  chipSourceBalder: "Balder",
  chipSourceAkf: "AKF",
  chipSourceNewsec: "Newsec",
  chipRooms1: "1 room",
  chipRooms2: "2 rooms",
  chipRooms3: "3 rooms",
  chipRooms4: "4 rooms",
  chipRooms5plus: "5+ rooms",
  chipRoomsUnknown: "number of rooms not stated",
  chipWoman: "woman",
  chipMan: "man",
  chipOtherGender: "another gender",
  chipAnyGender: "any gender / not stated",
  chipPeriodLt3: "under 3 months",
  chipPeriod3to6: "3-6 months",
  chipPeriod6to12: "6-12 months",
  chipPeriod12plus: "more than 1 year",
  chipPeriodOpen: "open-ended",
  chipPeriodUnknown: "lease period not stated",
  chipMoveIn: "move in by {date}",
  chipQuality: "only listings with price, type of home and area",

  msgClosed: "This listing cannot be messaged",
  msgOwnListing: "That is your own listing",
  msgEmpty: "Write a message first",
  msgTooLong: "A message can be at most {n} characters",
  msgThreadCap: "You have written to a lot of new listings today. Try again tomorrow",

  msgMailSubject: "New message about {title}",
  msgMailIntro: "{name} has written to you about {title}.",
  msgMailCta: "Reply on boligher",
  msgMailFooter:
    "You are getting this email because someone wrote to you about a listing on boligher. Reply on the site — there is no email per message, only when a conversation has something new you have not seen.",
  msgMailSomeone: "A user",
  msgMailNoTitle: "your listing",

  frontTitle: "boligher · homes to rent in Copenhagen",
  frontDescription: "Rental posts from the Facebook groups in Copenhagen and around. Every listing appears here once, and you can filter by price, size, area and period.",

  seoPlaceAll: "Copenhagen and surroundings",
  seoCopenhagen: "Copenhagen",
  seoHeadAll: "Homes to rent in {place}",
  seoHeadRooms: "Rooms to rent in {place}",
  seoHeadFlats: "Flats to rent in {place}",
  seoLede: "{n} listings from the Facebook groups in the last {days} days. Each listing appears here once, even when it was posted in several groups.",
  seoLedeOne: "1 listing from the Facebook groups in the last {days} days.",
  seoEmpty: "There are no listings here right now. The list is updated every hour.",
  seoDescription: "{head}: {n} current listings from the Facebook groups, in one place and updated every hour. Filter by price, size and rental period.",
  seoOpenAll: "Open the list with filters",
  seoMore: "…and {n} more on the list",
  seoOtherKinds: "Other home types",
  seoPlaces: "Areas",
  seoNoPrice: "No price found",

  siteTagline: "Rentals from Facebook posts, all in one place",
  siteNavListings: "Listings",
  siteNavPrices: "Price trend",
  siteNavCreate: "Post a listing",
  siteNavMessages: "Messages",
  siteNavAccount: "Account",
  siteLanguage: "Language",
  siteFootNote: "We collect most posts automatically from public housing groups on Facebook, and a language model reads them. The model can get things wrong. The price, size and area on the cards are the model's reading of the text, not the landlord's own words. Always check the original post on Facebook before you act on a number.",
  siteFootGroups: "See which Facebook groups the posts come from",
  siteFootBrowse: "See also:",
  siteFootAll: "All listings",
  siteFootRooms: "Rooms to rent",
  siteFootFlats: "Flats to rent",

  rentsTitle: "Rents in Copenhagen and surroundings",
  rentsLead: "How the median rent for rooms and flats has moved month by month, in total, by area and by landlord, over everything boligher has read since {month}.",
  rentsLeadEmpty: "Rents for rooms and flats in Copenhagen and surroundings.",
  rentsUpdated: "Updated {date}.",
  rentsExplain: "The median is the middle rent: half the listings with a price cost more, half cost less. A listing counts in the month it was first posted, even if it has expired since. The rent is the rent plus the fixed costs the post names. To pick your own filters, use {link}, which shows the average.",
  rentsNow: "{label}, over the last {days} days, the median is {figures}.",
  rentsNowLabel: "Right now",
  rentsNowRoom: "{kr} for a room",
  rentsNowFlat: "{kr} for a flat",
  rentsAnd: " and ",
  rentsRooms: "Rooms",
  rentsFlats: "Flats",
  rentsRoomsNoun: "rooms",
  rentsFlatsNoun: "flats",
  rentsRoomOne: "a room",
  rentsFlatOne: "a flat",
  rentsCap: "{label} · median rent",
  rentsUntil: "{month} (up to {day})",
  rentsSoFar: "{month}, so far",
  rentsCardHint: "Median per month of {n} {noun} with a price since {month}.",
  rentsCardLink: "See the average in Price trend",
  rentsBadge: "{pct} from {from} to {to}",
  rentsAria: "{label}: median rent per month from {from} to {to}. The numbers are also in the tables below the chart.",
  rentsByArea: "By area",
  rentsByOwner: "By landlord",
  rentsWithPrice: "{n} with a price",
  rentsTable: "All months as a table",
  rentsArea: "Area",
  rentsOwner: "Landlord",
  rentsTotal: "Total",
  rentsTooFew: "too few",
  rentsThin: "Too few {noun} with a price for a median: {names}.",
  rentsFeedNote: "From {month}, listings straight from the landlords are included ({names}): they are {n} of the {total} {noun} with a price in {monthName} and pull the median {dir} to {median}, while the Facebook posts alone sit at {facebook}.",
  rentsUp: "up",
  rentsDown: "down",
  rentsMore: "{pct} more",
  rentsLess: "{pct} less",
  rentsQTrend: "How has the median rent for {one} developed?",
  rentsATrend: "The median for {one} was {a} in {from} and {b} in {to}, {moved}.",
  rentsATrendOne: "The median for {one} was {b} in {to}.",
  rentsALatest: "In {month} it is {c}.",
  rentsQAreas: "Which areas have risen and fallen the most?",
  rentsAAreas: "For {noun}, the median {bits}.",
  rentsRose: "rose most in {say}",
  rentsFell: "fell most in {say}",
  rentsSay: "{area}, from {a} in {from} to {b} in {to} ({pct})",
  rentsAAreasTail: "Each area is measured from its first to its latest full month with at least {n} listings with a price.",
  rentsQOwners: "How do the landlords' prices compare with private landlords on Facebook?",
  rentsAOwnersAll: "All {n} {noun} with a price come from the Facebook groups so far.",
  rentsAOwnersMost: "{n} of the {total} {noun} with a price come from the Facebook groups; the landlords themselves have too few for a median yet.",
  rentsAOwners: "In {month}, the median for {noun} from the Facebook groups is {fb}, against {list}.",
  rentsQNow: "What does it cost to rent in Copenhagen right now?",
  rentsANowRoom: "A room typically costs {kr} a month, the median of {n} rooms with a price.",
  rentsANowFlat: "A flat typically costs {kr}, the median of {n} flats with a price.",
  rentsANowTail: "Both figures cover the listings posted in the last {days} days.",
  rentsQSource: "Where do the numbers come from?",
  rentsASource: "From housing posts in the public Facebook groups for Copenhagen and surroundings, from listings posted directly on boligher, and from the landlords' own lists ({feeds}). Under \"by landlord\" each is shown on its own. The rent is the monthly rent plus the fixed monthly costs the post names, such as utilities on account. All figures are medians: the middle rent, so half cost more and half cost less. A listing counts in the month it was first posted, even if it has expired since, and once, even when it was posted in several groups. A language model reads the posts, so a single figure can be wrong; the median copes with that better than an average. The numbers are updated every hour.",
  rentsFaq: "Questions and answers",
  rentsDescTrend: "How have rents in Copenhagen developed?",
  rentsDescNow: "What does it cost to rent in Copenhagen?",
  rentsDescSince: "Median rent for {nouns} month by month since {month}, by area and landlord.",
  rentsDescRoom: "A room typically costs {kr} a month right now.",
  rentsDescHourly: "Updated every hour.",

};

const T: Record<Lang, Partial<Record<Key, string>>> = { da: DA, en: EN };

export function t(lang: Lang, key: Key, vars?: Record<string, string | number>): string {
  const template = T[lang][key] ?? DA[key] ?? key;
  if (!vars) return template;
  const filled = template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole);
  // "…virker til og med {date}." with a Danish date rendered "…12. sep..".
  // Danish month abbreviations END in a period and English ones do not, so one
  // string cannot punctuate its own sentence correctly in both languages. The
  // sentence keeps its period and the duplicate is dropped here — one place
  // rather than every string that ends on a date, including the next one.
  // Safe: an ellipsis is written "…" throughout this codebase, never "..".
  return filled.replace(/\.\./g, ".");
}
