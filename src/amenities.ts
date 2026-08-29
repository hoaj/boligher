import { generateText } from "ai";

export type Amenity = "balcony" | "washing_machine" | "dishwasher";

export const AMENITIES: Amenity[] = ["balcony", "washing_machine", "dishwasher"];

/**
 * The cheap half: does the post raise the subject at all?
 *
 * This is a filter, never a verdict. It exists for two reasons. It keeps the
 * model call off the ~40% of posts that name no facility, and — more
 * importantly — it is what guarantees the standing requirement that a chip
 * only ever appears for something the post actually mentions. The judge's
 * answer is intersected with this set, so a model that invents a balcony is
 * overruled by code rather than trusted.
 *
 * The lookbehind is load-bearing: "opvaskemaskine" CONTAINS "vaskemaskine", so
 * a bare pattern proposed a washing machine for all 50 posts that only ever
 * named a dishwasher.
 */
const SUBJECT: Record<Amenity, RegExp> = {
  balcony: /altan|terrasse|balcon(?:y|ies)/i,
  washing_machine: /(?<!op)vaskemaskin|vaskesøjle|washing machine/i,
  dishwasher: /opvaskemaskin|dishwasher/i,
};

export function mentions(postText: string): Amenity[] {
  return AMENITIES.filter((a) => SUBJECT[a].test(postText));
}

/**
 * The expensive half: does the facility belong to THIS home?
 *
 * A regex cannot answer that, and the attempt is what shipped wrong chips: a
 * "fransk altan" is a doorway with a railing that nobody can stand on, a
 * "shared laundry room" is down in the basement, and a roof terrace belongs to
 * the building. Measured over the 234 visible lejemål, 16 of 78 balcony
 * matches sat next to the word "fælles" and 4 were French. The question is
 * about ownership and usability, not about words, so it goes to the model.
 *
 * A PLAIN generateText, never a schema field. Probed on the real pair the day
 * this shipped: the proven prompt+schema answered 3 of 4 posts in 10-15 s,
 * while the same schema with one `amenities` enum array added answered 1 of 4
 * and timed out on three. That is the stall CLAUDE.md documents, reproduced —
 * so the judgement rides its own unconstrained call, the way the opret chat's
 * reply already does.
 */
const JUDGE_SYSTEM = `You decide which facilities come with a specific Danish rental.

Answer with a comma-separated list drawn ONLY from: balcony, washing_machine, dishwasher.
If none qualify, answer exactly: none
Write nothing else — no explanation, no punctuation beyond the commas.

Include an item ONLY if the tenant of THIS listing gets it. Specifically:

balcony — a balcony, altan or terrasse belonging to the home being let, or to
the shared flat a room is let in. NOT a "fransk altan" / French balcony, which
is a window with a railing and cannot be stood on. NOT a roof terrace,
tagterrasse, gårdhave, courtyard or garden belonging to the building or the
housing association. NOT a balcony described as belonging to someone else's
room.

washing_machine — a washing machine inside the home. NOT a shared laundry room,
vaskeri, vaskekælder or basement machine, and not a laundrette nearby.

dishwasher — a dishwasher in the home's own kitchen.

If the post is unclear about whether the facility is the home's own, leave it
out. Silence and doubt are both "not stated".

The shared-facility cases are the ones that get missed, so read these:

"Perfekt lejlighed med fransk altan" -> none
"Der er adgang til fælles vaskeri i kælderen" -> none
"Der er mulighed for gratis brug af vaskemaskine i kælderen" -> none
"You have access to a shared laundry room with large washing machines" -> none
"Fælles tagterrasse og gårdhave" -> none
"Lejligheden har vaskemaskine, tørretumbler og opvaskemaskine" -> washing_machine, dishwasher
"Stor altan med aftensol, eget køkken med opvaskemaskine" -> balcony, dishwasher
"Værelse i lejlighed med altan og vaskemaskine" -> balcony, washing_machine`;

/** Long enough for the facilities to have been described, short enough to stay fast. */
const MAX_CHARS = 4000;

// The proven pair is bimodal even unchanged, so a long timeout buys nothing;
// samtale.ts learned the same and converts hangs into retries instead.
const CALL_TIMEOUT_MS = 20_000;

function parse(answer: string, allowed: Amenity[]): Amenity[] {
  const said = answer.toLowerCase();
  // Intersected with the mention filter, so the model can only ever narrow what
  // the text already raised — it cannot add a facility the post never named.
  return allowed.filter((a) => new RegExp(`\\b${a}\\b`).test(said));
}

/**
 * The facilities this post promises, or an empty list.
 *
 * Never throws: a provider outage must not fail an extraction that otherwise
 * succeeded, and an empty list is the same thing the page shows for a post that
 * mentions nothing. The cost of a miss is one absent chip, not a wrong one.
 */
export async function judgeAmenities(postText: string): Promise<Amenity[]> {
  const candidates = mentions(postText);
  if (candidates.length === 0) return [];
  try {
    // Imported here rather than at the top so mentions() — the half that
    // carries the guarantee and is worth a unit test — can be exercised without
    // DEEPINFRA_API_KEY, which src/llm.ts exits on at import time.
    const { model } = await import("./llm");
    const { text } = await generateText({
      model,
      system: JUDGE_SYSTEM,
      prompt: postText.slice(0, MAX_CHARS),
      abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    return parse(text, candidates);
  } catch {
    return [];
  }
}
