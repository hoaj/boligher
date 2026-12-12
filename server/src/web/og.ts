/**
 * The share card for one lejemål.
 *
 * A crawler runs no script, and public/opslag.html is a shell the browser
 * fills from /api/listing/:id — so until this existed, every listing on the
 * site unfurled in iMessage, Messenger and Slack as the front page: one title,
 * one banner, nothing about the home the link pointed at. The route swaps the
 * shell's marked og-block for the tags below before sending it.
 *
 * Its own module rather than a function in server.ts, so it can be tested
 * without importing that file — importing it starts Bun.serve, the same reason
 * src/i18n.ts sits beside src/mail.ts instead of inside the server.
 */
import { escapeHtml, PUBLIC_ORIGIN } from "../mail";
import { t } from "../i18n";

/**
 * The block in public/opslag.html, between its two markers. A miss is not an
 * error: replace() leaves the string alone and the shell's own generic tags go
 * out, which is what an unknown id gets anyway. og.test.ts pins the match
 * against the real file, because a silent fallback is exactly what nobody
 * would notice.
 */
export const OG_BLOCK = /<!-- og:start -->[\s\S]*?<!-- og:slut -->/;

/**
 * The lookup behind the card, with a lid on it.
 *
 * The card is worth a database read; the page is not worth losing for one.
 * Before this route read the database at all, a cold or busy Postgres cost
 * only the page's own XHR — which the shell reports on its own, in words, over
 * a rendered page. Wired straight in, the first request to a just-started
 * container answered 502 instead: `[web] GET /opslag/…: Idle timeout reached
 * after 20s`, the sql client's own 20 s giving up, seen in production on
 * 2026-08-29 minutes after the deploy.
 *
 * So: a lid an order of magnitude over the measured query, and any failure
 * serves the generic tags. A crawler that hits that window gets the site's own
 * card and comes back; a reader gets the page, which is the point.
 *
 * The lookup is passed in rather than imported: ./query pulls in ../db/pg,
 * which exits the process when DATABASE_URL is unset, and this file is the one
 * half of the route a test can reach.
 */
export const OG_LOOKUP_MS = 1500;

export async function ogListing<T>(
  id: string,
  lookup: (id: string) => Promise<T>,
  ms: number = OG_LOOKUP_MS,
): Promise<T | null> {
  if (!id) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup(id),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } catch {
    // A crawler-only nicety must never be an error the reader sees.
    return null;
  } finally {
    // Or a slow route would hold a timer per request for its whole lid.
    clearTimeout(timer);
  }
}

const str = (value: unknown) => (typeof value === "string" && value ? value : null);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const obj = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * Danish always. Danish is the source language here, and an unfurler sends no
 * Accept-Language worth reading — a card in the reader's guessed language
 * would only mean the same link unfurls differently for two people.
 *
 * PUBLIC_ORIGIN rather than the request's host: the card may be built on the
 * Railway origin and is read on boligher.dk, and a crawler resolves nothing
 * relative.
 */
export function listingOg(listing: Record<string, unknown>, id: string): string {
  const derived = obj(listing.derived);

  // derived.title is the repaired headline — titleFor() in derive.ts exists
  // because the model answers "Hej" and "Unknown" often enough to matter.
  const title = str(derived.title) ?? str(listing.title) ?? t("da", "digestFallbackTitle");
  const nf = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 });
  // A room offer's size is its room, never the whole home — the same rule
  // DISPLAYED_SQM follows, or a 14 kvm room unfurls as an 84 kvm flat.
  const sqm =
    listing.record_type === "room_offer"
      ? num(listing.room_sqm)
      : (num(listing.room_sqm) ?? num(listing.home_sqm));
  const rent = num(derived.rent_all_in_dkk);
  const facts = [
    rent === null ? null : `${nf.format(rent)} ${t("da", "unitKr")}`,
    sqm === null ? null : `${nf.format(sqm)} ${t("da", "unitSqm")}`,
    str(listing.neighborhood),
  ]
    .filter(Boolean)
    .join(" · ");
  // A post that states no figure at all still has its own words.
  const description = facts || str(listing.excerpt)?.slice(0, 160) || "";

  // The first photo at its REAL dimensions: an unfurler told 1200x630 about a
  // portrait photo crops it to that shape and cuts the room in half. Missing
  // dimensions are left out rather than guessed.
  const photo = (Array.isArray(listing.images) ? listing.images : [])
    .map(obj)
    .find((image) => str(image.hash) !== null);
  const hash = photo ? str(photo.hash) : null;
  const image = hash ? `${PUBLIC_ORIGIN}/img/${encodeURIComponent(hash)}` : `${PUBLIC_ORIGIN}/og.png?v=2`;
  const width = hash ? num(photo?.width) : 1200;
  const height = hash ? num(photo?.height) : 630;

  const tag = (property: string, content: string) =>
    `<meta property="${property}" content="${escapeHtml(content)}">`;
  return [
    "<!-- og:start -->",
    `<title>${escapeHtml(title)} · boligher</title>`,
    tag("og:type", "website"),
    tag("og:site_name", "boligher"),
    tag("og:locale", "da_DK"),
    tag("og:url", `${PUBLIC_ORIGIN}/opslag/${encodeURIComponent(id)}`),
    tag("og:title", title),
    description ? tag("og:description", description) : null,
    tag("og:image", image),
    width === null ? null : tag("og:image:width", String(width)),
    height === null ? null : tag("og:image:height", String(height)),
    tag("og:image:alt", title),
    '<meta name="twitter:card" content="summary_large_image">',
    "<!-- og:slut -->",
  ]
    .filter(Boolean)
    .join("\n");
}
