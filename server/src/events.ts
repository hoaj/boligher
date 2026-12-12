/**
 * The behaviour log behind /admin/adfaerd. Designed on the canvas pages
 * "Adfærd" and "Samtykke" (design/Adfaerd-*, design/Samtykke-*). A row knows
 * WHAT happened and on which page, never WHO: no IP, no user id, no search
 * text, no full referrer.
 *
 * Every row carries `view_id`, a random id the page holds in memory for one
 * page load: it ties a search to the card tapped after it on the same page.
 * Since 2026-10-14 (option B, replacing option A of the day before) a visitor
 * who says yes to the question in public/cookies.js also sends two random
 * numbers kept in their browser — `visit_id` (30 minutes idle) and
 * `visitor_id` (12 months) — which is what lets the admin page draw a true
 * funnel per visit and count unique visitors. For everyone who said no or
 * never answered both stay null, and their steps on different pages can only
 * be counted beside each other, as under option A.
 *
 * A name that is not in EVENTS is refused, and every prop goes through its
 * event's sanitizer, so the table can only ever hold what the board lists.
 *
 * This module is the rules and nothing else, so it can be tested without a
 * database; the insert, the prune and the admin read live in events-db.ts.
 */

/** The public pages a `view` may name. Anything else is not logged. */
export const PAGES = new Set([
  "forside", "opslag", "opret", "konto", "beskeder", "privatliv", "grupper", "handelsbetingelser", "lejemaal",
]);

type Props = Record<string, string | number | boolean | string[]>;
type Raw = Record<string, unknown>;

const KEY = /^[a-z][a-zA-Z0-9_]{0,23}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const word = (v: unknown): string | undefined => (typeof v === "string" && KEY.test(v) ? v : undefined);
const id = (v: unknown): string | undefined => (typeof v === "string" && ID.test(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const int = (v: unknown, max: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;
const words = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && KEY.test(x)))].slice(0, 16).sort() : undefined;
const oneOf = <T extends string>(...allowed: T[]) => (v: unknown): T | undefined =>
  (allowed as unknown[]).includes(v) ? (v as T) : undefined;

/** A list size as a bucket, never the exact count: the bucket is what is read. */
const results = oneOf("0", "1-9", "10+");

function pick(raw: Raw, spec: Record<string, (v: unknown) => unknown>): Props {
  const out: Props = {};
  for (const [k, read] of Object.entries(spec)) {
    const value = read(raw[k]);
    if (value !== undefined) out[k] = value as Props[string];
  }
  return out;
}

/**
 * Every event the site may log, with what it may carry. The table on the
 * board "Adfærd · Hændelserne" is this object; a new event is one entry here
 * and one call on the page.
 */
export const EVENTS: Record<string, (raw: Raw) => Props> = {
  view: () => ({}),
  search: (r) => pick(r, { groups: words, q: bool, n: results, sort: word }),
  empty: (r) => pick(r, { groups: words }),
  relax: (r) => pick(r, { group: word }),
  open: (r) => pick(r, { id, pos: (v) => int(v, 5000), sort: word }),
  more: (r) => pick(r, { page: (v) => int(v, 500) }),
  prices: (r) => pick(r, { tab: word }),
  bell: () => ({}),
  save: (r) => pick(r, { mail: bool }),
  bell_locked: () => ({}),
  share: (r) => pick(r, { id }),
  message: (r) => pick(r, { id }),
  read: (r) => pick(r, { ok: bool, s: (v) => int(v, 600) }),
  publish: (r) => pick(r, { photos: bool }),
  upgrade: (r) => pick(r, { step: oneOf("view", "checkout") }),
  // The answer to the question in cookies.js. A yes also gives this page's
  // earlier rows their visit number — see linkConsentedView in events-db.ts.
  consent: (r) => pick(r, { ans: oneOf("yes", "no") }),
  // The bar was put on screen — sent with no numbers, since nobody has said
  // yes yet. Counted against the answers, it shows how many let it stand.
  consent_shown: () => ({}),
  // Server-side only: logged by the /opslag/:id/facebook redirect itself.
  facebook: (r) => pick(r, { id }),
};

/** Logged by the server; a page may not send these. */
const SERVER_ONLY = new Set(["facebook"]);

/**
 * Agents that load pages without being a person. A search engine runs no
 * script, so most never reach /api/e at all; this catches the ones that do,
 * and is the whole filter for the server-side facebook event. An empty agent
 * is a script, not a browser.
 */
const BOT_UA =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|meta-external|headless|curl|wget|python|go-http|httpclient|scan|monitor|lighthouse|fetch|java\/|okhttp|axios|node/i;
export const isBot = (ua: string | null): boolean => !ua || BOT_UA.test(ua);

export function deviceOf(ua: string | null): "mobile" | "tablet" | "desktop" {
  if (!ua) return "desktop";
  if (/iPad|Tablet/i.test(ua)) return "tablet";
  if (/Mobi|Android|iPhone/i.test(ua)) return "mobile";
  return "desktop";
}

/** Our own hosts: a referrer from one of these is a step inside the site. */
const OWN_HOST = /(^|\.)boligher\.dk$|\.up\.railway\.app$|^localhost$/;

/** A same-site path as the page key `view` uses, or "" for anything else. */
export function pageOf(path: string): string {
  if (path === "/" || path === "") return "forside";
  const head = path.split("/")[1] ?? "";
  if (head === "opslag") return "opslag";
  if (head === "lejemaal" || head === "vaerelser" || head === "lejligheder") return "lejemaal";
  return PAGES.has(head) ? head : "";
}

