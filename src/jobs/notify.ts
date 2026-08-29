import { migrate, sql } from "../db/pg";
import { describe } from "../runner";
import { MAIL_FONT, MAIL_HEX, PUBLIC_ORIGIN, escapeHtml, mailPage, sendMail } from "../mail";
// src/i18n.ts and not src/web/server.ts: importing the server here would start
// Bun.serve inside the cron container and the run would never exit.
import { t, type Key, type Lang } from "../i18n";
import { AREA_UNKNOWN, parseFilters, queryListings, type Filters } from "../web/query";
// Not from the server, for the reason i18n is not: this runs in the worker.
import { displayAgentName } from "../agent-name";

/**
 * The mail step: agent digests. Runs inside ingest on EVERY cycle (between
 * extraction and the usage reading, in its own try/catch — mail being down must
 * never fail a run that already stored posts) and standalone via `bun run
 * notify`. Sixteen cycles a day, so a matching opslag is mailed within the hour
 * of being scraped; agent_notified is what keeps that from repeating itself.
 */

/** How many listings a digest prints; the rest collapse to one "…og N mere" link. */
const DIGEST_ROWS = 20;

/**
 * SQL-side window per agent. Generous because the diff happens in the query —
 * agent_notified is excluded before LIMIT applies — so this is a safety lid on
 * a first run against a huge corpus, not the dedup mechanism.
 */
const DIGEST_LIMIT = 200;

// The grouping separator follows the mail's language, not the container's:
// "6.500 kr." is 6.5 kr. to an English reader. Same rule as buildFormats() in
// public/konto.html.
const NF: Record<Lang, Intl.NumberFormat> = {
  da: new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 }),
  en: new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }),
};

const DF: Record<Lang, Intl.DateTimeFormat> = {
  da: new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short" }),
  en: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }),
};

// The palette and the stack live in src/mail.ts, where the other five mails
// read them too. This file had the only copy until they were drawn; a second
// one is how the family drifts apart, since the hex is already kept in step
// with tokens.css by hand.
const HEX = MAIL_HEX;
const FONT = MAIL_FONT;

interface AgentRow {
  id: string;
  name: string;
  query: string;
  unsubscribe_token: string;
  email: string;
  /** The owner's own choice; null means the welcome step was skipped. */
  lang: Lang | null;
  /** When this account's mail runs out. null only while the paywall is off,
   *  which is the one case the digest does not ask about the date at all. */
  mail_paid_until: string | null;
  /** Whether a payment method is behind that date. It is what keeps the
   *  last-three-days footer off a subscriber, whose period end is three days
   *  away every single month. */
  paying: boolean;
}

/** The fields a digest row prints, out of the full shape() payload. */
interface DigestListing {
  id: string;
  record_type?: unknown;
  neighborhood?: unknown;
  room_sqm?: unknown;
  home_sqm?: unknown;
  title?: unknown;
  available_from?: unknown;
  images?: unknown;
  derived?: { title?: unknown; rent_all_in_dkk?: unknown; move_in_asap?: unknown };
}

const asString = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * The language a digest is written in. Unlike the signup and reset mails, this
 * one CAN read the stored choice: the agent belongs to an account that has had
 * the welcome step, and there is no request to take an Accept-Language from.
 */
const langOf = (agent: AgentRow): Lang => agent.lang ?? "da";

/** derived.title is the server-side repaired headline; raw data.title is the fallback. */
const titleOf = (l: DigestListing, lang: Lang): string =>
  asString(l.derived?.title) ?? asString(l.title) ?? t(lang, "digestFallbackTitle");

/** Same rendering as index.html's shortDate(): the year only when it is not this one. */
function shortDate(iso: string, lang: Lang): string {
  const date = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  const text = DF[lang].format(date);
  return date.getFullYear() === new Date().getFullYear() ? text : `${text} ${date.getFullYear()}`;
}

