import { sql } from "./db/pg";
import { describe, sha256Hex } from "./runner";

/**
 * Hand-rolled OAuth 2.0 authorization-code flow (confidential client) for
 * Google and Facebook. No library: the flow is four fetches and a cookie, and
 * a dependency here would be the only one the web container carries for it.
 *
 * The one rule that matters more than the plumbing: **Facebook identities
 * never link to an existing account by email.** Facebook does not assert the
 * address is verified, so an attacker who puts a victim's address on their own
 * Facebook profile must not walk into the victim's boligher account. Google
 * links only verified-claim to verified-row.
 */

export type Provider = "google" | "facebook";

const SESSION_COOKIE = "boligher_session";
const STATE_COOKIE = "oauth_state";
const SESSION_DAYS = 90;
/** Sliding renewal: an active user's session row never gets this close to expiry. */
const RENEW_BELOW_DAYS = 30;

/** Text primary keys everywhere: a malformed id 404s instead of 500ing on a uuid cast. */
export function newId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 32 random bytes as base64url — session tokens, email tokens, unsubscribe tokens. */
export function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}

/**
 * Only paths that start with exactly one "/" survive: "//evil.com" and
 * "/\evil.com" are protocol-relative redirects in a browser, and a control
 * character means someone is playing header games. Anything suspect becomes "/".
 */
export function sanitizeNext(raw: string | null): string {
  if (!raw) return "/";
  if (!/^\/(?![/\\])/.test(raw)) return "/";
  if (raw.includes("\\") || /[\u0000-\u001f\u007f]/.test(raw)) return "/";
  return raw;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** TLS ends at the proxy, so `Secure` keys off the forwarded proto, not the socket. */
const isSecure = (request: Request) => request.headers.get("x-forwarded-proto") === "https";

function cookieHeader(name: string, value: string, maxAge: number, secure: boolean): string {
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

interface OauthVars {
  clientId: string;
  clientSecret: string;
}

/**
 * Read on request, not import: missing OAuth vars must not crash boot (the
 * same lazy stance as s3() in images.ts). /auth/* answers 503 instead.
 */
function oauthVars(provider: Provider): OauthVars | null {
  const clientId = provider === "google" ? process.env.GOOGLE_CLIENT_ID : process.env.FACEBOOK_APP_ID;
  const clientSecret =
    provider === "google" ? process.env.GOOGLE_CLIENT_SECRET : process.env.FACEBOOK_APP_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

const notConfigured = () =>
  new Response("Login er ikke sat op på serveren endnu.", {
    status: 503,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

/** What the start leg stashes in the state cookie for the callback leg. */
interface OauthStash {
  state: string;
  next: string;
  /** PKCE S256 verifier; Google only. */
  verifier?: string;
}

const encodeStash = (stash: OauthStash) => Buffer.from(JSON.stringify(stash)).toString("base64url");

function decodeStash(raw: string | null): OauthStash | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as OauthStash).state === "string" &&
      typeof (parsed as OauthStash).next === "string"
    ) {
      return parsed as OauthStash;
    }
  } catch {
    // A tampered cookie is the same as no cookie.
  }
  return null;
}

const base64UrlSha256 = (input: string) =>
  Buffer.from(new Bun.CryptoHasher("sha256").update(input).digest()).toString("base64url");

export async function authStart(
  provider: Provider,
  request: Request,
  url: URL,
  origin: string,
): Promise<Response> {
  const vars = oauthVars(provider);
  if (!vars) return notConfigured();

  const state = randomToken();
  const next = sanitizeNext(url.searchParams.get("next"));
  const redirectUri = `${origin}/auth/${provider}/callback`;
  const stash: OauthStash = { state, next };

  let location: string;
  if (provider === "google") {
    // PKCE costs nothing on a confidential client and closes the code-injection
    // path; Facebook's dialog does not support it.
    const verifier = randomToken();
    stash.verifier = verifier;
    const query = new URLSearchParams({
      client_id: vars.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      code_challenge: base64UrlSha256(verifier),
      code_challenge_method: "S256",
    });
    location = `https://accounts.google.com/o/oauth2/v2/auth?${query}`;
  } else {
    const query = new URLSearchParams({
      client_id: vars.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "public_profile,email",
      state,
    });
    location = `https://www.facebook.com/v19.0/dialog/oauth?${query}`;
  }

  return new Response(null, {
    status: 302,
    headers: {
      location,
      "set-cookie": cookieHeader(STATE_COOKIE, encodeStash(stash), 600, isSecure(request)),
      "cache-control": "no-store",
    },
  });
}

/** What either provider tells us about the person who just logged in. */
interface OAuthProfile {
  providerUserId: string;
  email: string | null;
  /** Only ever true for Google's verified claim; Facebook is never trusted. */
  emailVerified: boolean;
  name: string | null;
}

function jwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function googleProfile(code: string, redirectUri: string, verifier: string, vars: OauthVars): Promise<OAuthProfile> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: vars.clientId,
      client_secret: vars.clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!response.ok) throw new Error(`google token exchange HTTP ${response.status}`);
  const body = (await response.json()) as { id_token?: string };
  const payload = body.id_token ? jwtPayload(body.id_token) : null;
  if (!payload) throw new Error("google token response carried no readable id_token");

  // The token came over TLS from Google's own endpoint, so a signature check
  // buys nothing — but the claims are still asserted so a misconfigured client
  // id or a stale token can never mint a session. Cheap defense in depth.
  if (payload.iss !== "accounts.google.com" && payload.iss !== "https://accounts.google.com") {
    throw new Error(`id_token iss ${String(payload.iss)}`);
  }
  if (payload.aud !== vars.clientId) throw new Error("id_token aud mismatch");
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) {
    throw new Error("id_token expired");
  }
  if (typeof payload.sub !== "string" || !payload.sub) throw new Error("id_token missing sub");

  return {
    providerUserId: payload.sub,
    email: typeof payload.email === "string" ? payload.email : null,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === "string" ? payload.name : null,
  };
}

