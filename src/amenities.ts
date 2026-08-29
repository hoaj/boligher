import { generateText } from "ai";

export type Amenity = "balcony" | "terrace" | "washing_machine" | "dishwasher";

export const AMENITIES: Amenity[] = ["balcony", "terrace", "washing_machine", "dishwasher"];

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
  // Two subjects, not one label over both: a Dane who writes "altan" means the
  // platform on the facade, and one who writes "terrasse" means ground or roof
  // level. Of the 236 visible lejemål, 60 name only an altan and 17 only a
  // terrasse, so a combined chip was telling three quarters of them the wrong
  // half. Which one a post actually offers is the judge's call.
  balcony: /altan|balcon(?:y|ies)/i,
  terrace: /terrasse|terrace|\bpatio\b/i,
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
 * It also decides altan vs terrasse, which is the same kind of question: the
 * words are not synonyms, and the post's own choice of word is the evidence.
 *
 * A PLAIN generateText, never a schema field. Probed on the real pair the day
 * this shipped: the proven prompt+schema answered 3 of 4 posts in 10-15 s,
 * while the same schema with one `amenities` enum array added answered 1 of 4
 * and timed out on three. That is the stall CLAUDE.md documents, reproduced —
 * so the judgement rides its own unconstrained call, the way the opret chat's
 * reply already does.
 */
const JUDGE_SYSTEM = `You decide which facilities come with a specific Danish rental.

Answer with a comma-separated list drawn ONLY from: balcony, terrace,
washing_machine, dishwasher.
If none qualify, answer exactly: none
Write nothing else — no explanation, no punctuation beyond the commas.

Include an item ONLY if the tenant of THIS listing gets it. Specifically:

balcony — an altan or balcony: a railed platform projecting from the facade,
belonging to the home being let, or to the shared flat a room is let in. NOT a
"fransk altan" / French balcony, which is a door or window with a railing across
it and cannot be stood on. NOT a balcony described as belonging to someone
else's room.

terrace — a terrasse, patio or roof terrace the home itself has, or has private
use of, at ground or roof level.

balcony and terrace are DIFFERENT things and are never both reported for one and
the same outdoor area. Choose the word the post uses.

Return both ONLY when the post describes two separate areas — an altan in one
place and a terrasse in another. When it writes "altan/terrasse" or "altan eller
terrasse" it is naming ONE area and declining to say which kind, so answer
balcony alone; two chips there would promise the tenant both.

For both: NOT one belonging to the building, the housing association or the
neighbours — a fælles tagterrasse, a shared gårdhave, a communal courtyard or a
garden the whole property uses is not this home's.

washing_machine — a washing machine inside the home. NOT a shared laundry room,
vaskeri, vaskekælder or basement machine, and not a laundrette nearby.

dishwasher — a dishwasher in the home's own kitchen.

If the post is unclear about whether the facility is the home's own, leave it
out. Silence and doubt are both "not stated".

A whole home with "access to" a roof terrace is being offered the building's,
not its own. A ROOM let in a shared flat is different: the flat's own altan or
terrasse counts, because that is the home the tenant moves into.

Worked examples — each line is a whole post, and the answer is every item that
qualifies in it:

"Der er adgang til fælles vaskeri i kælderen" -> none
"Perfekt 2-værelses lejlighed med fransk altan" -> none
"Modern apartment with lots of light and access to a rooftop terrace" -> none
"Hyggelig 1-værelses med seperat køkken, toilet, entré og tagterrasse" -> terrace
"Lejligheden er nybyggeri og har vaskemaskine, tørretumbler og opvaskemaskine" -> washing_machine, dishwasher
"Stor altan med aftensol, eget køkken med opvaskemaskine" -> balcony, dishwasher
"Værelse i lejlighed med adgang til fælles stue, køkken og altan" -> balcony
"Lejligheden er 68 m2 med egen terrasse ud til fælles areal" -> terrace
"107 m² · 3 værelser · Elevator · Egen altan/terrasse" -> balcony
"Værelse med egen terrasse. Lejligheden har stor altan ud til kanalen" -> balcony, terrace`;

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
      // A classification, not prose. At the default temperature the same post
      // came back with three facilities on one run and one on the next, so a
      // re-extraction could silently change what a card promises; at 0 the
      // answer is the same every time it is asked.
      temperature: 0,
      abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    return parse(text, candidates);
  } catch {
    return [];
  }
}
