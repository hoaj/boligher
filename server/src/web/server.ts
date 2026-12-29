import { describe, sha256Hex, tooManyAttempts } from "../runner";
import { consentedId, deviceOf, isBot, parseEvent } from "../events";
import { behaviourOverview, linkConsentedView, recordEvent } from "../events-db";
import { feedbackText, listFeedback, saveFeedback } from "../feedback";
import { migrate, sql } from "../db/pg";
import { MAX_IMAGES_PER_POST, MAX_IMAGE_BYTES, detectFormat, getImage, putImage, type DownloadedImage } from "../images";
import { collectUsage, usagePayload } from "../usage";
import { health, type Health } from "../pipeline-health";
import { deployEvent, deployHealth } from "../deploy-health";
import { extractions, groupDaily, groupPeriod, groupStatuses, ingestRuns, latestFxRate, nameFor, userOverview } from "../admin";
import { ACTOR_USD_PER_POST, ACTOR_USD_PER_RUN, GROUP_URLS, MAIL_PAYWALL, MAIL_PRICE_DKK } from "../config";
import {
  PASSWORD_BUSY,
  authCallback,
  authStart,
  currentUser,
  endAllSessions,
  hashPassword,
  logout,
  newId,
  randomToken,
  startSession,
  verifyPassword,
  type AuthUser,
} from "../auth";
import { displayAgentName, uniqueAgentName } from "../agent-name";
import { escapeHtml, mailPage, PUBLIC_ORIGIN, sendMail } from "../mail";
import {
  createCheckoutSession,
  createPortalSession,
  latestSubscription,
  monthlyPrice,
  paidUntil,
  setCancelAtPeriodEnd,
  stripeConfigured,
  verifySignature,
} from "../stripe";
import { listingOg, ogListing, OG_BLOCK } from "./og";
import {
  belongs,
  type FrontList,
  frontPage,
  landingCounts,
  landingHtml,
  llmsTxt,
  parseLanding,
  type PriceSeries,
  pricesPage,
  PRICES_PATH,
  type RentHistory,
  robotsTxt,
  sitemapXml,
  withLang,
} from "./seo";
import { acceptLang, t, type Lang } from "../i18n";
import {
  DESCRIPTION_MAX,
  EMAIL_MAX,
  MANUAL_CAP,
  adminSetStatus,
  createManualListing,
  draftFromText,
  deleteOwnListing,
  listOwnListings,
  looksLikeEmail,
  moderationQueue,
  ownListing,
  renewListing,
  setOwnStatus,
  updateManualListing,
} from "../manual-listings";
import {
  BODY_MAX,
  listConversations,
  listingThreadCounts,
  readThread,
  sendMessage,
  startConversation,
  unreadCount,
} from "../messages";
import { moderateCreated, moderateEdited } from "../moderate";
import { rentMap, type Geo, type RentMap } from "../lejekort";
import {
  AREA_UNKNOWN,
  DEFAULT_FILTERS,
  dataVersion,
  facets,
  groupListingCounts,
  iso,
  listingById,
  listingLink,
  matchingIds,
  ownerListingById,
  parseFilters,
  priceSeries,
  queryListings,
  relaxCounts,
  geocodedPoints,
  rentMapRows,
  rentMedians,
  serializeFilters,
  type Filters,
} from "./query";

const PORT = Number(process.env.PORT ?? 4173);

/**
 * Resolved against this module rather than the working directory: Railway starts
 * the service from the image root, but `bun run src/web/server.ts` from anywhere
 * else would otherwise 404 the whole site.
 */
const PUBLIC_DIR = `${import.meta.dir}/../../public`;

/** Compress when the client asked and the body is big enough to be worth it. */
const MIN_GZIP_BYTES = 1024;

function compressed(
  body: string,
  request: Request,
  headers: Record<string, string>,
  status: number,
): Response {
  const accepts = request.headers.get("accept-encoding")?.includes("gzip") ?? false;
  if (!accepts || body.length < MIN_GZIP_BYTES) return new Response(body, { status, headers });
  return new Response(Bun.gzipSync(body), {
    status,
    headers: { ...headers, "content-encoding": "gzip", vary: "accept-encoding" },
  });
}

const json = (
  body: unknown,
  request: Request,
  headers: Record<string, string> = {},
  status = 200,
) =>
  compressed(JSON.stringify(body), request, { "content-type": "application/json; charset=utf-8", ...headers }, status);

const shortHash = (input: string) => sha256Hex(input, 12);

const noStore = { "cache-control": "no-store" };

/** /api/health/ingest's last answer; see there. */
let healthCache: { at: number; body: Health } | null = null;

/**
 * Set on every response in one place (see the fetch wrapper), so a new route
 * cannot ship without them. The site loads zero external resources — inline
 * <style> and inline <script type="module"> only, images and the favicon
 * same-origin, blob: previews on opret.html — so the policy can be tight:
 * 'self' everywhere, data:/blob: for images, frame-ancestors none.
 *
 * ponytail: script/style keep 'unsafe-inline' — the no-build, edge-cached,
 * all-inline design (AGENTS.md) has no place to hang a per-request nonce, and
 * the XSS surface is already textContent-only. Upgrade path if that changes:
 * template a nonce into the shell and drop 'unsafe-inline' from script-src.
 */
const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; " +
    // Nothing in this repo loads beacon.min.js. Web Analytics runs on
    // Cloudflare's "Automatic setup", so Cloudflare injects the beacon at the
    // edge. The origin still serves the CSP, so it has to allow what the edge
    // adds. Drop either entry and the statistics die silently, leaving one
    // console error as the only trace. The beacon POSTs its measurements to
    // cloudflareinsights.com/cdn-cgi/rum, hence connect-src.
    // Turnstile, for a request Cloudflare challenges (public/clearance.js).
    "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com; " +
    "frame-src https://challenges.cloudflare.com; " +
    "style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; " +
    "font-src 'self'; " +
    "connect-src 'self' https://cloudflareinsights.com; " +
    "form-action 'self'; " +
    "frame-ancestors 'none'; " +
    "base-uri 'self'; " +
    "object-src 'none'",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), browsing-topics=()",
};

/** Stamp the security headers onto a response on its way out. */
function secure(response: Response): Response {
  for (const key in SECURITY_HEADERS) response.headers.set(key, SECURITY_HEADERS[key]!);
  return response;
}

/**
 * The prelude every Origin-guarded POST route runs: 405 on any other method,
 * then the CSRF Origin check (see sameOrigin). One definition, so a new POST
 * route cannot lose the Origin half to a copy-paste slip.
 */
function postGuard(request: Request, origin: string, lang: Lang): Response | null {
  if (request.method !== "POST") {
    return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "POST" }, 405);
  }
  if (!sameOrigin(request, origin)) {
    return json({ error: t(lang, "badRequest") }, request, noStore, 403);
  }
  return null;
}

/**
 * currentUser plus the answer-in-their-language rule (see handle()'s lang
 * comment): a signed-in visitor is answered in their own language from the
 * moment they are looked up. The 401 comes back as a Response; on success the
 * caller reassigns its lang from the result.
 */
async function requireUser(
  request: Request,
  lang: Lang,
): Promise<{ user: AuthUser; lang: Lang } | Response> {
  const user = await currentUser(request);
  if (!user) return json({ error: t(lang, "mustBeLoggedIn") }, request, noStore, 401);
  return { user, lang: user.lang ?? lang };
}

/**
 * The extractor writes once a day, but every listings request needs the version
 * to build its ETag — without this each one would pay an aggregate scan just to
 * find out nothing had changed.
 */
const VERSION_TTL_MS = 10_000;
let versionCache: { value: string; at: number } | null = null;

async function cachedDataVersion(): Promise<string> {
  const now = Date.now();
  if (versionCache && now - versionCache.at < VERSION_TTL_MS) return versionCache.value;
  const value = await dataVersion();
  versionCache = { value, at: now };
  return value;
}

/**
 * The current list, once per data version, for every landing page, the
 * sitemap and llms.txt. One query answers ~130 pages: the corpus is a few
 * hundred rows, and filtering them in JS with belongs() is cheaper than a
 * query per page, which a crawler walking the sitemap would otherwise cost.
 */
let landingCache: { version: string; listings: Array<Record<string, unknown>>; counts: Map<string, number> } | null = null;

async function landingSource() {
  const version = await cachedDataVersion();
  if (landingCache?.version === version) return landingCache;
  // The default view's filters, so a landing shows what the front page shows.
  const { listings } = await queryListings({ ...DEFAULT_FILTERS, limit: 2000 });
  const rows = listings as Array<Record<string, unknown>>;
  landingCache = { version, listings: rows, counts: landingCounts(rows) };
  return landingCache;
}

/**
 * Prisudvikling's archive cells, once per data version: a page crawlers walk,
 * and percentile_cont over the whole archive is the expensive half of it.
 */
let historyCache: { version: string; history: RentHistory } | null = null;

async function historySource(): Promise<RentHistory> {
  const version = await cachedDataVersion();
  if (historyCache?.version === version) return historyCache.history;
  historyCache = { version, history: await rentMedians() };
  return historyCache.history;
}

/**
 * The rent map's figures (/api/lejekort), once per data version like the
 * archive above. The geometry is the same file the page draws.
 */
let rentMapCache: { version: string; map: RentMap } | null = null;
let rentMapGeo: Geo | null = null;

async function rentMapSource(version: string): Promise<RentMap> {
  if (rentMapCache?.version === version) return rentMapCache.map;
  rentMapGeo ??= (await Bun.file(`${PUBLIC_DIR}/lejekort-geo.json`).json()) as Geo;
  const [rows, points] = await Promise.all([rentMapRows(), geocodedPoints()]);
  rentMapCache = { version, map: rentMap(rows, points, rentMapGeo) };
  return rentMapCache.map;
}

/**
 * The default price view's answer, the one /api/prices gives a browser with no
 * filters and no period — once per data version, which already turns over at
 * midnight, when the default week moves.
 */
let defaultPricesCache: { version: string; series: PriceSeries } | null = null;

async function defaultPrices(): Promise<PriceSeries> {
  const version = await cachedDataVersion();
  if (defaultPricesCache?.version === version) return defaultPricesCache.series;
  defaultPricesCache = { version, series: await priceSeries(parseFilters(new URL(PUBLIC_ORIGIN)), { from: null, to: null }) };
  return defaultPricesCache.series;
}

/**
 * The front page's first page of listings, once per data version: what
 * /api/listings answers the script's first request (limit=200, PAGE_SIZE in
 * index.html) with no filters, which frontPage() writes into the list.
 */
let frontCache: { version: string; list: FrontList } | null = null;

async function frontList(): Promise<FrontList> {
  const version = await cachedDataVersion();
  if (frontCache?.version === version) return frontCache.list;
  const { listings, matchCount } = await queryListings(parseFilters(new URL(`${PUBLIC_ORIGIN}/?limit=200`)));
  const list = { listings: listings as Array<Record<string, unknown>>, matchCount };
  frontCache = { version, list };
  return list;
}

/** If-None-Match is a list, and a proxy may have weakened our tag on the way out. */
function matchesEtag(header: string | null, etag: string): boolean {
  if (header === null) return false;
  return header
    .split(",")
    .some((candidate) => {
      const tag = candidate.trim().replace(/^W\//, "");
      return tag === "*" || tag === etag;
    });
}

const staticCache = new Map<string, { mtime: number; body: string; gzipped: Uint8Array | null }>();

/**
 * A text file's source and its gzip, both read once per deploy rather than per
 * request: index.html is 359 KB, and a per-request gzip blocks the event loop
 * on the hottest route. The mtime key keeps local dev honest, where files
 * change under a running server. Bounded by the files in public/.
 *
 * Separate from serveStatic because /opslag/:id needs the SOURCE, not a
 * response: it rewrites the shell's og-block before sending it.
 */
async function cachedSource(key: string, file: Bun.BunFile) {
  const mtime = file.lastModified;
  let entry = staticCache.get(key);
  if (!entry || entry.mtime !== mtime) {
    const body = await file.text();
    entry = { mtime, body, gzipped: body.length < MIN_GZIP_BYTES ? null : Bun.gzipSync(body) };
    staticCache.set(key, entry);
  }
  return entry;
}

async function serveStatic(
  pathname: string,
  cacheControl: string,
  request?: Request,
): Promise<Response | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  // One "../" would reach outside public/ and hand out .env.
  if (decoded.includes("..") || decoded.includes("\0")) return null;

  const file = Bun.file(`${PUBLIC_DIR}${decoded}`);
  if (!(await file.exists())) return null;

  const headers = { "cache-control": cacheControl, "content-type": file.type };
  // Only text compresses usefully; a JPEG through gzip costs CPU to grow.
  if (request && /^(text\/|image\/svg|application\/(json|javascript))/.test(file.type)) {
    const entry = await cachedSource(decoded, file);
    const accepts = request.headers.get("accept-encoding")?.includes("gzip") ?? false;
    if (accepts && entry.gzipped) {
      return new Response(entry.gzipped, {
        headers: { ...headers, "content-encoding": "gzip", vary: "accept-encoding" },
      });
    }
    return new Response(entry.body, { headers });
  }
  return new Response(file, { headers: { "cache-control": cacheControl } });
}

/**
 * A document built at request time, negotiated the way serveStatic negotiates
 * a file it could cache. The gzip is the one thing this route pays that the
 * old static answer did not: measured at 0.89 ms on the 97 KB shell (down to
 * 33 KB), against a 60 s edge cache, so the origin pays it about once a minute
 * per lejemål. If that ever shows up, cache the built document per id rather
 * than dropping the compression — Cloudflare would re-add it, but the Railway
 * origin is also reachable directly.
 */
function htmlResponse(body: string, request: Request, cacheControl: string): Response {
  const headers = { "cache-control": cacheControl, "content-type": "text/html; charset=utf-8" };
  const accepts = request.headers.get("accept-encoding")?.includes("gzip") ?? false;
  if (accepts && body.length >= MIN_GZIP_BYTES) {
    return new Response(Bun.gzipSync(body), {
      headers: { ...headers, "content-encoding": "gzip", vary: "accept-encoding" },
    });
  }
  return new Response(body, { headers });
}

/**
 * The usage endpoints are gated on a shared key rather than left open: the
 * numbers are harmless, but the refresh endpoint spends provider API calls
 * and writes rows, so it must not be reachable by a crawler. Digests before
 * comparing — equal-length inputs make the loop constant-time and a wrong
 * length never short-circuits.
 */
function adminKeyOk(url: URL, request: Request): boolean {
  const expected = process.env.BOLIGHER_ADMIN_KEY;
  if (!expected) return false;
  return sameSecret(request.headers.get("x-admin-key") ?? url.searchParams.get("key") ?? "", expected);
}

