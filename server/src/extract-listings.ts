import { generateObject } from "ai";
import { derive, repairContact, repairNeighborhood, repairRecordType, repairRestrictions } from "./derive";
import { MODEL_ID, model } from "./llm";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt";
import { judgeAmenities } from "./amenities";
import { describe, mapLimit, providerNeverAnswered, withRetry } from "./runner";
import { listingSchema } from "./schema";
import { pendingExtractions, saveExtractionFailure, saveListing, textHash } from "./store";

const CONCURRENCY = Number(process.env.BOLIGHER_CONCURRENCY ?? 4);

/**
 * Ceiling on one model call. Bun's fetch default is no help here: when
 * DeepInfra stopped answering on 2026-08-19 every attempt hung for ~255 s,
 * three retries deep, and a single cron tick burned its whole 1800 s budget on
 * four posts while images and the digest waited behind it. A call that
 * succeeds takes 12-25 s, so this is generous and still bounded.
 */
const CALL_TIMEOUT_MS = 90_000;

/**
 * Extract every listing whose text or schema version has moved since it was
 * last processed. A run with nothing pending makes zero model calls, which is
 * what keeps a daily cron from re-billing the whole corpus.
 */
export async function extractPending(): Promise<{ ok: number; failed: number }> {
  const candidates = await pendingExtractions();
  if (candidates.length === 0) {
    console.log("[extract] nothing pending — no model calls made");
    return { ok: 0, failed: 0 };
  }

  console.log(`[extract] ${candidates.length} listings via ${MODEL_ID}`);
  let ok = 0;
  let failed = 0;

  await mapLimit(candidates, CONCURRENCY, async (candidate) => {
    const label = candidate.listing_group.slice(-10);
    try {
      const { object } = await withRetry(
        () =>
          generateObject({
            model,
            schema: listingSchema,
            system: SYSTEM_PROMPT,
            prompt: buildUserPrompt({
              text: candidate.text,
              postedAt: candidate.posted_at,
              listedAt: candidate.listed_at,
            }),
            // Inside the retried closure, so each attempt gets its own clock.
            abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
          }),
        { label: `extract ${label}` },
      );

      // Repaired before save on purpose: the generated `neighborhood` column
      // and the facets read `data`, so a derive-only repair would disagree
      // with the filter panel.
      const listing = repairRecordType(
        repairContact(repairRestrictions(repairNeighborhood(object), candidate.text)),
        candidate.text,
      );
      // A second, UNCONSTRAINED call — never a field on listingSchema, which
      // was probed and stalls (see the note on ExtractedListing). It runs after
      // the extraction rather than beside it so a post the model could not read
      // at all costs nothing extra, and it is skipped entirely for the ~40% of
      // posts that name no facility. It never throws: an absent chip is the
      // same thing the page shows for a post that mentions nothing.
      listing.amenities = await judgeAmenities(candidate.text);
      // The listing's own date, not the bump's: the asap verdict compares
      // available_from against the day the listing was actually written.
      const derived = derive(listing, candidate.text, candidate.listed_at ?? candidate.posted_at);
      await saveListing(candidate.listing_group, listing, derived, MODEL_ID, textHash(candidate.text));
      ok++;
      const scope = derived.in_scope ? "" : `  [ude af scope: ${listing.record_type}]`;
      console.log(`  ok  ${(listing.neighborhood ?? "?").padEnd(16)} ${String(listing.rent?.dkk ?? "?").padStart(6)} kr  ${listing.title}${scope}`);
    } catch (error) {
      failed++;
      const message = describe(error);
      // An outage is not a verdict on the post. Recording it would bench a
      // good listing for the whole failure cooldown - long enough for a
      // 14-day corpus to drop it - over one bad hour at the provider.
      const outage = providerNeverAnswered(error);
      // saveExtractionFailure owns the length cap.
      if (!outage) {
        await saveExtractionFailure(candidate.listing_group, MODEL_ID, message, candidate.text);
      }
      console.error(
        `  FAIL ${label}: ${message.slice(0, 160)}${outage ? "  [provider down - stays pending]" : ""}`,
      );
    }
  });

  return { ok, failed };
}