/** "6.500 kr.", or null when no price was found — the row then says so in words. */
function rentOf(l: DigestListing, lang: Lang): string | null {
  const rent = asNumber(l.derived?.rent_all_in_dkk);
  return rent === null ? null : `${NF[lang].format(rent)} ${t(lang, "unitKr")}`;
}

/** "16 kvm · Nørrebro · ledig 1. sep." — the card's own third line, spelled out. */
function metaOf(l: DigestListing, lang: Lang): string {
  const parts: string[] = [];
  // A room offer's size is its room, never the whole home — see DISPLAYED_SQM.
  const sqm =
    l.record_type === "room_offer"
      ? asNumber(l.room_sqm)
      : (asNumber(l.room_sqm) ?? asNumber(l.home_sqm));
  if (sqm !== null) parts.push(`${NF[lang].format(sqm)} ${t(lang, "unitSqm")}`);
  const hood = asString(l.neighborhood);
  if (hood) parts.push(hood);
  // An asap row prints no date, the same rule the card follows: move_in_asap
  // also covers a post that named no move-in at all, so a date here would be a
  // promise the landlord never made.
  const from = asString(l.available_from);
  if (from && l.derived?.move_in_asap !== true) {
    parts.push(t(lang, "digestAvailable", { date: shortDate(from, lang) }));
  }
  return parts.join(" · ");
}

/**
 * The line the inbox shows after the subject. A client with no preheader takes
 * the first text in the body instead — here the wordmark and then the heading,
 * which repeat the subject word for word, so on a phone the whole snippet is
 * spent before anything new is said. The top listing and its rent is what the
 * subject cannot carry.
 *
 * No new dictionary key on purpose: every piece is already composed for the
 * text part of the same mail, so there is nothing extra to translate and
 * nothing that can fall out of step with the rows below.
 */
export function preheaderText(listings: DigestListing[], lang: Lang): string {
  const [first] = listings;
  if (!first) return "";
  const head = `${titleOf(first, lang)} — ${rentOf(first, lang) ?? t(lang, "digestNoPrice")}`;
  // Every other listing, not the ones past the row cap: the snippet is about
  // the whole mail, while the "…og N mere" link over the button is about the
  // rows that were left out of it.
  const rest = listings.length - 1;
  return rest > 0 ? `${head} · ${t(lang, "digestMore", { n: rest })}` : head;
}

// The chip spellings, keyed the way public/index.html keys them. An unmapped
// value falls through to itself rather than to a blank: the wire tokens for
// dwelling are Danish words already.
const FORM_LABEL: Record<string, Key> = {
  vaerelse: "chipRoom", lejlighed: "chipFlat", hus: "chipHouse",
  anneks: "chipAnnex", kolonihave: "chipAllotment", unknown: "chipFormUnknown",
};
const TYPE_LABEL: Record<string, Key> = { room_offer: "chipRoom", home_offer: "chipWholeHome" };
const FURNISHING_LABEL: Record<string, Key> = {
  furnished: "chipFurnished", partly_furnished: "chipPartlyFurnished",
  unfurnished: "chipUnfurnished", tenant_choice: "chipTenantChoice",
  unknown: "chipFurnishingUnknown",
};
const CPR_LABEL: Record<string, Key> = {
  allowed: "chipCprAllowed", not_allowed: "chipCprNot", unknown: "chipCprUnknown",
};
const GENDER_LABEL: Record<string, Key> = {
  woman: "chipWoman", man: "chipMan", other: "chipOtherGender", unknown: "chipAnyGender",
};

const ROOMS_LABEL: Record<string, Key> = {
  "1": "chipRooms1", "2": "chipRooms2", "3": "chipRooms3", "4": "chipRooms4",
  "5plus": "chipRooms5plus", unknown: "chipRoomsUnknown",
};
const PERIOD_LABEL: Record<string, Key> = {
  lt3: "chipPeriodLt3", "3to6": "chipPeriod3to6", "6to12": "chipPeriod6to12",
  "12plus": "chipPeriod12plus", open: "chipPeriodOpen", unknown: "chipPeriodUnknown",
};

const label = (lang: Lang, map: Record<string, Key>, value: string): string => {
  const key = map[value];
  return key ? t(lang, key) : value;
};