function sameSecret(given: string, expected: string): boolean {
  const a = sha256Hex(given);
  const b = sha256Hex(expected);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

/**
 * CSRF gate for cookie-authenticated POSTs only. Browsers attach Origin to
 * every cross-site POST, so a mismatch is an attack (or a broken proxy) and an
 * absent header is a non-browser client the cookie requirement already covers.
 * Token-authenticated routes (unsubscribe One-Click) stay exempt: those POSTs
 * legitimately arrive from mail providers with a foreign or missing Origin.
 */
function sameOrigin(request: Request, origin: string): boolean {
  const header = request.headers.get("origin");
  return header === null || header === origin;
}

/** JSON body or null — a malformed body is the caller's 400, never a 500. */
async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A pasted Facebook group link reduced to the form GROUP_URLS uses, or null.
 * Strict at the boundary because /api/grupper/forslag is unauthenticated: the
 * only thing it may store is something that could actually be a group. A link
 * to a post inside a group is accepted and trimmed back to the group itself —
 * that is what the sender meant, and canonicalising here is what makes "same
 * group suggested three times" an equality test on the admin page.
 */
function facebookGroupUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  // Anchored, so facebook.com.example.net and evil-facebook.com both fail.
  if (!/^([a-z0-9-]+\.)?facebook\.com$/.test(parsed.hostname)) return null;
  const [segment, id] = parsed.pathname.split("/").filter(Boolean);
  if (segment !== "groups" || !id || !/^[A-Za-z0-9._-]{1,100}$/.test(id)) return null;
  return `https://www.facebook.com/groups/${id}`;
}

/**
 * Whether this account may switch a bell ON: paid mail to and including now,
 * or no paywall at all. The three agent routes ask it before they write
 * `active = true`, and answer 402 with `needsSubscription` when it says no —
 * the page then draws the teaser rather than a generic error. Turning a bell
 * OFF is never gated, and a bell already on is never switched off here: the
 * digest simply skips a lapsed account, so paying again finds it still on.
 */
async function mailAllowed(userId: string): Promise<boolean> {
  if (!MAIL_PAYWALL) return true;
  const [row] = await sql<Array<{ ok: boolean | null }>>`
    SELECT mail_paid_until > now() AS ok FROM users WHERE id = ${userId}`;
  return row?.ok === true;
}

const needsSubscription = (request: Request, lang: Lang) =>
  json({ error: t(lang, "agentMailNeedsSub"), needsSubscription: true }, request, noStore, 402);

/**
 * The /api/me shape. Counts ride along so /konto can render its sections from
 * what the user actually has, not just the role preference.
 */
async function mePayload(user: AuthUser): Promise<unknown> {
  const [counts] = await sql<
    Array<{ agents: number; listings: number; mail_paid_until: string | null; paying: boolean }>
  >`
    SELECT
      (SELECT count(*)::int FROM agents WHERE user_id = ${user.id}) AS agents,
      (SELECT count(*)::int FROM user_listings WHERE user_id = ${user.id}) AS listings,
      u.mail_paid_until,
      u.stripe_customer_id IS NOT NULL AS paying
    FROM users u WHERE u.id = ${user.id}`;
  // The unread badge rides along here rather than on a route of its own: all
  // six pages already call /api/me, so the header gets its number for free.
  const unread = await unreadCount(user.id);
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      hasPassword: user.hasPassword,
      role: user.role,
      // null when the welcome step was skipped; the browser then resolves the
      // language itself (see the head script in public/konto.html).
      lang: user.lang,
      // When the paid mail runs out, and whether a Stripe customer stands
      // behind the account. Every page already calls /api/me, so the paused
      // strip on the front page and the row on /konto come for free rather
      // than on a route of their own. null = has never paid.
      mailPaidUntil: counts?.mail_paid_until ?? null,
      paying: counts?.paying ?? false,
      // Whether a bell needs the subscription at all, and what it costs. The
      // page reads these to draw the teaser before it ever calls the routes;
      // mailAllowed() is the gate, the teaser is the courtesy.
      paywall: MAIL_PAYWALL,
      mailPrice: MAIL_PRICE_DKK,
      // Whether this deployment can take money at all. The upgrade row is
      // drawn from it, so a container without Stripe keys shows no door into a
      // page that could only answer 503 — the row appears the day the keys do.
      canSubscribe: stripeConfigured(),
      counts: { agents: counts?.agents ?? 0, listings: counts?.listings ?? 0, unread },
    },
  };
}

/** Small self-contained page skeleton; the body carries raw markup. */
const shellPage = (lang: Lang, body: string, status: number) =>
  new Response(
    `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>boligher</title>` +
      `<body style="font-family: system-ui, sans-serif; max-width: 30rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">` +
      `${body}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

/** A single escaped message plus a link home. */
const htmlPage = (lang: Lang, message: string, status: number) =>
  shellPage(lang, `<p>${escapeHtml(message)}</p><p><a href="/">${t(lang, "toFrontPage")}</a></p>`, status);

/** Long enough that the per-address brake below is the binding constraint. */
const MIN_PASSWORD = 8;
const weakPassword = (value: string) => [...value].length < MIN_PASSWORD;

/** 'verify' is the signed-in address change; the other two are unauthenticated. */
type TokenPurpose = "verify" | "signup" | "reset";

/**
 * The one place an email token is minted and mailed. Three caps on the same
 * created_at column: per address (a scanner or a double-click), per user
 * (abuse) and per flow (a runaway bug must not spend the whole Resend quota
 * overnight). The two anonymous flows share a fuse of their own, so a scripted
 * signup run cannot starve the signed-in verification mail — that fuse is the
 * only reason `purpose` is grouped rather than counted per value.
 *
 * Returns null on success, or the error the caller should answer with.
 */
async function mailToken(
  lang: Lang,
  purpose: TokenPurpose,
  userId: string,
  email: string,
  minutes: number,
  compose: (rawToken: string) => { subject: string; html: string; text: string },
): Promise<{ error: string; status: number } | null> {
  const signedIn = purpose === "verify";
  const [caps] = await sql<Array<{ per_email: number; per_user: number; per_flow: number }>>`
    SELECT
      (SELECT count(*)::int FROM email_tokens
         WHERE lower(email) = lower(${email}) AND created_at > now() - interval '10 minutes') AS per_email,
      (SELECT count(*)::int FROM email_tokens
         WHERE user_id = ${userId} AND purpose = ${purpose}
           AND created_at > now() - interval '1 day') AS per_user,
      (SELECT count(*)::int FROM email_tokens
         WHERE (purpose = 'verify') = ${signedIn} AND created_at > now() - interval '1 day') AS per_flow`;
  if ((caps?.per_email ?? 0) >= 1) {
    return { error: t(lang, "mailCooldown"), status: 429 };
  }
  if ((caps?.per_user ?? 0) >= 3) {
    return { error: t(lang, "mailDailyCap"), status: 429 };
  }
  if ((caps?.per_flow ?? 0) >= (signedIn ? 50 : 20)) {
    return { error: t(lang, "mailFlowCap"), status: 429 };
  }

  const rawToken = randomToken();
  const tokenHash = sha256Hex(rawToken);
  await sql`
    INSERT INTO email_tokens (token_hash, user_id, email, purpose, expires_at)
    VALUES (${tokenHash}, ${userId}, ${email}, ${purpose}, now() + make_interval(mins => ${minutes}))`;
  try {
    await sendMail({ to: email, ...compose(rawToken) });
  } catch (error) {
    // The row must not burn a cap for a mail that never left the building.
    await sql`DELETE FROM email_tokens WHERE token_hash = ${tokenHash}`;
    console.error(`[web] ${purpose} mail to user ${userId}: ${describe(error)}`);
    return { error: t(lang, "mailSendFailed"), status: 502 };
  }
  return null;
}


/**
 * Email + password, alongside the OAuth flows in src/auth.ts. Four unauthed
 * POSTs, so every one of them is braked per address before it reaches argon2id.
 *
 * The rules that matter:
 *  - Logging in demands `email_verified`. A signup row is inert until the link
 *    in the mail is clicked, so claiming someone else's address gains nothing.
 *  - Reset only ever resolves to a VERIFIED address, which the partial unique
 *    index makes a single row. It deliberately also works for an account that
 *    has no password yet — that is how a Google user adds one, and it costs
 *    exactly what any reset costs: access to the mailbox.
 *  - Nothing here links or merges accounts by email. Same rule as resolveUser().
 */
async function credentialApi(url: URL, request: Request, origin: string): Promise<Response> {
  // Accept-Language and nothing else, on every route here: three of the four are
  // unauthenticated by definition, and the signup mail goes out BEFORE the user
  // has been asked which language they want — the row barely exists yet.
  const lang = acceptLang(request.headers.get("accept-language"));
  const guard = postGuard(request, origin, lang);
  if (guard) return guard;
  const body = await jsonBody(request);
  if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);

  // Length-bounded before it becomes a brake key, the same rule /api/rapport
  // bounds its id on. looksLikeEmail() refuses anything longer — but login
  // deliberately validates nothing before braking, so the cut has to be here
  // too: the counter is an in-process Map that sheds nothing until it holds
  // 5.000 entries, so an unbounded key lets one unauthenticated sender park a
  // megabyte per request. Measured: 200 such requests park 192 MB, and the
  // first sweep is ~5 GB away.
  const email = typeof body.email === "string" ? body.email.trim().slice(0, EMAIL_MAX) : "";
  // Never trimmed: a trailing space is a character the user typed.
  const password = typeof body.password === "string" ? body.password : "";
  // Keyed on the ADDRESS and never on the IP: nothing in this app can trust a
  // client IP — Cloudflare appends to X-Forwarded-For rather than replacing it,
  // and the Railway origin answers with Cloudflare out of the path entirely — so
  // an IP key is one the attacker re-picks per request. Per-account is what
  // protects the account.
  const braked = (what: string, limit: number) =>
    tooManyAttempts(`${what}:${email.toLowerCase()}`, limit, 15 * 60_000);
  const tooMany = () =>
    json({ error: t(lang, "tooManyAttempts") }, request, noStore, 429);

  if (url.pathname === "/api/auth/signup") {
    if (!looksLikeEmail(email)) {
      return json({ error: t(lang, "notAnEmail") }, request, noStore, 422);
    }
    if (weakPassword(password)) {
      return json({ error: t(lang, "passwordTooShort", { n: MIN_PASSWORD }) }, request, noStore, 422);
    }
    if (braked("signup", 5)) return tooMany();

    const [taken] = await sql<Array<{ id: string }>>`
      SELECT id FROM users WHERE lower(email) = lower(${email}) AND email_verified LIMIT 1`;
    if (taken) {
      // Deliberately tells the truth: an immediate "you already have one" beats
      // hiding a fact this site does not treat as secret, and /api/auth/reset
      // is the recovery the message points at.
      return json({ error: t(lang, "emailTaken") }, request, noStore, 409);
    }
    // Always a fresh row, never a re-used unconfirmed one. A pending link is not
    // bound to the password it was minted for, so overwriting the hash on an
    // existing row would hand the account to whoever POSTed last before the
    // mailbox owner clicked — including on their own link. Separate rows make
    // the click decide which password wins, which is the only honest answer.
    // Unverified duplicates are harmless (idx_users_email_verified is partial)
    // and the send caps bound how many can pile up.
    const userId = newId("u");
    await sql`
      INSERT INTO users (id, email, email_verified, password_hash)
      VALUES (${userId}, ${email}, false, ${await hashPassword(password)})`;

    const failure = await mailToken(lang, "signup", userId, email, 24 * 60, (token) => {
      const link = `${origin}/konto/bekraeft?token=${encodeURIComponent(token)}`;
      return {
        subject: t(lang, "signupMailSubject"),
        html: mailPage({
          lang,
          subject: t(lang, "signupMailSubject"),
          lede: t(lang, "signupMailIntro"),
          note: t(lang, "signupMailAsk"),
          cta: { href: link, label: t(lang, "signupMailCta") },
          footer: t(lang, "signupMailFooter"),
        }),
        text:
          `${t(lang, "signupMailIntro")}\n\n` +
          `${t(lang, "signupMailCta")}: ${link}\n\n` +
          `${t(lang, "signupMailFooter")}\n`,
      };
    });
    if (failure) {
      // A row nobody can log into and nobody was told about is litter.
      await sql`DELETE FROM users WHERE id = ${userId}`;
      return json({ error: failure.error }, request, noStore, failure.status);
    }
    return json({ ok: true, email }, request, noStore);
  }

  if (url.pathname === "/api/auth/login") {
    if (braked("login", 10)) return tooMany();
    const [row] = await sql<Array<AuthUser & { password_hash: string }>>`
      SELECT id, email, email_verified AS "emailVerified", name, role, lang, password_hash
      FROM users
      WHERE lower(email) = lower(${email}) AND email_verified AND password_hash IS NOT NULL
      LIMIT 1`;
    if (!row || !(await verifyPassword(password, row.password_hash))) {
      // One message for every failure: wrong address, wrong password, an
      // OAuth-only account and an unconfirmed signup all read the same.
      return json({ error: t(lang, "badCredentials") }, request, noStore, 401);
    }
    return json(await mePayload({ ...row, hasPassword: true }), request, {
      ...noStore,
      "set-cookie": await startSession(row.id, request),
    });
  }

  if (url.pathname === "/api/auth/reset") {
    if (!looksLikeEmail(email)) {
      return json({ error: t(lang, "notAnEmail") }, request, noStore, 422);
    }
    // Everything past this point answers ok, whatever happened: whether an
    // address has an account is not something this endpoint confirms.
    if (!braked("reset", 5)) {
      const [row] = await sql<Array<{ id: string }>>`
        SELECT id FROM users WHERE lower(email) = lower(${email}) AND email_verified LIMIT 1`;
      if (row) {
        const failure = await mailToken(lang, "reset", row.id, email, 60, (token) => {
          const link = `${origin}/konto?nulstil=${encodeURIComponent(token)}`;
          return {
            subject: t(lang, "resetMailSubject"),
            html: mailPage({
              lang,
              subject: t(lang, "resetMailSubject"),
              lede: t(lang, "resetMailAsk"),
              cta: { href: link, label: t(lang, "resetMailCta") },
              footer: t(lang, "resetMailFooter"),
            }),
            text:
              `${t(lang, "resetMailAsk")}\n\n` +
              `${t(lang, "resetMailCta")}: ${link}\n\n` +
              `${t(lang, "resetMailFooter")}\n`,
          };
        });
        if (failure) console.error(`[web] reset mail for user ${row.id}: ${failure.error}`);
      }
    }
    return json({ ok: true }, request, noStore);
  }

  if (url.pathname === "/api/auth/reset/confirm") {
    if (weakPassword(password)) {
      return json({ error: t(lang, "passwordTooShort", { n: MIN_PASSWORD }) }, request, noStore, 422);
    }
    const raw = typeof body.token === "string" ? body.token : "";
    // purpose = 'reset' is what stops a 24-hour verification link from setting
    // a password — the two live in the same table.
    const [token] = raw
      ? await sql<Array<{ user_id: string }>>`
          SELECT user_id FROM email_tokens
          WHERE token_hash = ${sha256Hex(raw)} AND purpose = 'reset' AND expires_at > now()`
      : [];
    if (!token) {
      return json({ error: t(lang, "resetLinkSpent") }, request, noStore, 410);
    }
    await sql`UPDATE users SET password_hash = ${await hashPassword(password)} WHERE id = ${token.user_id}`;
    // Single use, and every sibling link dies with it.
    await sql`DELETE FROM email_tokens WHERE user_id = ${token.user_id} AND purpose = 'reset'`;
    await endAllSessions(token.user_id);
    const [user] = await sql<Array<AuthUser>>`
      SELECT id, email, email_verified AS "emailVerified", name, role, lang, true AS "hasPassword"
      FROM users WHERE id = ${token.user_id}`;
    if (!user) return json({ error: t(lang, "accountGone") }, request, noStore, 410);
    return json(await mePayload(user), request, {
      ...noStore,
      "set-cookie": await startSession(user.id, request),
    });
  }

  return json({ error: t(lang, "notFound") }, request, noStore, 404);
}

/**
 * Every wire key an agent query may carry — parseFilters' matching fields, and
 * nothing else. Checked against the SUBMITTED string before parsing: parseFilters
 * silently ignores what it doesn't know, so a typo like "rentmax" would
 * otherwise widen the agent to the whole corpus and mail everything.
 */
const AGENT_QUERY_KEYS = new Set([
  "form", "type", "dwelling", "shared", "kommune", "neighborhood", "furnishing", "cpr", "source", "gender", "rooms",
  "rentMin", "rentMax", "roomSqmMin", "roomSqmMax",
  "availableFrom", "period", "q", "quality", "includeUnknown",
]);

/** How many agents one user may keep — enough for real use, a lid on abuse. */
const AGENT_CAP = 5;

/**
 * The one definition of what a stored søgning may say: reject unknown keys,
 * parse → serialize to the canonical spelling, refuse an empty query. Create
 * and update both route through here, so a stored query can never mean one
 * thing when created and another when edited.
 */
function canonicalAgentQuery(
  raw: string,
  request: Request,
  lang: Lang,
): { query: string; filters: Filters } | Response {
  // The same URLSearchParams both validates and parses: it strips a leading
  // "?" where new URL() would keep it as part of the first key, and the two
  // steps must see identical keys or a rejected spelling could still parse.
  const submitted = new URLSearchParams(raw);
  for (const key of submitted.keys()) {
    if (!AGENT_QUERY_KEYS.has(key)) {
      return json({ error: t(lang, "unknownFilter", { key }) }, request, noStore, 422);
    }
  }
  // Parse → serialize: the stored string is canonical, so the digest job, the
  // konto chips and the match link all read the same spelling.
  const filters = parseFilters(new URL(`http://x/?${submitted}`));
  const query = serializeFilters(filters);
  // No criteria means every new opslag, every cycle. The page keeps its
  // trigger dead until a filter is up; this is the same rule where it cannot
  // be skipped. Canonical, so a query of nothing but view preferences lands
  // here too.
  if (!query) return json({ error: t(lang, "agentNeedsFilter") }, request, noStore, 422);
  return { query, filters };
}

