import { migrate, sql } from "../db/pg";
import { getImage } from "../images";
import { DEFAULT_FILTERS, dataVersion, facets, queryListings, type Filters } from "./query";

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
    furnishing: list("furnishing"),
    gender: list("gender"),
    rentMax: num("rentMax"),
    roomSqmMin: num("roomSqmMin"),
    availableFrom: url.searchParams.get("availableFrom") || null,
    search: url.searchParams.get("q") || null,
    includeUnknown: url.searchParams.get("includeUnknown") !== "0",
    includeExpired: url.searchParams.get("includeExpired") === "1",
    sort: SORTS.includes(sort as never) ? (sort as Filters["sort"]) : "newest",
    limit: Math.min(num("limit") ?? DEFAULT_FILTERS.limit, 500),
    offset: Math.max(num("offset") ?? 0, 0),
  };
}

const json = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });

const shortHash = (input: string) =>
  new Bun.CryptoHasher("sha256").update(input).digest("hex").slice(0, 12);

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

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

async function serveStatic(pathname: string, cacheControl: string): Promise<Response | null> {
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
  return new Response(file, { headers: { "cache-control": cacheControl } });
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);

  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Metoden er ikke understøttet" }, { allow: "GET, HEAD" }, 405);
  }

  if (url.pathname === "/health") {
    // Railway restarts the container on a red healthcheck, which is the right
    // response to an unreachable database — so this reports the query, not uptime.
    try {
      const [row] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM listings`;
      return json({ ok: true, listings: row?.n ?? 0 }, { "cache-control": "no-store" });
    } catch (error) {
      return json({ ok: false, error: describe(error) }, { "cache-control": "no-store" }, 503);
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
    return json({ filters, listings, matchCount }, headers);
  }

  if (url.pathname === "/api/facets") {
    return json(await facets(), { "cache-control": "public, max-age=300" });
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
    const shell = await serveStatic("/index.html", "public, max-age=60");
    if (shell) return shell;
    return new Response("public/index.html mangler", { status: 500 });
  }

  const asset = await serveStatic(url.pathname, "public, max-age=3600");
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
      return json({ error: "Der skete en fejl" }, { "cache-control": "no-store" }, 500);
    }
  },
  error(error) {
    console.error(`[web] ${describe(error)}`);
    return json({ error: "Der skete en fejl" }, { "cache-control": "no-store" }, 500);
  },
});

console.log(`boligher running at http://localhost:${server.port}`);