/** One phrase for a range whose ends are both optional, spelled as the chip is. */
function rangeLabel(min: number | null, max: number | null, unit: string, lang: Lang): string | null {
  const from = min === null ? "" : NF[lang].format(min);
  const to = max === null ? "" : NF[lang].format(max);
  // Both thumbs on one stop is reachable by pushing, and "40-40 kvm" names it twice.
  if (min !== null && min === max) return t(lang, "rangeExact", { from, unit });
  if (min !== null && max !== null) return t(lang, "rangeBetween", { from, to, unit });
  if (min !== null) return t(lang, "rangeAtLeast", { from, unit });
  if (max !== null) return t(lang, "rangeAtMost", { to, unit });
  return null;
}

/**
 * What the search actually filters on, in the chips' order — the line under the
 * heading. Three weeks after saving it nobody remembers what "Værelse på
 * Nørrebro" covers, and without this a mail carrying an expensive lejemål reads
 * as a fault rather than as the filter the reader set.
 *
 * ponytail: composed here rather than shared with defaultAgentName() in
 * server.ts, which builds the same sentence from the same Filters. The worker
 * container cannot import that file — Bun.serve would start inside the cron job
 * — so the two live apart until the composer earns its own module.
 */
function criteriaOf(f: Filters, lang: Lang): string {
  const parts: string[] = [];
  if (f.search) parts.push(`“${f.search}”`);
  for (const value of f.forms) parts.push(label(lang, FORM_LABEL, value));
  const dwellings = [...new Set(f.dwellings)];
  if (dwellings.length === 2 && dwellings.includes("kollektiv") && dwellings.includes("kollegium")) {
    parts.push(t(lang, "chipShared"));
  } else {
    parts.push(...dwellings);
  }
  // One area named and the rest counted: the line has to survive an inbox
  // preview, and the button below it opens the search with all of them. Every
  // område is its own name in both languages except the one tick that is not a
  // place, which needs the dictionary like any other label.
  const [head, ...rest] = f.neighborhoods.map((value) =>
    value === AREA_UNKNOWN ? t(lang, "chipAreaUnknown") : value,
  );
  if (head) parts.push(rest.length ? `${head} ${t(lang, "chipMore", { n: rest.length })}` : head);
  for (const value of f.furnishing) parts.push(label(lang, FURNISHING_LABEL, value));
  for (const value of f.cpr) parts.push(label(lang, CPR_LABEL, value));
  for (const value of f.types) parts.push(label(lang, TYPE_LABEL, value));
  for (const value of f.gender) parts.push(label(lang, GENDER_LABEL, value));
  for (const value of f.rooms) parts.push(label(lang, ROOMS_LABEL, value));
  for (const value of f.periods) parts.push(label(lang, PERIOD_LABEL, value));
  const rent = rangeLabel(f.rentMin, f.rentMax, t(lang, "unitKr"), lang);
  if (rent) parts.push(rent);
  const sqm = rangeLabel(f.roomSqmMin, f.roomSqmMax, t(lang, "unitSqm"), lang);
  if (sqm) parts.push(sqm);
  if (f.availableFrom) parts.push(t(lang, "chipMoveIn", { date: shortDate(f.availableFrom, lang) }));
  if (f.qualityOnly) parts.push(t(lang, "chipQuality"));
  return parts.join(", ");
}

/**
 * The photo, at the card rendition the site already serves. Absolute URL and
 * both dimensions on the tag, so a client with images off leaves the row the
 * height it has with them on. 16% of listings have no photo, and they get the
 * same tinted block rather than a broken glyph.
 */