async function facebookProfile(code: string, redirectUri: string, vars: OauthVars): Promise<OAuthProfile> {
  // Secret and code go in the POST body, not the query string: a failed fetch
  // can surface its URL in logs, and the app secret is a permanent credential
  // (it mints app access tokens). Matches the Google path.
  const exchange = new URLSearchParams({
    client_id: vars.clientId,
    client_secret: vars.clientSecret,
    redirect_uri: redirectUri,
    code,
  });
  const tokenResponse = await fetch("https://graph.facebook.com/v19.0/oauth/access_token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: exchange,
  });
  if (!tokenResponse.ok) throw new Error(`facebook token exchange HTTP ${tokenResponse.status}`);
  const { access_token: accessToken } = (await tokenResponse.json()) as { access_token?: string };
  if (!accessToken) throw new Error("facebook token response carried no access_token");

  // The access token rides an Authorization header, so it can't land in a
  // logged or proxied URL either.
  const meResponse = await fetch("https://graph.facebook.com/v19.0/me?fields=id,name,email", {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!meResponse.ok) throw new Error(`facebook profile fetch HTTP ${meResponse.status}`);
  const profile = (await meResponse.json()) as { id?: string; name?: string; email?: string };
  if (!profile.id) throw new Error("facebook profile carried no id");

  // Stored but never trusted: a Facebook user activates mail features through
  // our own verification flow, and that mail doubles as proof of the address.
  return {
    providerUserId: profile.id,
    email: profile.email ?? null,
    emailVerified: false,
    name: profile.name ?? null,
  };
}

interface ResolvedUser {
  id: string;
  role: string | null;
}

async function touchLogin(userId: string, name: string | null): Promise<void> {
  await sql`
    UPDATE users SET name = COALESCE(NULLIF(name, ''), ${name}), last_login_at = now()
    WHERE id = ${userId}`;
}