/**
 * Marks every id in `groups` as already mailed, inside the caller's
 * transaction. Create and a re-filtering update lay down the same seed: an
 * agent committed without it would mail the whole backlog as "nye boliger".
 */
async function seedNotified(tx: typeof sql, agentId: string, groups: string[]): Promise<void> {
  if (!groups.length) return;
  const rows = groups.map((grp) => ({ grp }));
  // The array goes to ::jsonb RAW — Bun encodes it, and JSON.stringify would
  // double-encode it into a jsonb string. See src/store.ts.
  await tx`
    INSERT INTO agent_notified (agent_id, listing_group)
    SELECT ${agentId}, v.grp
    FROM jsonb_to_recordset(${rows}::jsonb) AS v(grp text)
    ON CONFLICT DO NOTHING`;
}

const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });

interface AgentRow {
  id: string;
  name: string;
  query: string;
  active: boolean;
  created_at: Date | string;
  last_run_at: Date | string | null;
}

/**
 * `name` is what the row is CALLED, not always what the column holds:
 * displayAgentName() re-derives the short name for a søgning still carrying the
 * long one the old generator wrote. Nothing in the table is rewritten — see the
 * note on legacyAgentName().
 */
const agentPayload = (a: AgentRow) => ({
  id: a.id,
  name: displayAgentName(a.name, a.query),
  query: a.query,
  active: a.active,
  createdAt: iso(a.created_at),
  lastRunAt: iso(a.last_run_at),
});

/**
 * Whole multipart create request: 6 photos × 5 MB, the JSON payload and the
 * multipart boundaries, with headroom.
 */
const MAX_UPLOAD_BYTES = 35 * 1024 * 1024;

/**
 * The declared body size, or null when absent or unreadable. Uploads must
 * declare it: a chunked body has no length and formData() would read it
 * unbounded — with one declared, Bun frames the body at that length, so the
 * 413 in the route is the only size gate the request needs.
 */
function declaredLength(request: Request): number | null {
  const header = request.headers.get("content-length");
  if (header === null) return null;
  const n = Number(header);
  return Number.isFinite(n) ? n : null;
}

// Typed off Request itself: Bun's fetch types come from undici, whose FormData
// is not assignable to the DOM lib's — annotating the ambient name won't compile.
type MultipartForm = Awaited<ReturnType<Request["formData"]>>;
type UploadPart = Exclude<ReturnType<MultipartForm["getAll"]>[number], string>;

/**
 * Photo parts from a multipart body, validated BEFORE any database or bucket
 * write: count, per-file size, and the magic-byte sniff — the browser's part
 * content type is a claim, detectFormat reads the bytes (same stance as the
 * scrape pipeline).
 */
async function readPhotoParts(form: MultipartForm, lang: Lang): Promise<{ images: DownloadedImage[] } | { error: string }> {
  const parts = form.getAll("photo").filter((part): part is UploadPart => typeof part !== "string");
  if (parts.length > MAX_IMAGES_PER_POST) {
    return { error: t(lang, "tooManyImages", { n: MAX_IMAGES_PER_POST }) };
  }
  const images: DownloadedImage[] = [];
  for (const part of parts) {
    if (part.size > MAX_IMAGE_BYTES) return { error: t(lang, "imageTooBig") };
    const bytes = new Uint8Array(await part.arrayBuffer());
    const format = detectFormat(bytes);
    if (!format) return { error: t(lang, "imageUnreadable") };
    images.push({ bytes, ...format });
  }
  return { images };
}

/**
 * The upload size gate, shared by create and photo-replace: Content-Length must
 * be present (a chunked body has no length and formData() would read it
 * unbounded) and under the cap, then the body is framed. Returns the parsed
 * form, or the error Response to hand straight back.
 */
async function readMultipart(request: Request, lang: Lang): Promise<MultipartForm | Response> {
  const err = (msg: string, status: number) =>
    json({ error: msg }, request, noStore, status);
  const declared = declaredLength(request);
  if (declared === null) return err(t(lang, "missingContentLength"), 411);
  if (declared > MAX_UPLOAD_BYTES) return err(t(lang, "requestTooLarge"), 413);
  try {
    return await request.formData();
  } catch {
    return err(t(lang, "badRequest"), 400);
  }
}

type StoredUpload = { hash: string; outcome: "inserted" | "known" | "failed" };

/**
 * Write validated photos and report per-image outcomes. At most six, each an
 * independent content-addressed write, so they run concurrently rather than
 * paying six S3 round trips in series. The create path tolerates failures (a
 * photo-less post beats a failed request); the replace path must NOT prune the
 * old rows unless every new write landed.
 */
async function storeUploadedImages(legacyId: string, images: DownloadedImage[]): Promise<StoredUpload[]> {
  return Promise.all(
    images.map(async (image, position): Promise<StoredUpload> => {
      try {
        // putImage hands back the hash it already computed — no second pass.
        // Zero rows means this post already had these bytes (a re-upload).
        const { rows, hash } = await putImage(legacyId, position, image);
        return { hash, outcome: rows === 0 ? "known" : "inserted" };
      } catch (error) {
        console.warn(`[mine] image ${position} of ${legacyId}: ${describe(error)}`);
        // A failed write bails the replace path before any hash is consumed.
        return { hash: "", outcome: "failed" };
      }
    }),
  );
}

const DANISH_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" });
/**
 * The from/to query of the admin pages: whole DANISH days, inclusive. Anything
 * malformed falls back to the last `defaultDays` days rather than erroring —
 * a page always has a period.
 *
 * Danish and not UTC because that is what the queries bucket by: a cycle at
 * 01:30 CEST belongs to the day the operator was asleep on, not the one before.
 * en-CA is YYYY-MM-DD, and the presets in public/admin/admin.js count today the
 * same way — the two have to flip together or a preset lights up on a window
 * this function does not answer with.
 */
function parsePeriod(url: URL, defaultDays: number): { from: string; to: string } {
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const today = DANISH_DAY.format(new Date());
  let from = url.searchParams.get("from") ?? "";
  let to = url.searchParams.get("to") ?? "";
  if (!DATE_RE.test(to)) to = today;
  if (!DATE_RE.test(from)) {
    from = new Date(Date.parse(to) - (defaultDays - 1) * 86_400_000).toISOString().slice(0, 10);
  }
  if (from > to) [from, to] = [to, from];
  return { from, to };
}

/**
 * What a visitor may report about a listing. An allowlist, because the value is
 * what the admin list groups and counts by — free text belongs in `note`, where
 * it costs nobody an overview. Danish labels live in the two pages that print
 * them (public/opslag.html and public/admin/moderation.html).
 */
const REPORT_REASONS = new Set(["gone", "price", "size", "area", "other"]);

/**
 * Everything the account page needs to answer "does my mail work, when is the
 * next charge, and how do I get out". One row and, when there is a customer,
 * one Stripe read.
 */
async function subscriptionState(user: AuthUser) {
  const [row] = await sql<Array<{ mail_paid_until: string | null; stripe_customer_id: string | null }>>`
    SELECT mail_paid_until, stripe_customer_id FROM users WHERE id = ${user.id}`;
  const paidUntil = row?.mail_paid_until ?? null;
  const customerId = row?.stripe_customer_id ?? null;
  // The date is ours; everything about the agreement is Stripe's, read live so
  // a card changed in the portal shows up here without a webhook for it.
  const subscription = customerId && stripeConfigured() ? await latestSubscription(customerId) : null;
  return { paidUntil, customerId, subscription };
}

/**
 * The subscription routes. Mail about new listings is the one paid thing on
 * boligher, and these five endpoints are all of it on the card rail.
 *
 * Two rules worth keeping in view while reading:
 *  - Nothing here writes `mail_paid_until`. Only the webhook does, because a
 *    success URL is a redirect the browser may never follow.
 *  - Cancelling stays on boligher rather than in Stripe's portal. It is one
 *    click with one dialog, in Danish, and it is the same route MobilePay will
 *    need the day it arrives — Vipps has no portal to send anyone to.
 */
async function subscriptionApi(
  url: URL,
  request: Request,
  origin: string,
  lang: Lang,
): Promise<Response> {
  const reading = url.pathname === "/api/abonnement" && (request.method === "GET" || request.method === "HEAD");
  if (!reading) {
    const guard = postGuard(request, origin, lang);
    if (guard) return guard;
  }
  const auth = await requireUser(request, lang);
  if (auth instanceof Response) return auth;
  const { user } = auth;
  lang = auth.lang;

  if (!stripeConfigured()) {
    return json({ error: t(lang, "subNotConfigured") }, request, noStore, 503);
  }

  if (reading) {
    const state = await subscriptionState(user);
    return json(
      {
        paidUntil: state.paidUntil,
        paying: state.customerId !== null,
        subscription: state.subscription,
        price: await monthlyPrice(),
      },
      request,
      noStore,
    );
  }

  if (url.pathname === "/api/abonnement/checkout") {
    // An unverified address receives no mail, so paying for it would buy
    // nothing. /konto already explains how to confirm it.
    if (!user.email || !user.emailVerified) {
      return json({ error: t(lang, "subNeedsEmail") }, request, noStore, 409);
    }
    const state = await subscriptionState(user);
    // "active" and "trialing" are the two states a second subscription would
    // double-charge; past_due and canceled both deserve a new one.
    if (state.subscription && ["active", "trialing"].includes(state.subscription.status)) {
      return json({ error: t(lang, "subAlreadyActive") }, request, noStore, 409);
    }
    // Where the buyer was before they came to pay — the save form's own URL,
    // carried through Stripe and back so the søgning they were saving is
    // saved with mail on afterwards (board "Abo-tilbage"). A path on this
    // site only, exactly the rule /konto's safeNext() holds for login.
    const body = await jsonBody(request);
    const raw = typeof body?.next === "string" ? body.next : "";
    const next = /^\/(?![/\\])/.test(raw) && !/[\u0000-\u001f\u007f\\]/.test(raw) && raw.length <= 1000 ? raw : null;
    const back = next ? `&next=${encodeURIComponent(next)}` : "";
    const session = await createCheckoutSession({
      userId: user.id,
      email: user.email,
      customerId: state.customerId,
      lang,
      successUrl: `${origin}/konto?abonnement=1&ok=1${back}`,
      cancelUrl: `${origin}/konto?opgrader=1${back}`,
    });
    return json({ url: session.url }, request, noStore);
  }

  const state = await subscriptionState(user);
  if (!state.customerId || !state.subscription) {
    return json({ error: t(lang, "subNone") }, request, noStore, 409);
  }

  if (url.pathname === "/api/abonnement/portal") {
    const portal = await createPortalSession(state.customerId, `${origin}/konto?abonnement=1`);
    return json({ url: portal }, request, noStore);
  }

  if (url.pathname === "/api/abonnement/opsig" || url.pathname === "/api/abonnement/fortryd") {
    // An ENDED subscription can be neither cancelled nor resumed — Stripe
    // answers 400 "A canceled subscription can only update its
    // cancellation_details and metadata", which reached the page as a bare
    // "Something went wrong" (2026-10-18). The way back is a new one.
    if (["canceled", "incomplete_expired"].includes(state.subscription.status)) {
      return json({ error: t(lang, "subEnded") }, request, noStore, 409);
    }
    const cancel = url.pathname.endsWith("opsig");
    const sub = await setCancelAtPeriodEnd(state.subscription.id, cancel);
    return json({ subscription: sub }, request, noStore);
  }

  return json({ error: t(lang, "notFound") }, request, noStore, 404);
}