function thumbHtml(l: DigestListing): string {
  const box = "width: 108px; height: 80px; border-radius: 8px;";
  const images = Array.isArray(l.images) ? (l.images as Array<Record<string, unknown>>) : [];
  const first = images.find((i) => i && typeof i === "object");
  const hash = asString(first?.thumb) ?? asString(first?.hash);
  if (!hash) return `<div style="${box} line-height: 80px; background: ${HEX.accentSoft};">&nbsp;</div>`;
  const src = escapeHtml(`${PUBLIC_ORIGIN}/img/${encodeURIComponent(hash)}`);
  // Decorative: everything the row is decided on stands in the text beside it.
  return `<img src="${src}" width="108" height="80" alt="" style="display: block; ${box} border: 0; object-fit: cover;">`;
}

/**
 * One listing: the title as the link, then the price as the largest figure in
 * the row — it is what the eye looks for and what settles whether the link is
 * worth a click — then the same third line the card carries.
 */
function rowHtml(l: DigestListing, lang: Lang, last: boolean): string {
  const edge = last ? "" : ` border-bottom: 1px solid ${HEX.line};`;
  const href = escapeHtml(`${PUBLIC_ORIGIN}/opslag/${encodeURIComponent(l.id)}`);
  const rent = rentOf(l, lang);
  const meta = metaOf(l, lang);
  const price = rent
    ? `<div style="padding-top: 4px; font-size: 17px; font-weight: 600; color: ${HEX.ink}; font-variant-numeric: tabular-nums;">${escapeHtml(rent)}</div>`
    : `<div style="padding-top: 4px; font-size: 15px; color: ${HEX.muted};">${escapeHtml(t(lang, "digestNoPrice"))}</div>`;
  return (
    `<tr>` +
    `<td valign="top" width="108" style="width: 108px; padding: 16px 14px 16px 0;${edge}">${thumbHtml(l)}</td>` +
    `<td valign="top" style="padding: 16px 0;${edge}">` +
    `<a href="${href}" style="font-size: 15px; font-weight: 600; line-height: 1.35; color: ${HEX.accent}; text-decoration: none;">${escapeHtml(titleOf(l, lang))}</a>` +
    price +
    (meta ? `<div style="padding-top: 4px; font-size: 13px; line-height: 1.5; color: ${HEX.faint};">${escapeHtml(meta)}</div>` : "") +
    `</td></tr>`
  );
}

/** One band of the mail's single 600px column. */
const section = (padding: string, inner: string, extra = ""): string =>
  `<tr><td style="padding: ${padding};${extra}">${inner}</td></tr>`;

