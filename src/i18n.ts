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
  emailInUse: "Mailadressen er allerede i brug på en anden konto.",

  // --- mail caps ---
  mailCooldown: "Der er lige sendt en mail til den adresse — vent ti minutter, før du beder om en ny",
  mailDailyCap: "Du har nået dagens grænse for mails",
  mailFlowCap: "Der sendes for mange mails lige nu — prøv igen i morgen",
  mailSendFailed: "Mailen kunne ikke sendes lige nu. Prøv igen senere",

  // --- gemte søgninger ---
  unknownFilter: "Ukendt filter: {key}",
  agentCap: "Du kan højst have {n} gemte søgninger — slet en, før du gemmer en ny",
  agentNeedsFilter: "Vælg mindst ét filter, før du gemmer søgningen",

  // --- afmeldingssiden ---
  // Three states of /agent/afmeld: a spent link, the question, and the answer.
  unsubGoneTitle: "Linket virker ikke længere",
  unsubGone: "Linket virker ikke længere. Dine gemte søgninger kan du administrere under {account}.",
  unsubAskTitle: "Slå mailen fra?",
  unsubAsk:
    "Vil du slå mailen fra for den gemte søgning “{name}”? Søgningen bliver liggende på din konto.",
  unsubButton: "Slå mailen fra",
  unsubDoneTitle: "Mailen er slået fra",
  unsubDoneLead: "Du får ikke flere mails om “{name}”.",
  unsubKeptTitle: "Søgningen er der stadig",
  unsubKeptBody:
    "Vi har kun slukket mailen. Filtrene ligger under bogmærket, og du kan slå mailen til igen med ét tryk.",
  unsubUndo: "Fortryd — slå mailen til igen",
  unsubSeeListings: "Se lejemålene",
  unsubManage: "Styr alle mine gemte søgninger",
  unsubNoLogin:
    "Linket i mailen virker uden login — ellers ville en afmelding kræve en adgangskode, man ikke har ved hånden. Det slukker kun denne ene søgnings mail og kan ikke slette noget.",
  unsubOnTitle: "Mailen er slået til igen",
  unsubOnLead: "Du får igen mail om “{name}”, højst én gang i døgnet.",

  // --- udlejerens egne lejemål ---
  listingCap: "Du kan højst have {n} lejemål på boligher",
  tooManyImages: "Du kan højst uploade {n} billeder",
  imageTooBig: "Hvert billede må højst fylde 5 MB",
  imageUnreadable: "Billedet kunne ikke læses — brug JPEG, PNG, WebP eller GIF",
  imagesSaveFailed: "Billederne kunne ikke gemmes. Prøv igen om lidt.",
  missingContentLength: "Anmodningen mangler Content-Length",
  requestTooLarge: "Anmodningen er for stor",
  badStatus: "Ugyldig status",
  listingFlaggedLocked: "Lejemålet afventer kontrol og kan ikke ændres endnu",
  listingRejectedLocked: "Lejemålet er afvist efter kontrol og kan ikke genaktiveres",
  listingSameStatus: "Lejemålet har allerede den status",
  listingNotFound: "Lejemålet findes ikke",
  listingInactive: "Lejemålet er ikke længere aktivt",

  // --- grupper og rapporter ---
  notAGroupLink:
    "Det ligner ikke et link til en Facebook-gruppe. Kopiér adressen fra gruppens forside",
  tooManySuggestions: "For mange forslag lige nu. Prøv igen om en time",
  pickReportReason: "Vælg hvad der er galt med lejemålet",
  alreadyReported: "Lejemålet er lige blevet rapporteret. Tak — vi kigger på det",

  // --- mails ---
  signupMailSubject: "Bekræft din konto på boligher",
  signupMailIntro: "Der er oprettet en konto på boligher med denne mailadresse.",
  signupMailAsk: "Tryk på linket for at bekræfte adressen og tage kontoen i brug:",
  signupMailCta: "Bekræft min konto",
  signupMailFooter:
    "Linket virker i 24 timer. Har du ikke selv oprettet kontoen, skal du ikke gøre noget — den kan ikke bruges, før adressen er bekræftet.",

  resetMailSubject: "Nulstil din adgangskode på boligher",
  resetMailAsk: "Tryk på linket for at vælge en ny adgangskode til din boligher-konto:",
  resetMailCta: "Vælg ny adgangskode",
  resetMailFooter:
    "Linket virker i én time. Har du ikke bedt om at nulstille, kan du se bort fra mailen — din adgangskode er uændret.",

  verifyMailSubject: "Bekræft din mailadresse på boligher",
  verifyMailHello: "Hej{name},",
  verifyMailAsk: "Tryk på linket for at bekræfte din mailadresse på boligher:",
  verifyMailCta: "Bekræft mailadresse",
  verifyMailFooter: "Linket virker i 24 timer. Har du ikke bedt om denne mail, kan du se bort fra den.",

  digestSubjectOne: "1 nyt lejemål i din gemte søgning “{name}”",
  digestSubjectMany: "{n} nye lejemål i din gemte søgning “{name}”",
  digestHeadingOne: "1 nyt lejemål",
  digestHeadingMany: "{n} nye lejemål",
  // The name arrives already quoted and marked up, so the sentence stays one
  // string instead of three fragments the translator cannot see the order of.
  digestInSearch: "i din søgning {name}",
  digestMore: "…og {n} mere",
  digestCtaOne: "Se lejemålet på boligher",
  digestCtaMany: "Se alle {n} på boligher",
  digestCriteria: "Kriterier",
  digestWhy:
    "Du får denne mail, fordi du har gemt søgningen “{name}” med mail slået til. Højst én mail i døgnet, og kun når der er noget nyt.",
  digestAllSearches: "Alle mine søgninger",
  digestPrivacy: "Privatliv",
  digestUnsubscribe: "Slå mailen fra for denne søgning",
  digestFallbackTitle: "Lejemål",
  // Same wording as the card: what we know is that we did not find a price,
  // not that the post left it out.
  digestNoPrice: "Ingen pris fundet",
  digestAvailable: "ledig {date}",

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

  staleMailSubject: "Dit lejemål “{title}” vises ikke længere på boligher",
  staleMailTitleFallback: "dit lejemål",
  staleMailLine: "Dit lejemål “{title}” vises ikke længere på boligher.",
  staleMailFix: "Tryk Forny under {account}, så kommer det frem igen.",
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
  emailInUse: "That address is already in use on another account.",

  mailCooldown: "A mail was just sent to that address — wait ten minutes before asking for another",
  mailDailyCap: "You have reached today's mail limit",
  mailFlowCap: "Too many mails are going out right now — try again tomorrow",
  mailSendFailed: "The mail could not be sent right now. Try again later",

  unknownFilter: "Unknown filter: {key}",
  agentCap: "You can keep at most {n} saved searches — delete one before saving a new one",
  agentNeedsFilter: "Choose at least one filter before saving the search",

  unsubGoneTitle: "This link no longer works",
  unsubGone: "This link no longer works. You can manage your saved searches under {account}.",
  unsubAskTitle: "Turn off the mail?",
  unsubAsk:
    "Turn off the mail for the saved search “{name}”? The search stays on your account.",
  unsubButton: "Turn off the mail",
  unsubDoneTitle: "The mail is off",
  unsubDoneLead: "You get no more mail about “{name}”.",
  unsubKeptTitle: "The search is still there",
  unsubKeptBody:
    "We only turned off the mail. The filters are under the bookmark, and you can turn the mail back on with one tap.",
  unsubUndo: "Undo — turn the mail back on",
  unsubSeeListings: "See the listings",
  unsubManage: "Manage all my saved searches",
  unsubNoLogin:
    "The link in the mail works without a login — otherwise unsubscribing would need a password you do not have to hand. It only turns off this one search's mail, and it cannot delete anything.",
  unsubOnTitle: "The mail is back on",
  unsubOnLead: "You get mail about “{name}” again, at most once a day.",

  listingCap: "You can have at most {n} listings on boligher",
  tooManyImages: "You can upload at most {n} photos",
  imageTooBig: "Each photo may be at most 5 MB",
  imageUnreadable: "The photo could not be read — use JPEG, PNG, WebP or GIF",
  imagesSaveFailed: "The photos could not be saved. Try again shortly.",
  missingContentLength: "The request is missing Content-Length",
  requestTooLarge: "The request is too large",
  badStatus: "Invalid status",
  listingFlaggedLocked: "The listing is awaiting review and cannot be changed yet",
  listingRejectedLocked: "The listing was rejected after review and cannot be reactivated",
  listingSameStatus: "The listing already has that status",
  listingNotFound: "The listing does not exist",
  listingInactive: "The listing is no longer active",

  notAGroupLink:
    "That does not look like a link to a Facebook group. Copy the address from the group's front page",
  tooManySuggestions: "Too many suggestions right now. Try again in an hour",
  pickReportReason: "Choose what is wrong with the listing",
  alreadyReported: "The listing was just reported. Thanks — we are looking into it",

  signupMailSubject: "Confirm your boligher account",
  signupMailIntro: "An account was created on boligher with this email address.",
  signupMailAsk: "Follow the link to confirm the address and start using the account:",
  signupMailCta: "Confirm my account",
  signupMailFooter:
    "The link works for 24 hours. If you did not create the account yourself, do nothing — it cannot be used until the address is confirmed.",

  resetMailSubject: "Reset your boligher password",
  resetMailAsk: "Follow the link to choose a new password for your boligher account:",
  resetMailCta: "Choose a new password",
  resetMailFooter:
    "The link works for one hour. If you did not ask to reset it, ignore this mail — your password is unchanged.",

  verifyMailSubject: "Confirm your email address on boligher",
  verifyMailHello: "Hi{name},",
  verifyMailAsk: "Follow the link to confirm your email address on boligher:",
  verifyMailCta: "Confirm email address",
  verifyMailFooter: "The link works for 24 hours. If you did not ask for this mail, ignore it.",

  digestSubjectOne: "1 new listing in your saved search “{name}”",
  digestSubjectMany: "{n} new listings in your saved search “{name}”",
  digestHeadingOne: "1 new listing",
  digestHeadingMany: "{n} new listings",
  digestInSearch: "in your search {name}",
  digestMore: "…and {n} more",
  digestCtaOne: "See the listing on boligher",
  digestCtaMany: "See all {n} on boligher",
  digestCriteria: "Criteria",
  digestWhy:
    "You get this mail because you saved the search “{name}” with mail turned on. At most one mail a day, and only when there is something new.",
  digestAllSearches: "All my searches",
  digestPrivacy: "Privacy",
  digestUnsubscribe: "Turn off the mail for this search",
  digestFallbackTitle: "Listing",
  digestNoPrice: "No price found",
  digestAvailable: "available {date}",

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
  chipShared: "shared flat/hall of residence",
  chipWholeHome: "whole home",
  chipFurnished: "furnished",
  chipPartlyFurnished: "partly furnished",
  chipUnfurnished: "unfurnished",
  chipTenantChoice: "furnishing optional",
  chipFurnishingUnknown: "furnishing not stated",
  chipCprAllowed: "CPR registration possible",
  chipCprNot: "CPR registration not possible",
  chipCprUnknown: "CPR registration not stated",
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

  staleMailSubject: "Your listing “{title}” is no longer shown on boligher",
  staleMailTitleFallback: "your listing",
  staleMailLine: "Your listing “{title}” is no longer shown on boligher.",
  staleMailFix: "Press Renew under {account} and it comes back.",
};

const T: Record<Lang, Partial<Record<Key, string>>> = { da: DA, en: EN };

export function t(lang: Lang, key: Key, vars?: Record<string, string | number>): string {
  const template = T[lang][key] ?? DA[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole);
}