/**
 * The account-resolution rules. 1: the identity is known → that user.
 * 2: otherwise a fresh user, linked by identity only.
 *
 * Identities link by (provider, provider_user_id) — NEVER by email. Email
 * auto-linking was removed: its only live trigger was a Google login matching
 * a token-verified email (a genuine repeat Google login is already caught by
 * rule 1, since Google's sub is stable per account), and self-service
 * verification (POST /api/me/email) lets an account set email_verified for an
 * address it may not own — so email-linking was an account-takeover vector.
 * The cost is that a person using both Google and Facebook gets two accounts;
 * a safe session-authenticated "link account" action can add merging later.
 */
async function resolveUser(provider: Provider, profile: OAuthProfile): Promise<ResolvedUser> {
  const linked = await sql<ResolvedUser[]>`
    SELECT u.id, u.role FROM auth_identities ai
    JOIN users u ON u.id = ai.user_id
    WHERE ai.provider = ${provider} AND ai.provider_user_id = ${profile.providerUserId}`;
  if (linked[0]) {
    await touchLogin(linked[0].id, profile.name);
    return linked[0];
  }

  const id = newId("u");
  let verified = provider === "google" && profile.emailVerified && profile.email !== null;
  if (verified) {
    // A verified email already held by another account would collide on
    // idx_users_email_verified and fail the whole login. Store it unverified
    // instead: the user still gets in, and the squatter gained no merge.
    const clash = (await sql`
      SELECT 1 FROM users WHERE lower(email) = lower(${profile.email}) AND email_verified LIMIT 1`) as unknown[];
    if (clash.length > 0) verified = false;
  }
  await sql`
    INSERT INTO users (id, email, email_verified, name, last_login_at)
    VALUES (${id}, ${profile.email}, ${verified}, ${profile.name}, now())`;
  await sql`
    INSERT INTO auth_identities (provider, provider_user_id, user_id)
    VALUES (${provider}, ${profile.providerUserId}, ${id})`;
  return { id, role: null };
}

async function createSession(userId: string): Promise<string> {
  const raw = randomToken();
  await sql`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${sha256Hex(raw)}, ${userId}, now() + interval '90 days')`;
  return raw;
}

/**
 * Mints a session and hands back the Set-Cookie line, so the credential routes
 * in server.ts never touch the cookie name or its flags — this file stays the
 * only place that knows what a session looks like.
 */
export async function startSession(userId: string, request: Request): Promise<string> {
  const raw = await createSession(userId);
  return cookieHeader(SESSION_COOKIE, raw, SESSION_DAYS * 86_400, isSecure(request));
}

/** Password change and reset both log every other device out. */
export async function endAllSessions(userId: string): Promise<void> {
  await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
}

/**
 * argon2id, but at OWASP's 19 MB rather than Bun's 64 MB default, and never
 * more than a few at once: each call holds its memory for ~50 ms off-thread, so
 * an unauthenticated flood of logins is otherwise a memory DoS on a small
 * container. Over the limit the callers answer 429 rather than queue — a login
 * that waits behind fifty attackers is a failed login anyway.
 */
const ARGON: Parameters<typeof Bun.password.hash>[1] = {
  algorithm: "argon2id",
  memoryCost: 19_456,
  timeCost: 2,
};
const MAX_CONCURRENT_HASHES = 4;
let hashing = 0;

/** Thrown by both helpers when the slots are full; server.ts turns it into a 429. */
export const PASSWORD_BUSY = new Error("password hashing at capacity");

async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (hashing >= MAX_CONCURRENT_HASHES) throw PASSWORD_BUSY;
  hashing++;
  try {
    return await work();
  } finally {
    hashing--;
  }
}

export const hashPassword = (plain: string): Promise<string> =>
  withSlot(() => Bun.password.hash(plain, ARGON));

/** A stored hash from another algorithm or a truncated column throws inside Bun; false is the answer. */
export const verifyPassword = (plain: string, hash: string): Promise<boolean> =>
  withSlot(() => Bun.password.verify(plain, hash).catch(() => false));