async function sendDigest(agent: AgentRow, filters: Filters, listings: DigestListing[]): Promise<void> {
  const lang = langOf(agent);
  const n = listings.length;
  const subject =
    n === 1
      ? t(lang, "digestSubjectOne", { name: agent.name })
      : t(lang, "digestSubjectMany", { n, name: agent.name });

  const shown = listings.slice(0, DIGEST_ROWS);
  const unsubscribeUrl = `${PUBLIC_ORIGIN}/agent/afmeld?token=${encodeURIComponent(agent.unsubscribe_token)}`;
  // The stored query is already URLSearchParams-serialized, so it embeds as-is;
  // only the HTML attribute context needs escaping.
  const matchUrl = `${PUBLIC_ORIGIN}/?${agent.query}`;
  const criteria = criteriaOf(filters, lang);
  const heading = n === 1 ? t(lang, "digestHeadingOne") : t(lang, "digestHeadingMany", { n });
  const cta = n === 1 ? t(lang, "digestCtaOne") : t(lang, "digestCtaMany", { n });
  // A paying account is never told its mail is ending: its period end is three
  // days away every month, and the line would arrive twelve times a year.
  // A missing date is not "ending now": with the paywall off there is nothing
  // to warn about, and new Date(null) is 1970, which would put the line on
  // every mail with a date nobody recognises.
  const endsOn =
    PAYWALL && !agent.paying && agent.mail_paid_until !== null ? agent.mail_paid_until : null;
  const endingSoon =
    endsOn !== null &&
    new Date(endsOn).getTime() - Date.now() <= ENDING_SOON_DAYS * 86_400_000;
  const endsOnText = endsOn === null ? "" : shortDate(endsOn.slice(0, 10), lang);

  // The mark is the wordmark alone: an inline SVG does not render in Gmail, and
  // a bitmap would be one more absolute asset to keep alive for years of
  // archived mail. The two green syllables carry the same idea in text.
  const wordmark =
    `<span style="font-size: 19px; font-weight: 600; letter-spacing: -0.025em; color: ${HEX.ink};">` +
    `<span style="color: ${HEX.accent};">bo</span>lig<span style="color: ${HEX.accent};">her</span></span>`;

  const searchLine = t(lang, "digestInSearch", {
    name: `<strong style="color: ${HEX.ink};">“${escapeHtml(agent.name)}”</strong>`,
  });

  const rows = shown.map((l, i) => rowHtml(l, lang, i === shown.length - 1)).join("");
  const more =
    n > DIGEST_ROWS
      ? section(
          "0 28px 4px",
          `<a href="${escapeHtml(matchUrl)}" style="font-size: 13px; color: ${HEX.accent};">` +
            `${escapeHtml(t(lang, "digestMore", { n: n - DIGEST_ROWS }))}</a>`,
        )
      : "";

  const link = (href: string, text: string) =>
    `<a href="${escapeHtml(href)}" style="color: ${HEX.accent};">${escapeHtml(text)}</a>`;

  // Hidden ahead of everything else, then padded with invisible characters:
  // without the padding the client keeps reading and pulls the wordmark and
  // the heading in behind this line, which is the repetition it exists to
  // replace. mso-hide is the half Outlook's Word engine obeys. The text part
  // deliberately does NOT carry this — there it would be a duplicated first
  // line with no snippet to fill.
  const preheader =
    `<div style="display: none; max-height: 0; overflow: hidden; mso-hide: all;">` +
    `${escapeHtml(preheaderText(listings, lang))}${"&#8199;&#65279;".repeat(40)}</div>`;

  const html =
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    // Light only: dark-mode rewriting cannot be steered across clients, so the
    // mail states its ground and keeps real text colours on light surfaces —
    // an inverter then has nothing to make unreadable.
    `<meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin: 0; padding: 0; background: ${HEX.bg}; color: ${HEX.ink}; ${FONT}">` +
    preheader +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background: ${HEX.bg};">` +
    `<tr><td align="center" style="padding: 24px 12px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" ` +
    `style="width: 600px; max-width: 100%; background: ${HEX.panel}; border: 1px solid ${HEX.line}; ${FONT}">` +
    section("22px 28px 18px", wordmark, ` border-bottom: 1px solid ${HEX.line};`) +
    section(
      "26px 28px 8px",
      `<div style="font-size: 22px; font-weight: 600; letter-spacing: -0.015em; line-height: 1.3; font-variant-numeric: tabular-nums;">${escapeHtml(heading)}</div>` +
        // The criteria go under the heading, not into a footnote: they are what
        // makes an expensive lejemål read as the filter rather than as a fault.
        `<div style="padding-top: 4px; font-size: 14px; line-height: 1.55; color: ${HEX.muted};">` +
        `${searchLine}${criteria ? ` — ${escapeHtml(criteria)}` : ""}</div>`,
    ) +
    `<tr><td style="padding: 6px 28px 0;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table></td></tr>` +
    more +
    section(
      "22px 28px 26px",
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
        `<td align="center" bgcolor="${HEX.accent}" style="border-radius: 999px;">` +
        `<a href="${escapeHtml(matchUrl)}" style="display: block; padding: 15px 22px; font-size: 15px; font-weight: 600; color: ${HEX.panel}; text-decoration: none;">${escapeHtml(cta)}</a>` +
        `</td></tr></table>`,
    ) +
    // The warning before the mail stops rides the mail that is already going
    // out, rather than being a second mail about price to someone who did not
    // ask for one. It names a date and a way to keep it, never a price.
    (endingSoon
      ? section(
          "16px 28px 16px",
          `<div style="font-size: 12px; line-height: 1.55; color: ${HEX.warn};">` +
            `<strong>${escapeHtml(t(lang, "digestEndsOn", { date: endsOnText }))}</strong> ` +
            `<a href="${escapeHtml(`${PUBLIC_ORIGIN}/konto?opgrader=1`)}" style="color: ${HEX.warn}; font-weight: 600;">${escapeHtml(t(lang, "digestKeep"))}</a></div>`,
          ` border-top: 1px solid ${HEX.warnLine}; background: ${HEX.warnBg};`,
        )
      : "") +
    section(
      "20px 28px 24px",
      `<div style="font-size: 12px; line-height: 1.55; color: ${HEX.faint};">${escapeHtml(t(lang, "digestWhy", { name: agent.name }))}</div>` +
        // Unsubscribe in plain words and first of the three: an easy opt-out is
        // cheaper than a spam report, which hits every mail from the domain.
        `<div style="padding-top: 8px; font-size: 12px; line-height: 1.55; color: ${HEX.faint};">` +
        `${link(unsubscribeUrl, t(lang, "digestUnsubscribe"))} &nbsp;·&nbsp; ` +
        `${link(`${PUBLIC_ORIGIN}/konto`, t(lang, "digestAllSearches"))} &nbsp;·&nbsp; ` +
        `${link(`${PUBLIC_ORIGIN}/privatliv`, t(lang, "digestPrivacy"))}</div>`,
      ` border-top: 1px solid ${HEX.line}; background: ${HEX.bg};`,
    ) +
    `</table></td></tr></table></body></html>`;

  // The text part carries the same four things in the same order: count, name,
  // criteria, then price under every title.
  const textRows = shown
    .map((l) => {
      const rent = rentOf(l, lang) ?? t(lang, "digestNoPrice");
      const meta = metaOf(l, lang);
      return `${titleOf(l, lang)}\n${rent}${meta ? `\n${meta}` : ""}\n${PUBLIC_ORIGIN}/opslag/${encodeURIComponent(l.id)}`;
    })
    .join("\n\n");
  const textMore = n > DIGEST_ROWS ? `\n\n${t(lang, "digestMore", { n: n - DIGEST_ROWS })}` : "";
  const text =
    `${heading} ${t(lang, "digestInSearch", { name: `“${agent.name}”` })}\n` +
    (criteria ? `${t(lang, "digestCriteria")}: ${criteria}\n` : "") +
    `\n${textRows}${textMore}\n\n` +
    `${cta}: ${matchUrl}\n\n` +
    (endingSoon
      ? `${t(lang, "digestEndsOn", { date: endsOnText })} ` +
        `${t(lang, "digestKeep")}: ${PUBLIC_ORIGIN}/konto?opgrader=1\n\n`
      : "") +
    `${t(lang, "digestWhy", { name: agent.name })}\n` +
    `${t(lang, "digestUnsubscribe")}: ${unsubscribeUrl}\n` +
    `${t(lang, "digestAllSearches")}: ${PUBLIC_ORIGIN}/konto\n`;

  await sendMail({
    to: agent.email,
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  });
}