/**
 * A tag we put on our own links: ?fra=mail on the digest, ?fra=fb on a link
 * posted in a Facebook group, anything short. Lower-case letters, digits and
 * dashes only, so a tag can never smuggle an identifier longer than a word.
 */
const FRA = /^[a-z0-9-]{1,20}$/;

/**
 * Hosts that send a visitor BACK rather than to us for the first time: a
 * login round trip. Counting accounts.google.com as a search engine said two
 * people had googled their way to /konto (found 2026-10-16).
 */
const AUTH_HOST = /(^|\.)(accounts\.google\.com|appleid\.apple\.com)$/;

/**
 * Android apps send their package name as the referrer
 * (android-app://org.telegram.messenger/), which reads as an unknown host.
 */
const APP_SOURCE: Array<[RegExp, string]> = [
  [/^(org\.telegram\.|com\.whatsapp|com\.facebook\.orca|com\.discord|com\.slack|org\.thoughtcrime\.securesms|com\.snapchat)/, "chat"],
  [/^(com\.facebook\.(katana|lite)|com\.instagram\.)/, "facebook"],
  [/^com\.google\.android\.(googlequicksearchbox|gm)$/, "search"],
];

/**
 * Where a page view came from, as a class the admin page groups by, plus the
 * one fact kept from the referrer: its host, or for a step inside the site the
 * page it came from. The full address never reaches the table. A ?fra= tag
 * wins over the referrer — it is the only source we can be sure of — and is
 * stored as `fra:<tag>` so it can never pass for one of the classes; the
 * digest's `mail` keeps its old name.
 */
export function sourceOf(referrer: unknown, fra: unknown): { source: string; host: string | null; from: string | null } {
  if (typeof fra === "string" && FRA.test(fra)) {
    return { source: fra === "mail" ? "mail" : `fra:${fra}`, host: null, from: null };
  }
  let ref: URL | null = null;
  try {
    ref = typeof referrer === "string" && referrer ? new URL(referrer) : null;
  } catch {
    ref = null;
  }
  if (!ref) return { source: "direct", host: null, from: null };
  const host = ref.hostname.toLowerCase().slice(0, 100);
  if (ref.protocol === "android-app:") {
    const hit = APP_SOURCE.find(([pattern]) => pattern.test(host));
    return { source: hit?.[1] ?? "other", host, from: null };
  }
  if (OWN_HOST.test(host) || AUTH_HOST.test(host)) {
    return { source: "internal", host: null, from: OWN_HOST.test(host) ? pageOf(ref.pathname) || null : null };
  }
  if (/(^|\.)(messenger\.com|whatsapp\.com|t\.me|telegram\.org|slack\.com|discord\.com|snapchat\.com)$/.test(host)) {
    return { source: "chat", host, from: null };
  }
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me|instagram\.com)$/.test(host)) return { source: "facebook", host, from: null };
  if (/(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|ecosia\.org|yahoo\.com|startpage\.com|qwant\.com)$/.test(host)) {
    return { source: "search", host, from: null };
  }
  return { source: "other", host, from: null };
}

export type EventRow = {
  name: string;
  page: string;
  viewId: string | null;
  /** Only under a yes to the consent question; see public/track.js. */
  visitId: string | null;
  visitorId: string | null;
  /** Cloudflare's two-letter guess from the IP, on page views only. The IP
      itself never reaches the server's code, let alone the table. */
  country: string | null;
  device: string;
  source: string | null;
  host: string | null;
  props: Props;
};

/** CF-IPCountry as stored: two capital letters, or null. "XX" (unknown) and
    "T1" (Tor) are Cloudflare's own codes and are kept as they come. */
export const countryOf = (header: string | null): string | null =>
  header && /^[A-Z][A-Z0-9]$/.test(header) ? header : null;

/** A visit or visitor number in the shape track.js mints, or null. */
export const consentedId = (v: unknown): string | null =>
  typeof v === "string" && /^[a-z0-9]{16,32}$/.test(v) ? v : null;

/**
 * The body a page sends, checked and reduced to a row — or null, and the
 * request is answered 204 all the same: a page has nothing useful to do with
 * a refusal, and a visible error would only teach a scraper the allowlist.
 */
export function parseEvent(body: Raw, ua: string | null, cfCountry: string | null = null): EventRow | null {
  if (isBot(ua)) return null;
  const name = typeof body.n === "string" ? body.n : "";
  const sanitize = EVENTS[name];
  if (!sanitize || SERVER_ONLY.has(name)) return null;
  const page = typeof body.p === "string" && PAGES.has(body.p) ? body.p : null;
  if (!page) return null;
  const viewId = typeof body.v === "string" && /^[a-z0-9]{8,24}$/.test(body.v) ? body.v : null;
  const visitId = consentedId(body.s);
  const visitorId = consentedId(body.u);
  const props = sanitize(body.d && typeof body.d === "object" && !Array.isArray(body.d) ? (body.d as Raw) : {});
  // Only a page view carries where it came from; for every other event the
  // answer is "this page", which the row already says.
  let source: string | null = null;
  let host: string | null = null;
  if (name === "view") {
    const s = sourceOf(body.r, body.f);
    source = s.source;
    host = s.host;
    if (s.from) props.from = s.from;
  }
  return { name, page, viewId, visitId, visitorId, country: name === "view" ? countryOf(cfCountry) : null, device: deviceOf(ua), source, host, props };
}
