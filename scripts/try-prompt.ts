import { generateObject } from "ai";
import { repairContact, repairNeighborhood, repairRecordType, repairRestrictions } from "../src/derive";
import { MODEL_ID, model } from "../src/llm";
import { SYSTEM_PROMPT, buildUserPrompt } from "../src/prompt";
import { describe, mapLimit } from "../src/runner";
import { listingSchema } from "../src/schema";

/**
 * The weekly judge's trial (judge/README.md): asks the extraction model with
 * THIS checkout's SYSTEM_PROMPT, the proven schema and the same repairs
 * extract-listings.ts makes before it saves, for posts the judge sampled.
 * Writes nothing: no database, no listings row.
 *
 * One attempt per post, with the production timeout and no retry, so a prompt
 * that pushes the structured call off its fast path (CLAUDE.md, "Structured
 * calls are only fast on the proven prompt+schema pair") shows as failures and
 * slow times rather than being retried away.
 *
 * Reads a JSON array of { text, postedAt, listedAt } (rows of
 * /api/admin/udtraek); prints a JSON array, in their order, of
 * { data, ms, error }. Needs DEEPINFRA_API_KEY, e.g. from the worker:
 *
 *   railway run --service worker --environment production -- bun run scripts/try-prompt.ts posts.json
 */
const CALL_TIMEOUT_MS = 90_000;

const file = process.argv[2];
if (!file) {
  console.error("usage: bun run scripts/try-prompt.ts <posts.json>");
  process.exit(1);
}
const posts = (await Bun.file(file).json()) as Array<{ text: string; postedAt: string; listedAt: string | null }>;
const results = await mapLimit(posts, 4, async (post) => {
  const started = Date.now();
  try {
    const { object } = await generateObject({
      model,
      schema: listingSchema,
      system: SYSTEM_PROMPT,
      prompt: buildUserPrompt(post),
      abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const data = repairRecordType(repairContact(repairRestrictions(repairNeighborhood(object), post.text)), post.text);
    return { data, ms: Date.now() - started, error: null as string | null };
  } catch (error) {
    return { data: null, ms: Date.now() - started, error: describe(error).slice(0, 200) };
  }
});

const failed = results.filter((r) => r.error).length;
const times = results.map((r) => r.ms).sort((a, b) => a - b);
console.error(
  `${MODEL_ID}: ${posts.length - failed} answered, ${failed} failed, median ${Math.round(times[Math.floor(times.length / 2)] ?? 0)} ms`,
);
console.log(JSON.stringify(results));