/** How long the mail runs before it has to be paid for. */
const TRIAL_DAYS = 14;

/**
 * The switch that turns the paywall on, and the reason it exists.
 *
 * Without it, deploying this code before the payment routes have their keys
 * would start every account's fourteen days and then, a fortnight later, take
 * the mail away from everyone with nothing to buy it back with. The worst
 * outcome this feature has, caused by a deploy order rather than by a bug.
 *
 * So the clock does not start, the digest does not gate, and the lapse mail
 * does not send until MAIL_PAYWALL is set on the worker. Flip it the day
 * /konto?opgrader=1 can actually take money. It is deliberately its own flag
 * and not a Stripe key: the worker never calls Stripe, and a container that
 * happens to carry a key is not the same statement as "we are charging now".
 */
const PAYWALL = process.env.MAIL_PAYWALL === "1";

/** The digest's footer says the date in its last three days, once the mail is
 *  close enough that stopping would otherwise look like a broken site. */
const ENDING_SOON_DAYS = 3;

/**
 * The trial starts at the FIRST saved search with mail on, not at signup —
 * otherwise someone who made an account to write to a landlord spends the
 * fourteen days without ever knowing they had them.
 *
 * It lives here rather than in the three API routes that can turn a bell on,
 * because one idempotent statement on the cron cannot be forgotten at a fourth
 * call site later. The cost is that the clock starts at the next cycle rather
 * than at the press, which is also the first moment mail could have been sent.
 *
 * `email_verified` is part of it: an unconfirmed address receives nothing, and
 * a trial that runs while nothing can arrive is a trial spent on our mistake.
 */