/**
 * Stripe's webhook, and the ONLY writer of `users.mail_paid_until`.
 *
 * Three things make it safe to be that.
 *
 * It reads the RAW body and verifies the signature before it believes a single
 * field — the route sits above the same-origin guard, because Stripe is not
 * this origin, so the signature is the whole authentication.
 *
 * It never trusts the event's own view of the period. Whatever arrived, it
 * asks Stripe for the customer's newest subscription and writes from that:
 * `current_period_end` has lived in two places since Stripe moved it onto the
 * items, and a re-read costs one call and cannot silently write `undefined`.
 *
 * It only ever moves the date FORWARD (`GREATEST`), so a replayed or
 * out-of-order event cannot shorten a month somebody paid for.
 */
async function stripeWebhook(request: Request, lang: Lang): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "POST" }, 405);
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !stripeConfigured()) return new Response("not configured", { status: 503 });

  const payload = await request.text();
  if (!verifySignature(payload, request.headers.get("stripe-signature"), secret)) {
    // 400 and nothing else: a bad signature is not a hint to be given away.
    return new Response("bad signature", { status: 400 });
  }

  let event: any;
  try {
    event = JSON.parse(payload);
  } catch {
    return new Response("bad json", { status: 400 });
  }

  const object = event?.data?.object ?? {};
  const customerId: string | null =
    typeof object.customer === "string" ? object.customer : null;
  // Only a completed Checkout carries it, and only the first one has to: it is
  // how a Stripe customer is bound to an account in the first place.
  const userId: string | null =
    typeof object.client_reference_id === "string" ? object.client_reference_id : null;

  if (!customerId) return json({ received: true }, request, noStore);

  if (userId) {
    await sql`
      UPDATE users SET stripe_customer_id = ${customerId}
      WHERE id = ${userId} AND stripe_customer_id IS NULL`;
  }

  const subscription = await latestSubscription(customerId);
  const until = subscription ? paidUntil(subscription) : null;
  if (until) {
    await sql`
      UPDATE users
      SET mail_paid_until = GREATEST(COALESCE(mail_paid_until, ${until}), ${until})
      WHERE stripe_customer_id = ${customerId}`;
  }
  return json({ received: true }, request, noStore);
}

