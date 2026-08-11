import { describe, sha256Hex } from "../runner";
import { migrate, sql } from "../db/pg";
import { getImage } from "../images";
import { collectUsage, usagePayload } from "../usage";
import { groupDaily, groupPeriod, groupStatuses, ingestRuns, latestFxRate } from "../admin";
import { ACTOR_USD_PER_POST } from "../config";
import {
  DEFAULT_FILTERS,
  dataVersion,
  facets,
  listingById,
  queryListings,
  type Filters,
} from "./query";

const PORT = Number(process.env.PORT ?? 4173);

/**
 * Resolved against this module rather than the working directory: Railway starts
 * the service from the image root, but `bun run src/web/server.ts` from anywhere
 * else would otherwise 404 the whole site.
 */
const PUBLIC_DIR = `${import.meta.dir}/../../public`;

const SORTS = ["newest", "rent_asc", "rent_desc", "sqm_desc"] as const;

function parseFilters(url: URL): Filters {
  const list = (key: string) => url.searchParams.getAll(key).filter(Boolean);
  const num = (key: string) => {
    const raw = url.searchParams.get(key);
    if (raw === null || raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const sort = url.searchParams.get("sort");

  return {
    ...DEFAULT_FILTERS,
    neighborhoods: list("neighborhood"),
    types: list("type"),
    forms: list("form"),
    // The panel's "Kollektiv/kollegie" tick is sugar for two dwelling values;
    // bare dwelling= parameters from older links still work unchanged.
    dwellings:
      url.searchParams.get("shared") === "1"
        ? [...list("dwelling"), "kollektiv", "kollegium"]
        : list("dwelling"),
    furnishing: list("furnishing"),
    gender: list("gender"),
    rentMax: num("rentMax"),
    roomSqmMin: num("roomSqmMin"),
    availableFrom: url.searchParams.get("availableFrom") || null,
    search: url.searchParams.get("q") || null,
    includeUnknown: url.searchParams.get("includeUnknown") !== "0",
    qualityOnly: url.searchParams.get("quality") === "1",
    includeExpired: url.searchParams.get("includeExpired") === "1",
    includeOld: url.searchParams.get("includeOld") === "1",
    sort: SORTS.includes(sort as never) ? (sort as Filters["sort"]) : "newest",
    limit: Math.min(num("limit") ?? DEFAULT_FILTERS.limit, 500),
    offset: Math.max(num("offset") ?? 0, 0),
  };
}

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
    return compressed(await file.text(), request, headers, 200);
  }
  return new Response(file, { headers: { "cache-control": cacheControl } });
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
  const given = request.headers.get("x-admin-key") ?? url.searchParams.get("key") ?? "";
  const a = sha256Hex(given);
  const b = sha256Hex(expected);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

/**
 * The from/to query of the admin pages: whole days, inclusive. Anything
 * malformed falls back to the last `defaultDays` days rather than erroring —
 * a page always has a period.
 */
function parsePeriod(url: URL, defaultDays: number): { from: string; to: string } {
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const today = new Date().toISOString().slice(0, 10);
  let from = url.searchParams.get("from") ?? "";
  let to = url.searchParams.get("to") ?? "";
  if (!DATE_RE.test(to)) to = today;
  if (!DATE_RE.test(from)) {
    from = new Date(Date.parse(to) - (defaultDays - 1) * 86_400_000).toISOString().slice(0, 10);
  }
  if (from > to) [from, to] = [to, from];
  return { from, to };
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);

  // Everything under /api/admin/ shares the one key gate, so a future admin
  // endpoint only needs a branch inside it. Sits above the method guard:
  // refresh is a POST.
  if (url.pathname.startsWith("/api/admin/")) {
    if (!adminKeyOk(url, request)) {
      return json({ error: "Adgangsnøglen mangler eller er forkert" }, request, { "cache-control": "no-store" }, 403);
    }
    if (url.pathname === "/api/admin/usage") {
      const period = parsePeriod(url, 14);
      return json({ ...(await usagePayload(period)), period, errors: [] }, request, { "cache-control": "no-store" });
    }
    if (url.pathname === "/api/admin/usage/refresh") {
      if (request.method !== "POST") {
        return json({ error: "Metoden er ikke understøttet" }, request, { allow: "POST" }, 405);
      }
      const period = parsePeriod(url, 14);
      const { errors } = await collectUsage();
      return json({ ...(await usagePayload(period)), period, errors }, request, { "cache-control": "no-store" });
    }
    if (url.pathname === "/api/admin/indhentning") {
      const { from, to } = parsePeriod(url, 7);
      return json(
        {
          groups: await groupStatuses(),
          runs: await ingestRuns(from, to),
          groupDaily: await groupDaily(from, to),
          groupPeriod: await groupPeriod(from, to),
          period: { from, to },
          postUsd: ACTOR_USD_PER_POST,
          usdToDkk: await latestFxRate(),
        },
        request,
        { "cache-control": "no-store" },
      );
    }
    return json({ error: "Findes ikke" }, request, { "cache-control": "no-store" }, 404);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Metoden er ikke understøttet" }, request, { allow: "GET, HEAD" }, 405);
  }

  // Admin pages live under /admin/; forbrug is the first and the landing.
  // Shells are public like every static file; the numbers only arrive once
  // the page presents the key. TLS ends at the proxy, so redirects rebuild
  // the origin from the forwarded proto — url.origin would say http.
  const origin = `${request.headers.get("x-forwarded-proto") ?? url.protocol.slice(0, -1)}://${url.host}`;
  if (url.pathname === "/admin" || url.pathname === "/admin/") {
    return Response.redirect(`${origin}/admin/forbrug`, 308);
  }
  // The address the page first shipped on.
  if (url.pathname === "/forbrug") {
    return Response.redirect(`${origin}/admin/forbrug${url.search}`, 308);
  }
  for (const page of ["forbrug", "indhentning", "grupper"]) {
    if (url.pathname === `/admin/${page}`) {
      const shell = await serveStatic(`/admin/${page}.html`, "public, max-age=60", request);
      if (shell) return shell;
      return new Response(`public/admin/${page}.html mangler`, { status: 500 });
    }
  }

  if (url.pathname === "/health") {
    // Railway restarts the container on a red healthcheck, which is the right
    // response to an unreachable database — so this reports the query, not uptime.
    try {
      const [row] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM listings`;
      return json({ ok: true, listings: row?.n ?? 0 }, request, { "cache-control": "no-store" });
    } catch (error) {
      return json({ ok: false, error: describe(error) }, request, { "cache-control": "no-store" }, 503);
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
    return json({ filters, listings, matchCount }, request, headers);
  }

  // One listing, for the detail page. Not scope-filtered — see listingById().
  if (url.pathname.startsWith("/api/listing/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/listing/".length));
    const listing = id ? await listingById(id) : null;
    if (!listing) return json({ error: "Opslaget findes ikke" }, request, { "cache-control": "no-store" }, 404);
    return json(listing, request, { "cache-control": "public, max-age=60" });
  }

  // The detail page is one static shell; the id in the path is read by its own
  // script, so every listing shares one cacheable document.
  if (url.pathname.startsWith("/opslag/")) {
    const page = await serveStatic("/opslag.html", "public, max-age=60", request);
    if (page) return page;
    return new Response("public/opslag.html mangler", { status: 500 });
  }

  if (url.pathname === "/api/facets") {
    return json(await facets(), request, { "cache-control": "public, max-age=300" });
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

  if (url.pathname === "/") {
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
    try {
      return await handle(request);
    } catch (error) {
      // A malformed filter or a dropped connection costs one request, not the process.
      console.error(`[web] ${request.method} ${new URL(request.url).pathname}: ${describe(error)}`);
      return json({ error: "Der skete en fejl" }, request, { "cache-control": "no-store" }, 500);
    }
  },
  error(error) {
    console.error(`[web] ${describe(error)}`);
    return new Response(JSON.stringify({ error: "Der skete en fejl" }), {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  },
});

console.log(`boligher running at http://localhost:${server.port}`);