async function startTrials(): Promise<number> {
  if (!PAYWALL) return 0;
  const rows = await sql<Array<{ id: string }>>`
    UPDATE users u
    SET mail_paid_until = now() + ${`${TRIAL_DAYS} days`}::interval
    WHERE u.mail_paid_until IS NULL
      AND u.email_verified AND u.email IS NOT NULL
      AND EXISTS (SELECT 1 FROM agents a WHERE a.user_id = u.id AND a.active)
    RETURNING u.id`;
  return rows.length;
}

async function runDigests(): Promise<{ sent: number; failed: number }> {
  // Unverified users are simply skipped, not errors: an agent created before
  // the mail was confirmed starts sending the cycle after the confirmation lands.
  //
  // mail_paid_until is the whole paywall. One condition, and it answers for a
  // trial and for a paid month alike — see the column's comment in db/pg.ts.
  const agents = await sql<AgentRow[]>`
    SELECT a.id, a.name, a.query, a.unsubscribe_token, u.email, u.lang,
           u.mail_paid_until,
           u.stripe_customer_id IS NOT NULL AS paying
    FROM agents a
    JOIN users u ON u.id = a.user_id
    WHERE a.active AND u.email_verified AND u.email IS NOT NULL
      AND (${!PAYWALL} OR u.mail_paid_until > now())
    ORDER BY a.created_at`;

  let sent = 0;
  let failed = 0;
  for (const row of agents) {
    const agent = { ...row, name: displayAgentName(row.name, row.query) };
    try {
      // The stored query was canonicalised at creation, but is parsed with the
      // exact rules the site uses. The view toggles are forced: an agent's
      // criteria are about listings, not about how someone once browsed.
      const filters: Filters = {
        ...parseFilters(new URL(`http://x/?${agent.query}`)),
        includeExpired: false,
        sort: "newest",
        offset: 0,
        limit: DIGEST_LIMIT,
      };
      const { listings } = await queryListings(filters, { excludeNotifiedFor: agent.id });
      if (listings.length === 0) {
        await sql`UPDATE agents SET last_run_at = now() WHERE id = ${agent.id}`;
        continue;
      }

      await sendDigest(agent, filters, listings as DigestListing[]);

      // Only after a successful send, and every returned id — the mail's row
      // cap is presentation only. A send failure now means a retry on the next
      // cycle, never a listing silently marked as seen.
      const groups = (listings as DigestListing[]).map((l) => ({ grp: l.id }));
      // The array goes to ::jsonb RAW — Bun encodes it, and JSON.stringify
      // would double-encode it into a jsonb string. See src/store.ts.
      await sql`
        INSERT INTO agent_notified (agent_id, listing_group)
        SELECT ${agent.id}, v.grp
        FROM jsonb_to_recordset(${groups}::jsonb) AS v(grp text)
        ON CONFLICT DO NOTHING`;
      await sql`UPDATE agents SET last_run_at = now() WHERE id = ${agent.id}`;
      sent += 1;
    } catch (error) {
      // One broken agent (or one bouncing address) must not cost the rest
      // their mail.
      failed += 1;
      console.error(`[notify] agent ${agent.id}: ${describe(error)}`);
    }
  }
  return { sent, failed };
}

/**
 * The stale-listing warning used to live here: a live manual listing older than
 * FRESH_DAYS had silently dropped off the site, and its owner got one mail
 * telling them to press Forny. Removed 2026-08-26 with the expiry it warned
 * about — a landlord's listing now runs until they deactivate it, so the mail
 * had no subject left and would have told every landlord weekly that a listing
 * on the front page was not on the front page. `user_listings.stale_warned_at`
 * is left in place: dropping a column is not worth a migration, and nothing
 * reads it.
 */