export async function authCallback(
  provider: Provider,
  request: Request,
  url: URL,
  origin: string,
): Promise<Response> {
  const vars = oauthVars(provider);
  if (!vars) return notConfigured();

  const secure = isSecure(request);
  const clearState = cookieHeader(STATE_COOKIE, "", 0, secure);
  // A denied consent screen, a stale state cookie or a provider hiccup all
  // land here; the user gets a Danish banner on the front page, never a 500.
  const fail = () => {
    const headers = new Headers({ location: `${origin}/?login=fejl`, "cache-control": "no-store" });
    headers.append("set-cookie", clearState);
    return new Response(null, { status: 302, headers });
  };

  try {
    const stash = decodeStash(readCookie(request, STATE_COOKIE));
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!stash || !code || !state || state !== stash.state) return fail();

    const redirectUri = `${origin}/auth/${provider}/callback`;
    const profile =
      provider === "google"
        ? await googleProfile(code, redirectUri, stash.verifier ?? "", vars)
        : await facebookProfile(code, redirectUri, vars);

    const { id, role } = await resolveUser(provider, profile);
    const rawToken = await createSession(id);

    // First login walks through the welcome step and carries the caller's next
    // along, so a half-built lejeagent survives the detour.
    const next = sanitizeNext(stash.next);
    const target =
      role === null
        ? `/konto?velkommen=1${next === "/" ? "" : `&next=${encodeURIComponent(next)}`}`
        : next;

    const headers = new Headers({ location: `${origin}${target}`, "cache-control": "no-store" });
    headers.append("set-cookie", cookieHeader(SESSION_COOKIE, rawToken, SESSION_DAYS * 86_400, secure));
    headers.append("set-cookie", clearState);
    return new Response(null, { status: 302, headers });
  } catch (error) {
    console.error(`[auth] ${provider} callback: ${describe(error)}`);
    return fail();
  }
}

export async function logout(request: Request, origin: string): Promise<Response> {
  const raw = readCookie(request, SESSION_COOKIE);
  if (raw) await sql`DELETE FROM sessions WHERE token_hash = ${sha256Hex(raw)}`;
  const headers = new Headers({ location: `${origin}/`, "cache-control": "no-store" });
  headers.append("set-cookie", cookieHeader(SESSION_COOKIE, "", 0, isSecure(request)));
  // 303: the browser must land on / with a GET, whatever method got it here.
  return new Response(null, { status: 303, headers });
}

export interface AuthUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  role: "lejer" | "udlejer" | null;
  /** Drives /konto's "sæt" versus "skift adgangskode"; the hash itself never leaves the row. */
  hasPassword: boolean;
  /** null = the welcome step was skipped; the server falls back to Accept-Language. */
  lang: "da" | "en" | null;
}

interface SessionRow {
  id: string;
  email: string | null;
  email_verified: boolean;
  name: string | null;
  role: AuthUser["role"];
  has_password: boolean;
  lang: AuthUser["lang"];
  expires_at: Date | string;
}

/** Every authed handler starts here: cookie → session row → user, or null. */
export async function currentUser(request: Request): Promise<AuthUser | null> {
  const raw = readCookie(request, SESSION_COOKIE);
  if (!raw) return null;
  const hash = sha256Hex(raw);

  const rows = await sql<SessionRow[]>`
    SELECT u.id, u.email, u.email_verified, u.name, u.role, u.lang,
           u.password_hash IS NOT NULL AS has_password, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${hash} AND s.expires_at > now()`;
  const row = rows[0];
  if (!row) return null;

  // Sliding renewal on the row; the cookie keeps its Max-Age from login, so a
  // visit inside the last 30 days buys another 90 for as long as the browser
  // holds the cookie.
  if (new Date(row.expires_at).getTime() - Date.now() < RENEW_BELOW_DAYS * 86_400_000) {
    await sql`UPDATE sessions SET expires_at = now() + interval '90 days' WHERE token_hash = ${hash}`;
  }

  return {
    id: row.id,
    email: row.email,
    emailVerified: row.email_verified,
    name: row.name,
    role: row.role,
    hasPassword: row.has_password,
    lang: row.lang,
  };
}
