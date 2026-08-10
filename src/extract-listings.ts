import { generateObject } from "ai";
import { derive } from "./derive";
import { MODEL_ID, model } from "./llm";
import { SYSTEM_PROMPT, buildUserPrompt } from "./prompt";
import { describe, mapLimit, withRetry } from "./runner";
import { listingSchema } from "./schema";
import { pendingExtractions, saveExtractionFailure, saveListing, textHash } from "./store";

const CONCURRENCY = Number(process.env.BOLIGHER_CONCURRENCY ?? 4);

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
          }),
        { label: `extract ${label}` },
      );

      const derived = derive(object, candidate.text);
      await saveListing(candidate.listing_group, object, derived, MODEL_ID, textHash(candidate.text));
      ok++;
      const scope = derived.in_scope ? "" : `  [ude af scope: ${object.record_type}]`;
      console.log(`  ok  ${(object.neighborhood ?? "?").padEnd(16)} ${String(object.rent?.dkk ?? "?").padStart(6)} kr  ${object.title}${scope}`);
    } catch (error) {
      failed++;
      const message = describe(error);
      // saveExtractionFailure owns the length cap.
      await saveExtractionFailure(candidate.listing_group, MODEL_ID, message);
      console.error(`  FAIL ${label}: ${message.slice(0, 160)}`);
    }
  });

  return { ok, failed };
}