/**
 * The one mail that names a price, and the only one this feature adds.
 *
 * It goes out once in an account's lifetime — `mail_lapse_mailed_at` is the
 * whole protection, because the cron runs sixteen times a day — and only to an
 * account the mail actually served: a trial that delivered nothing has nothing
 * to sell, so it sends nothing rather than asking for money on the strength of
 * a promise it did not keep.
 *
 * `stripe_customer_id IS NULL` narrows it to "the trial ran out". Someone whose
 * subscription lapsed knows the price already; a sales pitch would be the wrong
 * mail, and Stripe has been writing to them about the card for two weeks.
 *
 * The count is what we DID send (`agent_notified`), not what a search matches
 * today: the second number would need a listings scan per search, which is the
 * scan #214 deleted.
 */
async function runLapseMails(): Promise<{ sent: number; failed: number }> {
  if (!PAYWALL) return { sent: 0, failed: 0 };
  const rows = await sql<Array<{ id: string; email: string; lang: Lang | null; n: number }>>`
    SELECT u.id, u.email, u.lang,
           (SELECT count(*)::int
              FROM agent_notified an
              JOIN agents a2 ON a2.id = an.agent_id
             WHERE a2.user_id = u.id) AS n
    FROM users u
    WHERE u.mail_paid_until IS NOT NULL
      AND u.mail_paid_until <= now()
      AND u.mail_lapse_mailed_at IS NULL
      AND u.stripe_customer_id IS NULL
      AND u.email_verified AND u.email IS NOT NULL
      AND EXISTS (SELECT 1 FROM agents a WHERE a.user_id = u.id AND a.active)`;

  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    // Nothing delivered, nothing to say. The row is stamped anyway, so the
    // question is not re-asked sixteen times a day for the rest of its life.
    if (row.n === 0) {
      await sql`UPDATE users SET mail_lapse_mailed_at = now() WHERE id = ${row.id}`;
      continue;
    }
    const lang = row.lang ?? "da";
    try {
      const cta = `${PUBLIC_ORIGIN}/konto?opgrader=1`;
      const subject = t(lang, "lapseSubject");
      const lede = t(lang, "lapseLede", { n: row.n, days: TRIAL_DAYS });
      const note = t(lang, "lapseNote");
      const footer = t(lang, "lapseFoot");
      await sendMail({
        to: row.email,
        subject,
        html: mailPage({
          lang,
          subject,
          lede,
          note,
          cta: { href: cta, label: t(lang, "lapseCta") },
          footer,
        }),
        text: `${lede}\n\n${note}\n\n${t(lang, "lapseCta")}: ${cta}\n\n${footer}\n`,
      });
      // Only after the send: a dead provider must leave the row eligible for
      // the next cycle rather than swallow the one mail this account ever gets.
      await sql`UPDATE users SET mail_lapse_mailed_at = now() WHERE id = ${row.id}`;
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error(`[notify] lapse ${row.id}: ${describe(error)}`);
    }
  }
  return { sent, failed };
}

export async function runNotify(): Promise<{
  digests: number;
  failed: number;
  trials: number;
  lapsed: number;
}> {
  // Before the digests: a search saved this cycle should get the mail this
  // cycle, not the next one.
  const trials = await startTrials();
  const digests = await runDigests();
  const lapse = await runLapseMails();
  return {
    digests: digests.sent,
    failed: digests.failed + lapse.failed,
    trials,
    lapsed: lapse.sent,
  };
}

// Standalone entry — the ingest imports runNotify() and must not re-run it here.
if (import.meta.main) {
  await migrate();
  const { digests, failed, trials, lapsed } = await runNotify();
  console.log(`\n${digests} digests, ${trials} prøveperioder, ${lapsed} udløbsmails, ${failed} failed`);
  process.exit(failed > 0 && digests === 0 ? 1 : 0);
}