/** What answers without x-hoaj-key (see handle). */
const SITE_KEY_FREE = new Set(["/health", "/api/health/ingest", "/api/health/deploy", "/api/hooks/railway", "/api/stripe/webhook"]);

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  // TLS ends at the proxy, so absolute redirects and OAuth redirect URIs
  // rebuild the origin from the forwarded proto — url.origin would say http.
  const origin = `${request.headers.get("x-forwarded-proto") ?? url.protocol.slice(0, -1)}://${url.host}`;

  // The language of everything this handler writes. Accept-Language answers it
  // for anyone without a session; the authed blocks below re-assign it from the
  // user's own choice the moment they have looked the user up — that is the
  // whole rule, and it costs no extra query, because a signed-in choice can
  // only be known once currentUser() has run anyway.
  let lang = acceptLang(request.headers.get("accept-language"));

  // Cloudflare adds HOAJ_SITE_KEY as x-hoaj-key to every request it passes on,
  // so the Railway address is no way around its rules against scraping
  // (DEPLOY.md, "Scraping"). Railway's healthcheck and deploy webhook come
  // straight to that address, and the health verdicts and Stripe's webhook stay
  // open. Unset, nothing is checked.
  const siteKey = process.env.HOAJ_SITE_KEY;
  if (siteKey && !SITE_KEY_FREE.has(url.pathname) && !sameSecret(request.headers.get("x-hoaj-key") ?? "", siteKey)) {
    return new Response(null, { status: 403 });
  }

  // The pipeline's health for pipeline-watch (fixer/README.md): public, and so
  // only a verdict, never a run's error text.
  // Kept a minute, so anyone calling it costs one run-log query a minute at most.
  if (url.pathname === "/api/health/ingest") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
    }
    if (!healthCache || Date.now() - healthCache.at > 60_000) {
      const to = DANISH_DAY.format(new Date());
      const from = new Date(Date.parse(to) - 2 * 86_400_000).toISOString().slice(0, 10);
      healthCache = { at: Date.now(), body: health(await ingestRuns(from, to), Date.now()) };
    }
    return json(healthCache.body, request, noStore);
  }

  // Whether a deploy failed, for ops-watch (src/deploy-health.ts): public, so a verdict only.
  if (url.pathname === "/api/health/deploy") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
    }
    // No cache: a row a service, read once an hour.
    const rows = await sql<Array<{ service: string; status: "failed" | "deployed"; at: Date }>>`SELECT service, status, at FROM deploy_status`;
    return json(deployHealth(rows.map((r) => ({ ...r, at: r.at.toISOString() }))), request, noStore);
  }

  // Railway's deployment events (DEPLOY.md, "Deploy webhook"). Railway signs
  // nothing, so the header it is configured to send is the authentication.
  // Every accepted request gets 204, the ignored kinds too, so Railway never retries one.
  if (url.pathname === "/api/hooks/railway") {
    if (request.method !== "POST") {
      return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "POST" }, 405);
    }
    const secret = process.env.DEPLOY_WEBHOOK_SECRET;
    if (!secret) return new Response("not configured", { status: 503 });
    if (!sameSecret(request.headers.get("x-webhook-secret") ?? "", secret)) {
      return new Response("forbidden", { status: 403 });
    }
    const payload: any = await jsonBody(request);
    if (!payload) return new Response("bad json", { status: 400 });
    const event = deployEvent(payload, Date.now());
    console.log(`[railway] ${String(payload.type)} ${String(payload.resource?.service?.name)} ${String(payload.resource?.environment?.name)}`);
    if (event) {
      await sql`
        INSERT INTO deploy_status (service, status, at) VALUES (${event.service}, ${event.status}, ${event.at})
        ON CONFLICT (service) DO UPDATE SET status = EXCLUDED.status, at = EXCLUDED.at
        WHERE deploy_status.at <= EXCLUDED.at`;
    }
    return new Response(null, { status: 204 });
  }

  // Everything under /api/admin/ shares the one key gate, so a future admin
  // endpoint only needs a branch inside it. Sits above the method guard:
  // refresh is a POST.
  if (url.pathname.startsWith("/api/admin/")) {
    if (!adminKeyOk(url, request)) {
      return json({ error: t(lang, "adminKeyBad") }, request, noStore, 403);
    }
    if (url.pathname === "/api/admin/usage") {
      const period = parsePeriod(url, 7);
      return json({ ...(await usagePayload(period)), period, errors: [] }, request, noStore);
    }
    if (url.pathname === "/api/admin/usage/refresh") {
      if (request.method !== "POST") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "POST" }, 405);
      }
      const period = parsePeriod(url, 7);
      const { errors } = await collectUsage();
      return json({ ...(await usagePayload(period)), period, errors }, request, noStore);
    }
    if (url.pathname === "/api/admin/indhentning") {
      const { from, to } = parsePeriod(url, 7);
      // Independent reads; ingestRuns is the slow one, so the page's latency
      // is the slowest query rather than the sum of five.
      const [period, groups, runs, daily, usdToDkk] = await Promise.all([
        groupPeriod(from, to),
        groupStatuses(),
        ingestRuns(from, to),
        groupDaily(from, to),
        latestFxRate(),
      ]);
      return json(
        {
          groups,
          runs,
          groupDaily: daily,
          groupPeriod: period.groups,
          paidFrom: period.paidFrom,
          period: { from, to },
          postUsd: ACTOR_USD_PER_POST,
          runUsd: ACTOR_USD_PER_RUN,
          usdToDkk,
        },
        request,
        noStore,
      );
    }
    if (url.pathname === "/api/admin/udtraek") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      // The weekly judge's input (judge/README.md): post text and the model's
      // answer, so behind the admin key like the rest, and never cached.
      const period = parsePeriod(url, 7);
      const to = period.to;
      // At most 31 days: every row carries a whole post.
      const floor = new Date(Date.parse(to) - 30 * 86_400_000).toISOString().slice(0, 10);
      const from = period.from < floor ? floor : period.from;
      return json({ extractions: await extractions(from, to), period: { from, to } }, request, noStore);
    }
    if (url.pathname === "/api/admin/brugere") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      // 30 days rather than the usual 7: the daily series is the only windowed
      // thing here, and a week of signups on a site this size is often nothing
      // at all to draw.
      const { from, to } = parsePeriod(url, 30);
      const overview = await userOverview(from, to);
      return json({ ...overview, period: { from, to } }, request, noStore);
    }
    if (url.pathname === "/api/admin/adfaerd") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      const { from, to } = parsePeriod(url, 30);
      return json({ ...(await behaviourOverview(from, to)), period: { from, to } }, request, noStore);
    }
    if (url.pathname === "/api/admin/feedback") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      return json(await listFeedback(), request, noStore);
    }
    if (url.pathname === "/api/admin/moderation") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      return json(await moderationQueue(), request, noStore);
    }
    // Visitor-suggested groups, newest first — one row per suggestion, NOT per
    // group, because each row carries its own note and its own status. Rows are
    // deliberately not merged: `repeats` is a window count over the whole table
    // that tells each row how many suggestions its group has in total, so five
    // people suggesting one group is five rows all reading "foreslået 5 gange"
    // — and marking that group handled is five clicks. Merge on url if that
    // ever becomes the common case; the notes are what a merge has to keep.
    if (url.pathname === "/api/admin/forslag") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      const rows = await sql<
        Array<{ id: string; url: string; note: string | null; status: string; created_at: Date; repeats: number }>
      >`
        SELECT id, url, note, status, created_at,
               count(*) OVER (PARTITION BY url)::int AS repeats
        FROM group_suggestions
        ORDER BY created_at DESC
        LIMIT 200`;
      return json(
        {
          suggestions: rows.map((r) => ({
            id: r.id,
            url: r.url,
            note: r.note,
            status: r.status,
            repeats: r.repeats,
            createdAt: iso(r.created_at),
          })),
        },
        request,
        noStore,
      );
    }
    // Marks a suggestion only. Adding the group is a deploy and a paid cold
    // start, so no button here may write to GROUP_URLS.
    const suggestion = /^\/api\/admin\/forslag\/([^/]+)\/(handled|rejected)$/.exec(url.pathname);
    if (suggestion) {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      const rows = await sql<Array<{ id: string }>>`
        UPDATE group_suggestions SET status = ${suggestion[2]!}
        WHERE id = ${decodeURIComponent(suggestion[1]!)}
        RETURNING id`;
      if (!rows.length) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      return json({ ok: true }, request, noStore);
    }

    // Visitor reports, grouped by the lejemål they are about rather than one row
    // per report: the decision is about the listing, and five people reporting
    // the same gone room is one decision, not five. 'dismissed' rows drop out
    // entirely, so the list is bounded by what still needs a verdict plus what
    // is currently hidden — which is what makes the hide undoable from here.
    if (url.pathname === "/api/admin/rapporter") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      const rows = await sql<
        Array<{
          id: string;
          reports: number;
          last_at: Date;
          hidden: boolean;
          items: unknown;
          url: string | null;
          title: string | null;
        }>
      >`
        SELECT r.listing_group AS id,
               count(*)::int AS reports,
               max(r.created_at) AS last_at,
               bool_or(r.status = 'hidden') AS hidden,
               jsonb_agg(jsonb_build_object('reason', r.reason, 'note', r.note, 'at', r.created_at)
                         ORDER BY r.created_at DESC) AS items,
               -- One row each on both sides, so max() is just "that row's value".
               max(p.url) AS url,
               max(l.derived->>'title') AS title
        FROM listing_reports r
        LEFT JOIN posts p ON p.legacy_id = r.listing_group
        LEFT JOIN listings l ON l.listing_group = r.listing_group
        WHERE r.status <> 'dismissed'
        GROUP BY r.listing_group
        ORDER BY max(r.created_at) DESC
        LIMIT 200`;
      return json(
        {
          reports: rows.map((r) => ({
            id: r.id,
            reports: r.reports,
            lastAt: iso(r.last_at),
            hidden: r.hidden,
            items: r.items,
            url: r.url,
            title: r.title,
          })),
        },
        request,
        noStore,
      );
    }
    // Skjul takes the lejemål out of the grid, the search and every agent digest
    // from the next request — its rows stay in the price series on purpose, see
    // NOT_HIDDEN in query.ts. Afvis is both "the report was wrong" and the undo
    // for a skjul, which is why one action pair covers three buttons.
    const report = /^\/api\/admin\/rapporter\/([^/]+)\/(skjul|afvis)$/.exec(url.pathname);
    if (report) {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      // updated_at by hand: it is the ETag basis, and a hide nobody's cache
      // hears about is a hide that did not happen.
      const rows = await sql<Array<{ listing_group: string }>>`
        UPDATE listing_reports
        SET status = ${report[2] === "skjul" ? "hidden" : "dismissed"}, updated_at = now()
        WHERE listing_group = ${decodeURIComponent(report[1]!)} AND status <> 'dismissed'
        RETURNING listing_group`;
      if (!rows.length) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      return json({ ok: true }, request, noStore);
    }

    const moderation = /^\/api\/admin\/moderation\/([^/]+)\/(approve|reject)$/.exec(url.pathname);
    if (moderation) {
      // The admin key can ride in ?key=, which a cross-site form could carry
      // too — so the moderation POSTs take the same Origin check as the
      // cookie-authenticated routes.
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      const id = decodeURIComponent(moderation[1]!);
      const ok = await adminSetStatus(id, moderation[2] === "approve" ? "live" : "rejected");
      if (!ok) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      return json({ ok: true }, request, noStore);
    }
    return json({ error: t(lang, "notFound") }, request, noStore, 404);
  }

  // Auth polices its own methods — logout is a POST, the rest are GET
  // navigations — so the block sits above the global guard.
  if (url.pathname.startsWith("/auth/")) {
    for (const provider of ["google", "facebook"] as const) {
      if (url.pathname === `/auth/${provider}/start` || url.pathname === `/auth/${provider}/callback`) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET" }, 405);
        }
        return url.pathname.endsWith("/start")
          ? authStart(provider, request, url, origin)
          : authCallback(provider, request, url, origin);
      }
    }
    if (url.pathname === "/auth/logout") {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      return logout(request, origin);
    }
    return json({ error: t(lang, "notFound") }, request, noStore, 404);
  }

  // Also above the global guard: every credential route is a POST.
  if (url.pathname.startsWith("/api/auth/")) return credentialApi(url, request, origin);

  // Above the same-origin guard too, and for a stronger reason: Stripe is not
  // this origin, and the signature on the raw body is the authentication.
  if (url.pathname === "/api/stripe/webhook") return stripeWebhook(request, lang);

  if (url.pathname === "/api/abonnement" || url.pathname.startsWith("/api/abonnement/")) {
    return subscriptionApi(url, request, origin, lang);
  }

  if (url.pathname === "/api/me" || url.pathname.startsWith("/api/me/")) {
    if (url.pathname === "/api/me") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      const user = await currentUser(request);
      // A signed-in visitor is answered in their own language from here on; an
      // unset lang keeps the Accept-Language answer.
      if (user?.lang) lang = user.lang;
      if (!user) return json({ user: null }, request, noStore);
      return json(await mePayload(user), request, noStore);
    }

    if (
      url.pathname === "/api/me/role" ||
      url.pathname === "/api/me/lang" ||
      url.pathname === "/api/me/email" ||
      url.pathname === "/api/me/password"
    ) {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      const { user } = auth;
      lang = auth.lang;
      const body = await jsonBody(request);
      if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);

      if (url.pathname === "/api/me/role") {
        const role = body.role;
        if (role !== "lejer" && role !== "udlejer") {
          return json({ error: t(lang, "badRole") }, request, noStore, 422);
        }
        await sql`UPDATE users SET role = ${role} WHERE id = ${user.id}`;
        return json(await mePayload({ ...user, role }), request, noStore);
      }

      // The language lives on the row and not in localStorage because the
      // SERVER writes in it too — the theme can stay in the browser, a mail
      // cannot read one. Same allowlist stance as the role above: an unknown
      // value is 422, never a stored token nothing can read back.
      if (url.pathname === "/api/me/lang") {
        const chosen = body.lang;
        if (chosen !== "da" && chosen !== "en") {
          return json({ error: t(lang, "badLang") }, request, noStore, 422);
        }
        await sql`UPDATE users SET lang = ${chosen} WHERE id = ${user.id}`;
        lang = chosen;
        return json(await mePayload({ ...user, lang: chosen }), request, noStore);
      }

      if (url.pathname === "/api/me/password") {
        const password = typeof body.password === "string" ? body.password : "";
        if (weakPassword(password)) {
          return json(
            { error: t(lang, "passwordTooShort", { n: MIN_PASSWORD }) },
            request, noStore, 422,
          );
        }
        const [row] = await sql<Array<{ password_hash: string | null }>>`
          SELECT password_hash FROM users WHERE id = ${user.id}`;
        // Only an account that already has one must prove the old password; for
        // a Google-only account this row IS the "add a password" action, and the
        // live session is the proof.
        if (row?.password_hash) {
          const current = typeof body.current === "string" ? body.current : "";
          if (!(await verifyPassword(current, row.password_hash))) {
            return json(
              { error: t(lang, "wrongCurrentPassword") },
              request, noStore, 403,
            );
          }
        }
        await sql`UPDATE users SET password_hash = ${await hashPassword(password)} WHERE id = ${user.id}`;
        // An outstanding reset link would otherwise let whoever asked for it
        // undo this change within the hour.
        await sql`DELETE FROM email_tokens WHERE user_id = ${user.id} AND purpose = 'reset'`;
        // Logs every other device out — including this one, so a fresh cookie
        // rides back on the response.
        await endAllSessions(user.id);
        return json({ ok: true }, request, {
          "cache-control": "no-store",
          "set-cookie": await startSession(user.id, request),
        });
      }

      const email = typeof body.email === "string" ? body.email.trim() : "";
      if (!looksLikeEmail(email)) {
        return json({ error: t(lang, "notAnEmail") }, request, noStore, 422);
      }
      const failure = await mailToken(lang, "verify", user.id, email, 24 * 60, (token) => {
        const link = `${origin}/konto/bekraeft?token=${encodeURIComponent(token)}`;
        return {
          subject: t(lang, "verifyMailSubject"),
          // The name goes in RAW: mailPage escapes every field it is handed, so
          // escaping here would print the entities.
          html: mailPage({
            lang,
            subject: t(lang, "verifyMailSubject"),
            greeting: t(lang, "verifyMailHello", { name: user.name ? ` ${user.name}` : "" }),
            lede: t(lang, "verifyMailAsk"),
            cta: { href: link, label: t(lang, "verifyMailCta") },
            footer: t(lang, "verifyMailFooter"),
          }),
          text:
            `${t(lang, "verifyMailAsk")}\n\n` +
            `${t(lang, "verifyMailCta")}: ${link}\n\n` +
            `${t(lang, "verifyMailFooter")}\n`,
        };
      });
      // The 429 texts name the cooldown, so they are answered verbatim.
      if (failure) return json({ error: failure.error }, request, noStore, failure.status);
      return json({ ok: true }, request, noStore);
    }

    return json({ error: t(lang, "notFound") }, request, noStore, 404);
  }

  // Gemte søgninger (agents-tabellen). Login required everywhere; ownership is the only authorization
  // — no role checks, a "lejer" label grants nothing.
  if (url.pathname === "/api/agents" || url.pathname.startsWith("/api/agents/")) {
    if (url.pathname === "/api/agents") {
      const listing = request.method === "GET" || request.method === "HEAD";
      if (!listing && request.method !== "POST") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD, POST" }, 405);
      }
      if (!listing && !sameOrigin(request, origin)) {
        return json({ error: t(lang, "badRequest") }, request, noStore, 403);
      }
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      const { user } = auth;
      lang = auth.lang;

      // The draft name the save form opens on. It exists so the browser never
      // has to spell a name itself: uniqueAgentName() is the one naming rule,
      // and a second copy of it in public/index.html is the drift criteriaChips
      // has already cost that page once. The filters ride as ordinary
      // parameters beside suggest, so canonicalAgentQuery validates them with
      // the same allowlist a POST goes through, and an unknown key is refused
      // here rather than surfacing at save time.
      if (listing && url.searchParams.has("suggest")) {
        const params = new URLSearchParams(url.search);
        params.delete("suggest");
        const canonical = canonicalAgentQuery(params.toString(), request, lang);
        if (canonical instanceof Response) return canonical;
        const mine = await sql<Array<{ name: string; query: string }>>`
          SELECT name, query FROM agents WHERE user_id = ${user.id}`;
        const taken = new Set(mine.map((row) => displayAgentName(row.name, row.query)));
        return json({ name: uniqueAgentName(canonical.filters, taken) }, request, noStore);
      }

      if (listing) {
        const rows = await sql<AgentRow[]>`
          SELECT id, name, query, active, created_at, last_run_at
          FROM agents WHERE user_id = ${user.id} ORDER BY created_at`;
        return json({ agents: rows.map(agentPayload) }, request, noStore);
      }

      const body = await jsonBody(request);
      if (!body || typeof body.query !== "string") {
        return json({ error: t(lang, "badRequest") }, request, noStore, 400);
      }
      const canonical = canonicalAgentQuery(body.query, request, lang);
      if (canonical instanceof Response) return canonical;
      const { query, filters } = canonical;
      const mine = await sql<Array<{ name: string; query: string }>>`
        SELECT name, query FROM agents WHERE user_id = ${user.id}`;
      if (mine.length >= AGENT_CAP) {
        return json(
          { error: t(lang, "agentCap", { n: AGENT_CAP }) },
          request, noStore, 409,
        );
      }

      const givenName = typeof body.name === "string" ? body.name.trim() : "";
      // Distinct from what this account already SEES, not from what its rows
      // store: a søgning saved before names got short displays the short one,
      // and a new twin of it must not arrive under the same words.
      const taken = new Set(mine.map((row) => displayAgentName(row.name, row.query)));
      const name = (givenName || uniqueAgentName(filters, taken)).slice(0, 120);
      // A search saved with the mail tick off is stored inactive — the same
      // paused state the toggle on /konto sets, so there is one flag and one
      // list. Absent means on: that is what every caller before it sent.
      const active = body.notify !== false;
      if (active && !(await mailAllowed(user.id))) return needsSubscription(request, lang);

      const id = newId("a");
      // Everything matching today counts as already seen: the first digest must
      // only carry what arrives after the agent existed. The seed SELECT runs
      // before the transaction (the shared pool), and both inserts commit
      // together: an agent committed without its seed would mail the whole
      // backlog as "nye boliger" — and the user, shown an error, would create
      // a duplicate on top.
      const groups = await matchingIds({ ...filters, includeExpired: false });
      const agent = await sql.begin(async (tx) => {
        const [row] = await tx<AgentRow[]>`
          INSERT INTO agents (id, user_id, name, query, active, unsubscribe_token)
          VALUES (${id}, ${user.id}, ${name}, ${query}, ${active}, ${randomToken()})
          RETURNING id, name, query, active, created_at, last_run_at`;
        await seedNotified(tx, id, groups);
        return row!;
      });
      return json({ agent: agentPayload(agent) }, request, noStore, 201);
    }

    const action = /^\/api\/agents\/([^/]+)\/(toggle|delete|update)$/.exec(url.pathname);
    if (action) {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      const { user } = auth;
      lang = auth.lang;

      // The one ownership lookup every branch shares. A foreign id gets the
      // same 404 as a missing one — a 403 would leak that it exists.
      const id = decodeURIComponent(action[1]!);
      const [owned] = await sql<Array<{ id: string; name: string; query: string; active: boolean }>>`
        SELECT id, name, query, active FROM agents WHERE id = ${id} AND user_id = ${user.id}`;
      if (!owned) return json({ error: t(lang, "notFound") }, request, noStore, 404);

      /**
       * Rename, re-filter, or both. Deliberately NOT capped: AGENT_CAP counts how
       * many searches exist, and re-checking it here would refuse the fifth
       * search its own edit. Every other rule the create path enforces is
       * enforced here too, in the same order and by the same helpers, so a
       * stored query can never mean one thing when created and another when
       * edited.
       */
      if (action[2] === "update") {
        const body = await jsonBody(request);
        if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);

        let query = owned.query;
        let filters: Filters | null = null;
        // An absent query means "only the name/mail changed" — the stored
        // criteria stay exactly as they were, seed and all.
        if (typeof body.query === "string") {
          const canonical = canonicalAgentQuery(body.query, request, lang);
          if (canonical instanceof Response) return canonical;
          query = canonical.query;
          filters = canonical.filters;
        }

        const givenName = typeof body.name === "string" ? body.name.trim() : "";
        const name = (givenName || owned.name).slice(0, 120);
        const active = typeof body.notify === "boolean" ? body.notify : undefined;
        // Only the OFF → ON edge is gated: a lapsed subscriber renaming a
        // søgning whose bell is still on sends notify: true unchanged.
        if (active === true && !owned.active && !(await mailAllowed(user.id))) {
          return needsSubscription(request, lang);
        }

        // A widened query matches listings the agent has never mailed, and the
        // next digest would post the whole backlog as "nye boliger". Everything
        // matching the NEW query today is therefore marked seen — the same seed
        // the create path lays down, for the same reason. Read outside the
        // transaction, exactly as creation does.
        const groups = filters && query !== owned.query
          ? await matchingIds({ ...filters, includeExpired: false })
          : [];

        const agent = await sql.begin(async (tx) => {
          const [row] = await tx<AgentRow[]>`
            UPDATE agents SET name = ${name}, query = ${query},
                              active = ${active ?? sql`active`}
            WHERE id = ${id}
            RETURNING id, name, query, active, created_at, last_run_at`;
          await seedNotified(tx, id, groups);
          return row!;
        });
        return json({ agent: agentPayload(agent) }, request, noStore);
      }

      if (action[2] === "toggle") {
        if (!owned.active && !(await mailAllowed(user.id))) return needsSubscription(request, lang);
        const [agent] = await sql<AgentRow[]>`
          UPDATE agents SET active = NOT active WHERE id = ${id}
          RETURNING id, name, query, active, created_at, last_run_at`;
        return json({ agent: agentPayload(agent!) }, request, noStore);
      }
      // agent_notified rows cascade with the agent.
      await sql`DELETE FROM agents WHERE id = ${id}`;
      return json({ ok: true }, request, noStore);
    }

    return json({ error: t(lang, "notFound") }, request, noStore, 404);
  }

  // Udlejer-opslag. Login required everywhere, ownership is the only
  // authorization. The moderation state machine (design §5, authoritative):
  //
  //   create:  INSERT user_listings status='flagged', spam_verdict=null (in the tx)
  //            → post-commit LLM check: ok → UPDATE SET status='live'
  //              WHERE listing_group=$1 AND status='flagged' AND spam_verdict IS NULL
  //              (guard: an admin acting in the window wins);
  //            not ok / LLM error (10 s timeout) → stays 'flagged', verdict stored
  //            ('Automatisk kontrol utilgængelig' on error), admin alert mail.
  //   edit:    allowed for owner in any status. Re-runs LLM check.
  //              from 'live':    ok → 'live'; not ok → 'flagged' (+ admin alert).
  //              from 'flagged'/'rejected'/'deactivated': store verdict, status
  //              UNCHANGED — an edit never raises visibility; only admin approve
  //              or owner activate can.
  //   owner:   'live' → 'deactivated'; 'deactivated' → 'live'. NOTHING else —
  //            never out of 'flagged' (pending admin) or 'rejected' (admin said
  //            no; edits land back in the queue only via admin approve).
  //   admin:   approve → 'live'; reject → 'rejected'; from any status.
  //
  // Every one of these UPDATEs sets updated_at = now() (the ETag basis).
  if (url.pathname === "/api/mine" || url.pathname.startsWith("/api/mine/")) {
    if (url.pathname === "/api/mine") {
      const listing = request.method === "GET" || request.method === "HEAD";
      if (!listing && request.method !== "POST") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD, POST" }, 405);
      }
      if (!listing && !sameOrigin(request, origin)) {
        return json({ error: t(lang, "badRequest") }, request, noStore, 403);
      }
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      const { user } = auth;
      lang = auth.lang;

      if (listing) {
        // The thread count rides along so /konto?lejemaal=1 can put "3 beskeder"
        // on the row without a second round trip per listing.
        const [listings, threads] = await Promise.all([
          listOwnListings(user.id),
          listingThreadCounts(user.id),
        ]);
        return json(
          {
            listings: listings.map((l) => ({
              ...(l as Record<string, unknown>),
              threads: threads[String((l as { id?: unknown }).id ?? "")] ?? 0,
            })),
          },
          request,
          noStore,
        );
      }

      // Create. The size gate comes before the body is touched.
      const form = await readMultipart(request, lang);
      if (form instanceof Response) return form;
      const payloadPart = form.get("payload");
      let payload: Record<string, unknown> | null = null;
      try {
        const text = typeof payloadPart === "string" ? payloadPart : await payloadPart?.text();
        const parsed: unknown = text == null ? null : JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        // Falls through to the 400 below.
      }
      if (!payload) return json({ error: t(lang, "badRequest") }, request, noStore, 400);

      // Photos are fully validated before the create transaction, so a seventh
      // file or a fake JPEG never leaves an orphaned post behind.
      const photos = await readPhotoParts(form, lang);
      if ("error" in photos) return json({ error: photos.error }, request, noStore, 422);

      const created = await createManualListing(user, payload);
      if (created.kind === "invalid") return json({ errors: created.errors }, request, noStore, 422);
      if (created.kind === "cap") {
        return json({ error: t(lang, "listingCap", { n: MANUAL_CAP }) }, request, noStore, 409);
      }

      await storeUploadedImages(created.id, photos.images);
      const status = await moderateCreated(created.id, created.title, created.description);
      return json({ id: created.id, status }, request, noStore, 201);
    }

    // Free text -> a filled-in form. One model call per press, so the brake IS
    // the cost control; keyed on the account and never the IP — Cloudflare
    // appends to X-Forwarded-For and the Railway origin answers with Cloudflare
    // out of the path, so an IP key is one an attacker re-picks per request
    // (the same rule as the login brake). Nothing is written to the database
    // here and nothing is logged to extraction_failures: the form works without
    // this button, which is what makes failing cheap.
    if (url.pathname === "/api/mine/udkast") {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      lang = auth.lang;
      const body = await jsonBody(request);
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text) return json({ error: t(lang, "badRequest") }, request, noStore, 400);
      // The same lid the beskrivelse carries: a text this route reads is one
      // the listing could hold.
      if (text.length > DESCRIPTION_MAX) {
        return json({ error: t(lang, "draftTooLong", { n: DESCRIPTION_MAX }) }, request, noStore, 422);
      }
      // ponytail: the endpoint-wide cap lets one flooder mute the button for an
      // hour. Both are evaluated, so neither miss goes uncounted.
      const repeated = tooManyAttempts(`udkast:${auth.user.id}`, 10, 60 * 60_000);
      const flooded = tooManyAttempts("udkast", 200, 60 * 60_000);
      if (repeated || flooded) {
        return json({ error: t(lang, "tooManyAttempts") }, request, noStore, 429);
      }
      const draft = await draftFromText(text);
      // A provider timeout and an unreadable text get the same answer.
      if (!draft) return json({ error: t(lang, "draftFailed") }, request, noStore, 503);
      return json({ listing: draft }, request, noStore);
    }

    const mine = /^\/api\/mine\/([^/]+)(?:\/(update|images|status|renew|delete))?$/.exec(url.pathname);
    if (!mine) return json({ error: t(lang, "notFound") }, request, noStore, 404);
    const id = decodeURIComponent(mine[1]!);
    const action = mine[2];

    if (!action) {
      // The owner-preview channel: full detail incl. moderation status,
      // no-store. /api/listing/:id stays strictly public and cacheable.
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      const { user } = auth;
      lang = auth.lang;
      const owned = await ownListing(id, user.id);
      if (!owned) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      const detail = await ownerListingById(id);
      if (!detail) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      return json(detail, request, noStore);
    }

    const guard = postGuard(request, origin, lang);

    if (guard) return guard;
    const auth = await requireUser(request, lang);
    if (auth instanceof Response) return auth;
    const { user } = auth;
    lang = auth.lang;
    // The one ownership lookup every branch shares. A foreign id gets the
    // same 404 as a missing one — a 403 would leak that it exists.
    const owned = await ownListing(id, user.id);
    if (!owned) return json({ error: t(lang, "notFound") }, request, noStore, 404);

    if (action === "update") {
      const body = await jsonBody(request);
      if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);
      const updated = await updateManualListing(id, body);
      if (updated.kind === "invalid") return json({ errors: updated.errors }, request, noStore, 422);
      const status = await moderateEdited(id, owned.status, updated.title, updated.description);
      return json({ id, status }, request, noStore);
    }

    if (action === "images") {
      const form = await readMultipart(request, lang);
      if (form instanceof Response) return form;
      const photos = await readPhotoParts(form, lang);
      if ("error" in photos) return json({ error: photos.error }, request, noStore, 422);
      // Replaces this post's rows only; the bucket objects stay — they are
      // content-addressed and may be shared with other posts' rows. Status is
      // untouched: photos never pass the LLM (the documented moderation gap),
      // and since the admin page's recent list was removed nothing looks at
      // them either.
      // Store first, prune after: deleting the old rows before the new writes
      // land would turn an S3 hiccup into a silently photo-less listing.
      const stored = await storeUploadedImages(id, photos.images);
      if (stored.some((s) => s.outcome === "failed")) {
        return json({ error: t(lang, "imagesSaveFailed") }, request, noStore, 502);
      }
      const hashes = stored.map((s) => s.hash);
      for (const [position, s] of stored.entries()) {
        // Re-uploaded bytes keep their old row; give it the new slot so the
        // display order follows the upload order.
        await sql`UPDATE images SET position = ${position} WHERE hash = ${s.hash} AND legacy_id = ${id}`;
      }
      await sql`
        DELETE FROM images WHERE legacy_id = ${id}
        AND hash NOT IN (SELECT value FROM jsonb_array_elements_text(${hashes}::jsonb))`;
      const [kept] = await sql<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM images WHERE legacy_id = ${id}`;
      return json({ ok: true, images: kept?.n ?? 0 }, request, noStore);
    }

    if (action === "status") {
      const body = await jsonBody(request);
      if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);
      const next =
        body.status === "live" ? ("live" as const) : body.status === "deactivated" ? ("deactivated" as const) : null;
      if (!next) {
        return json({ error: t(lang, "badStatus") }, request, noStore, 422);
      }
      const ok = await setOwnStatus(id, owned.status, next);
      if (!ok) {
        const why =
          owned.status === "flagged"
            ? t(lang, "listingFlaggedLocked")
            : owned.status === "rejected"
              ? t(lang, "listingRejectedLocked")
              : t(lang, "listingSameStatus");
        return json({ error: why }, request, noStore, 409);
      }
      return json({ id, status: next }, request, noStore);
    }

    if (action === "delete") {
      const ok = await deleteOwnListing(id, user.id);
      if (!ok) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      return json({ ok: true }, request, noStore);
    }

    // renew
    await renewListing(id);
    return json({ ok: true }, request, noStore);
  }

  /**
   * Beskeder. Five routes, all behind requireUser, all noStore.
   *
   * Access is written into the WHERE of every statement in src/messages.ts —
   * `owner_id = me OR tenant_id = me` — and never checked after a row is in
   * hand. A thread id belonging to someone else answers 404, like a foreign
   * listing id under /api/mine: a 403 would confirm the thread exists.
   *
   * Whether a lejemål can be written to at all is decided in ONE place,
   * startConversation(); nothing here re-implements that gate.
   */
  if (url.pathname === "/api/beskeder" || url.pathname.startsWith("/api/beskeder/")) {
    const listing = request.method === "GET" || request.method === "HEAD";
    if (url.pathname === "/api/beskeder" && listing) {
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      return json({ conversations: await listConversations(auth.user.id) }, request, noStore);
    }

    // Start a thread, or write into the one that already exists.
    if (url.pathname === "/api/beskeder") {
      const guard = postGuard(request, origin, lang);
      if (guard) return guard;
      const auth = await requireUser(request, lang);
      if (auth instanceof Response) return auth;
      lang = auth.lang;

      const body = await jsonBody(request);
      const listingId = typeof body?.listingId === "string" ? body.listingId : "";
      const text = typeof body?.body === "string" ? body.body : "";
      if (!listingId) return json({ error: t(lang, "badRequest") }, request, noStore, 400);

      const started = await startConversation(listingId, auth.user.id, text, origin);
      switch (started.kind) {
        case "started":
          return json({ id: started.id }, request, noStore, 201);
        case "own":
          return json({ error: t(lang, "msgOwnListing") }, request, noStore, 409);
        case "cap":
          return json({ error: t(lang, "msgThreadCap") }, request, noStore, 429);
        case "empty":
          return json({ error: t(lang, "msgEmpty") }, request, noStore, 422);
        case "too_long":
          return json({ error: t(lang, "msgTooLong", { n: String(BODY_MAX) }) }, request, noStore, 422);
        default:
          return json({ error: t(lang, "msgClosed") }, request, noStore, 409);
      }
    }

    const id = decodeURIComponent(url.pathname.slice("/api/beskeder/".length));
    if (!id || id.includes("/")) return json({ error: t(lang, "notFound") }, request, noStore, 404);

    const auth = await requireUser(request, lang);
    if (auth instanceof Response) return auth;
    lang = auth.lang;

    if (listing) {
      // ?efter= is the poll: the same read with a tighter lower bound, so the
      // usual answer is an empty array and a moved read stamp.
      const after = url.searchParams.get("efter");
      const thread = await readThread(id, auth.user.id, after && !Number.isNaN(Date.parse(after)) ? after : null);
      if (!thread) return json({ error: t(lang, "notFound") }, request, noStore, 404);
      return json(thread, request, noStore);
    }

    const guard = postGuard(request, origin, lang);
    if (guard) return guard;
    const body = await jsonBody(request);
    const sent = await sendMessage(id, auth.user.id, typeof body?.body === "string" ? body.body : "", origin);
    switch (sent.kind) {
      case "sent":
        return json({ message: sent.message }, request, noStore, 201);
      case "empty":
        return json({ error: t(lang, "msgEmpty") }, request, noStore, 422);
      case "too_long":
        return json({ error: t(lang, "msgTooLong", { n: String(BODY_MAX) }) }, request, noStore, 422);
      default:
        return json({ error: t(lang, "notFound") }, request, noStore, 404);
    }
  }

  // Unsubscribe. Authenticated by the token alone and deliberately EXEMPT from
  // the Origin check: RFC 8058 One-Click POSTs arrive from mail providers with
  // a foreign or absent Origin. The GET has no side effect — mail scanners
  // prefetch every link, and a click they can trigger must not deactivate.
  if (url.pathname === "/agent/afmeld") {
    if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
      return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD, POST" }, 405);
    }
    const token = url.searchParams.get("token") ?? "";
    const rows = token
      ? await sql<Array<{ id: string; name: string; query: string; active: boolean; lang: Lang | null }>>`
          SELECT a.id, a.name, a.query, a.active, u.lang
          FROM agents a JOIN users u ON u.id = a.user_id
          WHERE a.unsubscribe_token = ${token}`
      : [];
    const agent = rows[0];
    // This page is only ever reached from a digest, and that digest was written
    // in the owner's language — so the confirmation answers in the same one
    // rather than in whatever the mail client's browser happens to send. That
    // is also why the head carries the theme script but not the ?lang= one the
    // static pages run: the language is already settled here.
    if (agent?.lang) lang = agent.lang;

    // 24x24, 1.9 stroke, round joins, no fill — the site's own set, lifted from
    // public/index.html. The bookmark is the one filled glyph, because filled
    // means saved there and this card is about a saved search.
    const GLYPH = {
      mailOff:
        `<path d="M18 9a6 6 0 0 0-9.3-5"/><path d="M6 9c0 6-2.5 7-2.5 7h13"/>` +
        `<path d="M10.3 20a2 2 0 0 0 3.4 0"/><path d="m3 3 18 18"/>`,
      mailOn:
        `<path d="M18 9a6 6 0 0 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z"/>` +
        `<path d="M10.3 20a2 2 0 0 0 3.4 0"/>`,
      undo: `<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 4v5h-5"/>`,
      info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.8h.01"/>`,
    };
    const svg = (paths: string) =>
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ` +
      `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;

    /**
     * The chrome is the site's header over one narrow column. The CSS is
     * page-local rather than in tokens.css for the same reason privatliv.html's
     * is: a token file every page links costs a ?v= bump on all of them, and
     * this page is read once, from a mail client's browser.
     */
    const page = (status: number, glyph: string, title: string, lead: string, rest: string) =>
      new Response(
        `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
          `<meta name="viewport" content="width=device-width, initial-scale=1">` +
          `<meta name="color-scheme" content="light dark">` +
          `<title>${escapeHtml(title)} — boligher</title>` +
          `<link rel="icon" href="/logo.svg?v=hus1" type="image/svg+xml">` +
          `<script>try{const t=localStorage.getItem("boligher-theme");if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}catch{}</script>` +
          `<link rel="stylesheet" href="/tokens.css?v=kbhgroen5">` +
          `<style>` +
          `.site-header{display:flex;align-items:center;gap:10px 12px;flex-wrap:wrap;` +
          `padding:12px clamp(16px,3vw,28px);background:var(--panel);border-bottom:1px solid var(--line)}` +
          `.wordmark{display:flex;align-items:center;gap:7px;padding:4px 2px;color:inherit;` +
          `text-decoration:none;font-size:19px;line-height:1;font-weight:600;letter-spacing:-0.025em}` +
          `.wordmark .mark{flex:none;width:24px;height:24px}` +
          `.wordmark i{color:var(--accent);font-style:normal}` +
          `main{display:flex;flex-direction:column;align-items:center;gap:18px;` +
          `max-width:430px;margin:0 auto;padding:40px 20px 48px}` +
          `.glyph{display:flex;align-items:center;justify-content:center;flex:none;width:66px;height:66px;` +
          `border-radius:var(--radius-pill);background:var(--line);color:var(--muted)}` +
          `.glyph svg{width:32px;height:32px}` +
          `.head{display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center}` +
          `.head h1{margin:0;font-size:21px;font-weight:600;letter-spacing:-0.015em;line-height:1.25}` +
          `.head p{margin:0;font-size:14px;line-height:1.55;color:var(--muted);text-wrap:pretty}` +
          `.head strong{color:var(--ink)}` +
          `.head a{color:var(--accent)}` +
          `.card{display:flex;flex-direction:column;gap:8px;width:100%;padding:15px 16px;` +
          `border:1px solid var(--line);border-radius:var(--radius);background:var(--panel)}` +
          `.card h2{display:flex;align-items:center;gap:9px;margin:0;font-size:14px;font-weight:600}` +
          `.card h2 svg{flex:none;width:18px;height:18px;color:var(--accent)}` +
          `.card p{margin:0;font-size:12px;line-height:1.5;color:var(--muted)}` +
          `.actions{display:flex;flex-direction:column;gap:9px;width:100%}` +
          `.actions form{display:flex;margin:0}` +
          // 48px, pill, and the filled one ends the round — the same pair the
          // sheets and /konto use.
          `.act{display:flex;flex:1 1 auto;align-items:center;justify-content:center;gap:8px;` +
          `min-height:48px;padding:0 18px;border:1px solid var(--line-strong);border-radius:var(--radius-pill);` +
          `background:var(--panel);color:var(--ink);font:inherit;font-size:15px;font-weight:600;` +
          `text-decoration:none;cursor:pointer;text-align:center}` +
          `.act svg{flex:none;width:17px;height:17px}` +
          `.act:hover{border-color:var(--accent);color:var(--accent)}` +
          `.act.primary{background:var(--accent);border-color:var(--accent);color:var(--panel)}` +
          `.act.primary:hover{filter:brightness(1.08);color:var(--panel)}` +
          `.textlink{display:flex;align-items:center;min-height:44px;font-size:13px;font-weight:600;` +
          `color:var(--accent);text-underline-offset:3px}` +
          `.info{display:flex;gap:10px;width:100%;padding:13px 14px;border:1px solid var(--line);` +
          `border-radius:var(--radius);background:var(--panel)}` +
          `.info svg{flex:none;width:17px;height:17px;margin-top:2px;color:var(--faint)}` +
          `.info p{margin:0;font-size:12px;line-height:1.5;color:var(--muted)}` +
          `</style></head><body>` +
          // The same shell konto.html and opslag.html carry: the wordmark is a
          // plain link here, not the h1, so the page's own answer takes it.
          `<header class="site-header"><a class="wordmark" href="/">` +
          `<svg class="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">` +
          `<path d="M16 3.5 4.5 12.4v14.3a1.8 1.8 0 0 0 1.8 1.8h19.4a1.8 1.8 0 0 0 1.8-1.8V12.4Z" ` +
          `stroke="var(--accent)" stroke-width="2.3" stroke-linejoin="round"/>` +
          `<circle cx="16" cy="17.6" r="3.2" fill="var(--accent)"/>` +
          `</svg><span class="wm-text"><i>bo</i>lig<i>her</i></span></a></header>` +
          `<main><div class="glyph">${svg(glyph)}</div>` +
          `<div class="head"><h1>${escapeHtml(title)}</h1><p>${lead}</p></div>${rest}</main>` +
          `</body></html>`,
        { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
      );

    if (!agent) {
      // The one link in the sentence, so the account page keeps its own name in
      // both languages instead of "Min konto" surviving inside an English line.
      const accountLink = `<a href="/konto">${t(lang, "myAccount")}</a>`;
      // 200 on POST so a One-Click provider retrying a deleted agent's token
      // gets a terminal answer instead of hammering the endpoint.
      return page(
        request.method === "POST" ? 200 : 404,
        GLYPH.mailOff,
        t(lang, "unsubGoneTitle"),
        t(lang, "unsubGone", { account: accountLink }),
        `<div class="actions"><a class="act primary" href="/">${escapeHtml(t(lang, "toFrontPage"))}</a></div>`,
      );
    }

    const name = escapeHtml(agent.name);
    const action = `/agent/afmeld?token=${escapeHtml(encodeURIComponent(token))}`;
    const manage = `<a class="textlink" href="/konto">${escapeHtml(t(lang, "unsubManage"))}</a>`;
    const seeListings =
      `<a class="act primary" href="/?${escapeHtml(agent.query)}">${escapeHtml(t(lang, "unsubSeeListings"))}</a>`;
    const noLogin =
      `<div class="info">${svg(GLYPH.info)}<p>${escapeHtml(t(lang, "unsubNoLogin"))}</p></div>`;

    if (request.method === "POST") {
      // Re-arming is the same POST with a flag rather than a second route: the
      // token is what authenticates either direction, and turning a mail back
      // on is the one state change a stranger holding the link cannot use for
      // anything. It is deliberately not on the GET — a mail scanner's prefetch
      // must not undo an unsubscribe it just triggered.
      const on = url.searchParams.get("handling") === "til";
      await sql`UPDATE agents SET active = ${on} WHERE id = ${agent.id}`;
      if (on) {
        return page(
          200,
          GLYPH.mailOn,
          t(lang, "unsubOnTitle"),
          t(lang, "unsubOnLead", { name: `<strong>${name}</strong>` }),
          `<div class="actions">` +
            `<form method="post" action="${action}">` +
            `<button class="act" type="submit">${svg(GLYPH.mailOff)}${escapeHtml(t(lang, "unsubButton"))}</button>` +
            `</form>${seeListings}</div>${manage}${noLogin}`,
        );
      }
    }

    // Already off — whether this request turned it off or an earlier one did.
    // A GET landing here is a link pressed twice, and asking again would offer
    // to do what is already done.
    if (request.method === "POST" || !agent.active) {
      return page(
        200,
        GLYPH.mailOff,
        t(lang, "unsubDoneTitle"),
        t(lang, "unsubDoneLead", { name: `<strong>${name}</strong>` }),
        `<div class="card"><h2>` +
          `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">` +
          `<path d="M19 21V5a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v16l7-4Z"/></svg>` +
          `${escapeHtml(t(lang, "unsubKeptTitle"))}</h2>` +
          `<p>${escapeHtml(t(lang, "unsubKeptBody"))}</p></div>` +
          `<div class="actions">` +
          `<form method="post" action="${action}&amp;handling=til">` +
          `<button class="act" type="submit">${svg(GLYPH.undo)}${escapeHtml(t(lang, "unsubUndo"))}</button>` +
          `</form>${seeListings}</div>${manage}${noLogin}`,
      );
    }

    return page(
      200,
      GLYPH.mailOff,
      t(lang, "unsubAskTitle"),
      t(lang, "unsubAsk", { name: `<strong>${name}</strong>` }),
      `<div class="actions"><form method="post" action="${action}">` +
        `<button class="act primary" type="submit">${escapeHtml(t(lang, "unsubButton"))}</button>` +
        `</form></div>${manage}${noLogin}`,
    );
  }

  // The groups behind the site, and the suggestion box on the same page. Above
  // the global guard because the suggestion is a POST.
  if (url.pathname === "/api/grupper" || url.pathname === "/api/grupper/forslag") {
    if (url.pathname === "/api/grupper") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
      }
      // Rendered from the config rather than from a copy in the HTML: the URL
      // is the group's identity everywhere else, so a list that can drift away
      // from GROUP_URLS would be a page that lies about what the site reads.
      // The count is the same pool /api/facets calls totals.visible, so the page
      // can say what a group is carrying right now and not what it ever carried;
      // a group with nothing visible answers 0 rather than dropping the key.
      // That is also why the cache window is /api/facets' 300s and no longer an
      // hour: the tile and the rows are one pool counted twice, and an hour of
      // ingest between them would show the page disagreeing with itself.
      const listingCounts = await groupListingCounts();
      return json(
        {
          groups: GROUP_URLS.map((groupUrl) => ({
            url: groupUrl,
            name: nameFor(groupUrl),
            listings: listingCounts[groupUrl] ?? 0,
          })),
        },
        request,
        { "cache-control": "public, max-age=300" },
      );
    }

    const guard = postGuard(request, origin, lang);

    if (guard) return guard;
    const body = await jsonBody(request);
    if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);
    const suggested = facebookGroupUrl(typeof body.url === "string" ? body.url : "");
    if (!suggested) {
      return json({ error: t(lang, "notAGroupLink") }, request, noStore, 422);
    }
    const note = (typeof body.note === "string" ? body.note : "").trim().slice(0, 500);
    // Never keyed on the IP — Cloudflare appends to X-Forwarded-For and the
    // Railway origin can be reached with Cloudflare out of the path, so an IP
    // key is one the sender re-picks per request (same rule as the login
    // brake). The group URL is what a duplicate flood repeats; the second,
    // endpoint-wide counter is what bounds the table when the URL is varied
    // instead. Both are evaluated, so neither miss goes uncounted.
    // ponytail: the endpoint-wide cap lets one flooder mute the box for an
    // hour. Key it per account instead if suggesting ever requires a login.
    const repeated = tooManyAttempts(`forslag:${suggested}`, 3, 60 * 60_000);
    const flooded = tooManyAttempts("forslag", 30, 60 * 60_000);
    if (repeated || flooded) {
      return json({ error: t(lang, "tooManySuggestions") }, request, noStore, 429);
    }
    const user = await currentUser(request);
    await sql`
      INSERT INTO group_suggestions (id, url, note, user_id)
      VALUES (${newId("gs")}, ${suggested}, ${note || null}, ${user?.id ?? null})`;
    return json({ ok: true }, request, noStore);
  }

  // The behaviour log's door: pages post here with navigator.sendBeacon. What a
  // body may hold is decided in src/events.ts, and anything it refuses is
  // answered 204 like an accepted one — the page has no use for the verdict.
  // Never keyed on the IP (same rule as the login brake): a size cap per body
  // and one endpoint-wide fuse are what bound the table.
  // ponytail: the fuse is in-process and per container, like every brake here;
  // fine at one web replica.
  if (url.pathname === "/api/e") {
    const guard = postGuard(request, origin, lang);
    if (guard) return guard;
    if (Number(request.headers.get("content-length") ?? 0) > 2048) return new Response(null, { status: 413 });
    if (tooManyAttempts("events", 20_000, 60 * 60_000)) return new Response(null, { status: 429 });
    const body = await jsonBody(request);
    const row = body ? parseEvent(body, request.headers.get("user-agent"), request.headers.get("cf-ipcountry")) : null;
    if (row) {
      await recordEvent(row);
      if (row.name === "consent" && row.props.ans === "yes" && row.viewId && row.visitId) {
        await linkConsentedView(row.viewId, row.visitId, row.visitorId);
      }
    }
    return new Response(null, { status: 204, headers: noStore });
  }

  // Messages from the closing notice in public/lukning.js. Unauthenticated: the
  // question is whether anyone needs the site, account or not. Never keyed on
  // the IP (same rule as the login brake), so one endpoint-wide fuse and a size
  // cap are what bound the table.
  if (url.pathname === "/api/feedback") {
    const guard = postGuard(request, origin, lang);
    if (guard) return guard;
    if (Number(request.headers.get("content-length") ?? 0) > 16_384) {
      return json({ error: t(lang, "requestTooLarge") }, request, noStore, 413);
    }
    const body = await jsonBody(request);
    if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);
    const text = feedbackText(body.text);
    if (!text) return json({ error: t(lang, "emptyFeedback") }, request, noStore, 422);
    if (tooManyAttempts("feedback", 60, 60 * 60_000)) {
      return json({ error: t(lang, "tooMuchFeedback") }, request, noStore, 429);
    }
    await saveFeedback(text, body.lang === "en" ? "en" : "da");
    return json({ ok: true }, request, noStore);
  }

  // A report on a lejemål. The page links to a GitHub issue instead since
  // 2026-12-12; this stays because an admin can only hide a listing that has a
  // report (/api/admin/rapporter/:id/skjul).
  // Unauthenticated on purpose: the person who can see that a room is gone is
  // rarely the person with an account. Above the global guard because it is a
  // POST.
  if (url.pathname === "/api/rapport") {
    const guard = postGuard(request, origin, lang);
    if (guard) return guard;
    const body = await jsonBody(request);
    if (!body) return json({ error: t(lang, "badRequest") }, request, noStore, 400);
    // Length-bounded before it becomes a brake key. The counter is an in-process
    // Map that only sheds entries above 5.000, so an unbounded id lets one
    // unauthenticated sender park a megabyte of key per request: 200 requests
    // carrying a 1 MB id took the web process from 62 to 271 MB, and the map
    // does not start evicting until roughly 5 GB. A legacy_id is a Facebook
    // number or a 17-character manual id, so 64 is room to spare.
    const id = typeof body.id === "string" && body.id.length <= 64 ? body.id : "";
    const reason = typeof body.reason === "string" ? body.reason : "";
    if (!id || !REPORT_REASONS.has(reason)) {
      return json({ error: t(lang, "pickReportReason") }, request, noStore, 422);
    }
    const note = (typeof body.note === "string" ? body.note : "").trim().slice(0, 500);
    // Keyed on the listing and never on the IP — Cloudflare appends to
    // X-Forwarded-For and the Railway origin can be reached with Cloudflare out
    // of the path entirely, so an IP key is one the sender re-picks per request
    // (same rule as the login brake). What it buys: one opslag cannot be spammed
    // into the admin list. What it costs: an attacker can still report many
    // DIFFERENT opslag, one row each, and every one of them shows up as a
    // separate card to dismiss.
    // ponytail: no endpoint-wide fuse, unlike /api/grupper/forslag — add the same
    // second counter if the queue is ever flooded across listings.
    if (tooManyAttempts(`rapport:${id}`, 5, 60 * 60_000)) {
      return json({ error: t(lang, "alreadyReported") }, request, noStore, 429);
    }
    const user = await currentUser(request);
    // The INSERT ... SELECT is the existence check: any copy's id resolves to
    // its cluster, exactly as /api/listing/:id does, and an unknown id writes
    // nothing rather than failing the foreign key with a 500.
    const rows = await sql<Array<{ id: string }>>`
      INSERT INTO listing_reports (id, listing_group, reason, note, user_id)
      SELECT ${newId("lr")}, listing_group, ${reason}, ${note || null}, ${user?.id ?? null}
      FROM posts WHERE legacy_id = ${id} AND listing_group IS NOT NULL
      RETURNING id`;
    if (!rows.length) return json({ error: t(lang, "listingNotFound") }, request, noStore, 404);
    return json({ ok: true }, request, noStore);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: t(lang, "methodNotAllowed") }, request, { allow: "GET, HEAD" }, 405);
  }

  // Admin pages live under /admin/; forbrug is the first and the landing.
  // Shells are public like every static file; the numbers only arrive once
  // the page presents the key.
  if (url.pathname === "/admin" || url.pathname === "/admin/") {
    return Response.redirect(`${origin}/admin/forbrug`, 308);
  }
  // The address the page first shipped on.
  if (url.pathname === "/forbrug") {
    return Response.redirect(`${origin}/admin/forbrug${url.search}`, 308);
  }
  for (const page of ["forbrug", "brugere", "adfaerd", "indhentning", "grupper", "moderation"]) {
    if (url.pathname === `/admin/${page}`) {
      const shell = await serveStatic(`/admin/${page}.html`, "public, max-age=60", request);
      if (shell) return shell;
      return new Response(`public/admin/${page}.html mangler`, { status: 500 });
    }
  }

  // Email verification. Idempotent on purpose: the token is never deleted on
  // use — it expires by time — because mail scanners prefetch links, and the
  // first GET must not burn the click the human makes a second later.
  if (url.pathname === "/konto/bekraeft") {
    const rawToken = url.searchParams.get("token") ?? "";
    const rows = rawToken
      ? await sql<Array<{ user_id: string; email: string }>>`
          SELECT user_id, email FROM email_tokens
          WHERE token_hash = ${sha256Hex(rawToken)} AND purpose IN ('verify', 'signup')
            AND expires_at > now()`
      : [];
    const token = rows[0];
    if (!token) {
      // Unknown or expired token, but the session user is already verified:
      // the scanner got there first, and the human still lands on success.
      const user = await currentUser(request);
      if (user?.lang) lang = user.lang;
      if (user?.emailVerified) return Response.redirect(`${origin}/konto?bekraeftet=1`, 302);
      return htmlPage(lang, t(lang, "verifyLinkBad"), 410);
    }
    const taken = (await sql`
      SELECT 1 FROM users
      WHERE lower(email) = lower(${token.email}) AND email_verified AND id <> ${token.user_id}`) as unknown[];
    if (taken.length > 0) {
      return htmlPage(lang, t(lang, "emailInUse"), 409);
    }
    await sql`UPDATE users SET email = ${token.email}, email_verified = true WHERE id = ${token.user_id}`;
    return Response.redirect(`${origin}/konto?bekraeftet=1`, 302);
  }

  // Account and listing-creation shells. 404, not 500, while the pages are
  // still being built — the routes ship ahead of the HTML.
  // /beskeder is served to everyone, like /opret: the shell is public and the
  // page itself bounces a logged-out visitor to /konto?login=1&next=. Gating
  // the HTML would only move the same redirect one layer down and cost a
  // session lookup on a static file.
  for (const page of ["konto", "opret", "privatliv", "handelsbetingelser", "grupper", "beskeder", "lejekort"]) {
    if (url.pathname === `/${page}`) {
      const shell = await serveStatic(`/${page}.html`, "public, max-age=60", request);
      if (shell) return shell;
      return new Response(`public/${page}.html mangler`, { status: 404 });
    }
  }

  if (url.pathname === "/health") {
    // Railway restarts the container on a red healthcheck, which is the right
    // response to an unreachable database — so this reports the query, not uptime.
    try {
      const [row] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM listings`;
      return json({ ok: true, listings: row?.n ?? 0 }, request, noStore);
    } catch (error) {
      return json({ ok: false, error: describe(error) }, request, noStore, 503);
    }
  }

  if (url.pathname === "/api/listings") {
    const filters = parseFilters(url);
    // Keyed on the parsed filters rather than the raw query string, so reordered
    // parameters and unknown ones don't each get their own cache entry.
    const etag = `"${await cachedDataVersion()}-${shortHash(JSON.stringify(filters))}"`;
    const headers = { etag, "cache-control": "public, max-age=0, must-revalidate" };

    if (matchesEtag(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    const { listings, matchCount } = await queryListings(filters);
    // A way out, but only when there is nothing on screen: the empty state
    // offers "uden dette filter: N lejemål" as a fact rather than a guess, and
    // the ordinary path pays for none of it. Rides the same ETag, because it is
    // a function of the same filters over the same data.
    const relax = matchCount === 0 ? await relaxCounts(filters) : [];
    return json({ filters, listings, matchCount, relax }, request, headers);
  }

  // Rent over time for the same filters the list is showing.
  if (url.pathname === "/api/prices") {
    // Bumped on every change to what priceSeries() returns. The data version
    // moves with the DATA, not with the deploy, so a body cached before
    // `period` existed revalidates to 304 on the same filters and range — and
    // the new statsPanel then reads a field that body does not carry. The whole
    // chart answers "Noget gik galt", and "Prøv igen" replays the same cache.
    const PRICE_SHAPE = 4;
    const filters = parseFilters(url);
    const range = { from: url.searchParams.get("from"), to: url.searchParams.get("to") };
    // The requested range is part of the key, or two periods would share one
    // ETag. Its default half — first opslag until today — cannot go stale
    // silently: current_date is already in the data version's basis.
    const etag = `"${await cachedDataVersion()}-${shortHash(JSON.stringify([filters, range, PRICE_SHAPE]))}"`;
    const headers = { etag, "cache-control": "public, max-age=0, must-revalidate" };

    if (matchesEtag(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    return json(await priceSeries(filters, range), request, headers);
  }

  // The rent map's figures: every shown quarter, area and boligtype at once —
  // a few kB, and the page switches between them without asking again.
  if (url.pathname === "/api/lejekort") {
    // The worker places addresses after everything that moves the data
    // version, so the count of placed ones is part of the key.
    const [placed] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM geocodes WHERE lat IS NOT NULL`;
    const version = `${await cachedDataVersion()}-${placed?.n ?? 0}`;
    const etag = `"${version}-lk2"`;
    const headers = { etag, "cache-control": "public, max-age=0, must-revalidate" };
    if (matchesEtag(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Copenhagen" }).format(new Date());
    return json({ today, ...(await rentMapSource(version)) }, request, headers);
  }

  // One listing, for the detail page. Not scope-filtered — see listingById().
  if (url.pathname.startsWith("/api/listing/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/listing/".length));
    const listing = id ? await listingById(id) : null;
    if (!listing) return json({ error: t(lang, "listingNotFound") }, request, noStore, 404);
    // A manual listing that is no longer live answers a tombstone, so the
    // detail page can say "sandsynligvis udlejet" instead of the generic
    // missing-post line. Still a 404: the listing is not publicly there.
    if ("inactive" in listing) {
      return json({ error: t(lang, "listingInactive"), inactive: true }, request, noStore, 404);
    }
    return json(listing, request, { "cache-control": "public, max-age=60" });
  }

  // The one door out to Facebook, and still the only reader of the address:
  // /api/listing/:id is public and cached, so the address stays out of the page
  // and out of the JSON however open this route is. no-store because the body
  // is a redirect to one listing's post.
  // ponytail: the login gate is switched off (2026-09-09, on request) — a gæst
  // opens the post like anyone else. Turning it back on is this route refusing
  // a session-less request with 302 to /konto?login=1&next=/opslag/:id, plus
  // the logged-out branch in the CTA in public/opslag.html.
  const outbound = /^\/opslag\/([^/]+)\/facebook$/.exec(url.pathname);
  if (outbound) {
    let id = "";
    try {
      id = decodeURIComponent(outbound[1] ?? "");
    } catch {
      // A malformed escape is not an id; the 404 below answers for it.
    }
    const link = id ? await listingLink(id) : null;
    if (!link) return json({ error: t(lang, "listingNotFound") }, request, noStore, 404);
    // The press is logged here rather than by the page, so it counts with or
    // without script. Fire-and-forget: a slow insert must never hold up the
    // way out to Facebook.
    const ua = request.headers.get("user-agent");
    if (!isBot(ua)) {
      // ?b= is the visit number, sent only by a browser whose visitor said yes
      // (public/track.js); without it the press is counted, not linked.
      const visitId = consentedId(url.searchParams.get("b"));
      recordEvent({ name: "facebook", page: "opslag", viewId: null, visitId, visitorId: null, country: null, device: deviceOf(ua), source: null, host: null, props: { id: id.slice(0, 64) } })
        .catch((error) => console.error(`[events] facebook: ${describe(error)}`));
    }
    return new Response(null, { status: 302, headers: { location: link, ...noStore } });
  }

  // The detail page is one static shell — the id in the path is read by its own
  // script — but its og-block is not: a link to a lejemål that unfurls as the
  // front page's title and banner says nothing about the home it points at, in
  // every chat app there is. So the shell's marked block is swapped for this
  // listing's own before it goes out. Only crawlers read it; the page still
  // renders from /api/listing/:id like before, and that lookup is the one this
  // route now repeats.
  if (url.pathname.startsWith("/opslag/")) {
    const file = Bun.file(`${PUBLIC_DIR}/opslag.html`);
    if (!(await file.exists())) return new Response("public/opslag.html mangler", { status: 500 });
    const shell = (await cachedSource("/opslag.html", file)).body;
    let id = "";
    try {
      id = decodeURIComponent(url.pathname.slice("/opslag/".length).replace(/\/+$/, ""));
    } catch {
      // A malformed escape is not an id. The generic tags answer for it.
    }
    const listing = await ogListing(id, listingById);
    // Three listings get the generic card, and each would otherwise be a lie:
    // one that does not exist, an inactive manual listing (the page shows a
    // tombstone), and one whose every Facebook copy has been deleted.
    const share =
      listing && !("inactive" in listing) && listing.deleted !== true
        ? shell.replace(OG_BLOCK, listingOg(listing, id))
        : shell;
    const page = htmlResponse(share, request, "public, max-age=60");
    // Readable, shareable and never indexed: the page carries the poster's
    // name and often their number or address. See src/web/seo.ts.
    page.headers.set("x-robots-tag", "noindex");
    return page;
  }

  // The counts beside the ticks. They follow the filters now, so the body is a
  // function of them and the flat five-minute cache had to go: it is the
  // listings route's ETag, on the same basis, because it is the same question
  // asked of the same rows. A panel opened twice on one search revalidates to
  // 304 rather than recounting.
  //
  // No filters in the query string is not the same as "no filters": the page
  // asks for the corpus-wide totals that way on its first paint, and passing
  // DEFAULT_FILTERS would build the same WHERE the long way round. facets()
  // takes null for it and interpolates VISIBLE_LISTING as before.
  if (url.pathname === "/api/facets") {
    // Bump on any change to the SHAPE of the body, in the same commit — the
    // rule /api/prices' PRICE_SHAPE already carries, and for the same failure:
    // the ETag is otherwise the corpus's version, which does not move for a
    // deploy, so a body cached before the change revalidates 304 and the panel
    // reads a key that is no longer there. 2 seeded every furnishing and CPR
    // bucket at zero, so a tick a filter has emptied prints 0 rather than the
    // dash that means "not counted"; 3 dropped `rent` and `sqm`, the two slider
    // histograms, when the sliders stopped drawing them; 4 added `source`.
    const FACETS_SHAPE = 4;
    const filtered = url.search.length > 1;
    const filters = filtered ? parseFilters(url) : null;
    const etag = `"${await cachedDataVersion()}-f${shortHash(JSON.stringify([filters, FACETS_SHAPE]))}"`;
    const headers = { etag, "cache-control": "public, max-age=0, must-revalidate" };
    if (matchesEtag(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    return json(await facets(filters), request, headers);
  }

  if (url.pathname.startsWith("/img/")) {
    const image = await getImage(url.pathname.slice("/img/".length));
    if (!image) return new Response("Not found", { status: 404 });
    // Bun rejects `new Response(s3File, init)` — an S3File body takes no
    // ResponseInit — so hand it over as a ReadableStream instead. Still
    // streamed, so a 4 MB photo never lands in the web service's heap.
    return new Response(image.body.stream(), {
      headers: {
        "content-type": image.contentType,
        // Safe forever: the path is the sha256 of the bytes it returns.
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }

  // What a crawler can read without running the page's script. See src/web/seo.ts.
  if (url.pathname === "/robots.txt") {
    return new Response(robotsTxt(), {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" },
    });
  }
  if (url.pathname === "/sitemap.xml" || url.pathname === "/llms.txt") {
    const { counts } = await landingSource();
    const xml = url.pathname === "/sitemap.xml";
    return new Response(xml ? sitemapXml(counts) : llmsTxt(counts), {
      headers: {
        "content-type": xml ? "application/xml; charset=utf-8" : "text/markdown; charset=utf-8",
        "cache-control": "public, max-age=900",
      },
    });
  }
  // The landings and Prisudvikling in English at ?lang=en, the front page's
  // pattern. Only the HTML differs: the data caches above serve both.
  const pageLang = url.searchParams.get("lang") === "en" ? "en" : "da";
  // /huslejer was the price view's crawlable twin until the view itself became
  // crawlable (pricesPage()); its links and index entries now land there.
  if (url.pathname === "/huslejer") {
    return new Response(null, { status: 301, headers: { location: `${PUBLIC_ORIGIN}${withLang(PRICES_PATH, pageLang)}` } });
  }

  const landing = parseLanding(url.pathname);
  if (landing) {
    const { listings, counts } = await landingSource();
    const own = listings.filter((listing) => belongs(landing, listing));
    return htmlResponse(landingHtml(landing, own, counts, pageLang, url.search), request, "public, max-age=300");
  }

  if (url.pathname === "/") {
    // Prisudvikling in its own words for a crawler; see pricesPage(). The card
    // is filled in only for the default view: any other key is a filter or a
    // period the server would have to answer first.
    if (url.searchParams.get("view") === "priser") {
      const file = Bun.file(`${PUBLIC_DIR}/index.html`);
      if (!(await file.exists())) return new Response("public/index.html mangler", { status: 500 });
      const plain = [...url.searchParams.keys()].every((key) => key === "view" || key === "lang");
      const [shell, series, history] = await Promise.all([
        cachedSource("/index.html", file),
        plain ? defaultPrices() : null,
        historySource(),
      ]);
      return htmlResponse(pricesPage(shell.body, pageLang, series, history), request, "public, max-age=60");
    }
    // / and its English alternate /?lang=en, with the default view's first
    // page in the list; see frontPage(). Any other key is a filter, a view or
    // a flow the script answers, so those get the bare shell.
    if ([...url.searchParams.keys()].every((key) => key === "lang")) {
      const file = Bun.file(`${PUBLIC_DIR}/index.html`);
      if (!(await file.exists())) return new Response("public/index.html mangler", { status: 500 });
      const [shell, list] = await Promise.all([cachedSource("/index.html", file), frontList()]);
      return htmlResponse(frontPage(shell.body, pageLang, list), request, "public, max-age=60");
    }
    // /?lang=en with anything else still has to be the English page.
    if (pageLang === "en") {
      const file = Bun.file(`${PUBLIC_DIR}/index.html`);
      if (!(await file.exists())) return new Response("public/index.html mangler", { status: 500 });
      const shell = (await cachedSource("/index.html", file)).body;
      return htmlResponse(frontPage(shell, "en"), request, "public, max-age=60");
    }
    const shell = await serveStatic("/index.html", "public, max-age=60", request);
    if (shell) return shell;
    return new Response("public/index.html mangler", { status: 500 });
  }

  // A stylesheet ships design changes with the documents that depend on it, so
  // it revalidates on their 60s cadence — an hour of stale tokens.css under a
  // fresh index.html renders a half-deployed palette and any font shorthand
  // referencing a token the old file lacks falls back to the body font.
  // /admin/ assets ride the same short leash as CSS: admin.js ships page
  // behaviour and would otherwise sit an hour in Cloudflare's edge cache.
  const cache = url.pathname.endsWith(".css") || url.pathname.startsWith("/admin/")
    ? "public, max-age=60"
    : "public, max-age=3600";
  const asset = await serveStatic(url.pathname, cache, request);
  return asset ?? new Response("Not found", { status: 404 });
}

// Tables before traffic: the web service and the worker share one idempotent
// schema, and whichever boots first applies it.
await migrate();

const server = Bun.serve({
  port: PORT,
  async fetch(request) {
    // Accept-Language only: a handler that threw is exactly the one that never
    // got as far as looking the user up.
    const lang = acceptLang(request.headers.get("accept-language"));
    try {
      return secure(await handle(request));
    } catch (error) {
      // argon2id holds 19 MB per call, so the credential routes refuse rather
      // than queue once a few are in flight. Caught here so all five of them
      // share one answer.
      if (error === PASSWORD_BUSY) {
        return secure(json({ error: t(lang, "busy") }, request, noStore, 429));
      }
      // A malformed filter or a dropped connection costs one request, not the process.
      console.error(`[web] ${request.method} ${new URL(request.url).pathname}: ${describe(error)}`);
      return secure(json({ error: t(lang, "serverError") }, request, noStore, 500));
    }
  },
  error(error) {
    console.error(`[web] ${describe(error)}`);
    return secure(new Response(JSON.stringify({ error: t("da", "serverError") }), {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    }));
  },
});

console.log(`boligher running at http://localhost:${server.port}`);
