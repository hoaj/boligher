/** Word n-gram size. 5 is long enough that shared Danish stock phrases
 * ("vi glæder os til at møde dig") don't by themselves imply a match. */
const SHINGLE_SIZE = 5;

/** Two posts are the same listing above this Jaccard overlap. Tuned against
 * the Småland case: three housemates posting edits of one room description. */
export const SIMILARITY_THRESHOLD = 0.6;

/**
 * Word-level Jaccard for two posts by the same author. Shingles are too
 * brittle for short texts — one edited word in a 14-word post kills half its
 * 5-grams (the Sydhavn case: the same one-month sublet cross-posted to four
 * groups with only the date changed scored 0.33). Word overlap barely moves
 * on such an edit, so the same-author rule reads it instead.
 */
export const AUTHOR_SIMILARITY_THRESHOLD = 0.75;

export function wordSet(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter(Boolean));
}

const MONTHS = new Set(
  (
    "januar februar marts april maj juni juli august september oktober november december " +
    "january february march may june july october " +
    "jan feb mar apr jun jul aug sep sept okt oct nov dec"
  ).split(" "),
);

/** A day-of-month or year sitting next to a month name — date arithmetic an
 * edited repost is allowed to change without becoming a different listing. */
const isDatePart = (token: string): boolean => {
  if (!/^\d+$/.test(token)) return false;
  const n = Number(token);
  return n <= 31 || (n >= 1900 && n <= 2099);
};

/**
 * The numbers that identify a listing: rent, room count, square metres,
 * postcode. Word overlap alone cannot tell "same sublet, new date" from an
 * agency template where only the price differs — the dry run against real
 * data showed both at ~0.85 word Jaccard. What separates them is that in the
 * true duplicates the differing token is a date, so numbers adjacent to a
 * month name are dropped before comparing.
 */
export function numericFingerprint(normalized: string): Set<string> {
  const tokens = normalized.split(" ").filter(Boolean);
  const skip = new Set<number>();
  for (let i = 0; i < tokens.length; i++) {
    if (!MONTHS.has(tokens[i]!)) continue;
    if (i > 0 && isDatePart(tokens[i - 1]!)) skip.add(i - 1);
    if (i + 1 < tokens.length && isDatePart(tokens[i + 1]!)) skip.add(i + 1);
  }
  const out = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    if (skip.has(i)) continue;
    for (const digits of tokens[i]!.match(/\d+/g) ?? []) out.add(digits);
  }
  return out;
}

export function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

export function shingles(normalized: string): Set<string> {
  const words = normalized.split(" ").filter(Boolean);
  if (words.length < SHINGLE_SIZE) return new Set(words.length ? [words.join(" ")] : []);
  const out = new Set<string>();
  for (let i = 0; i <= words.length - SHINGLE_SIZE; i++) {
    out.add(words.slice(i, i + SHINGLE_SIZE).join(" "));
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const s of small) if (large.has(s)) shared++;
  return shared / (a.size + b.size - shared);
}

/** Minimal union-find, so a chain of pairwise matches collapses to one cluster. */
export class UnionFind {
  private parent = new Map<string, string>();

  find(x: string): string {
    let root = this.parent.get(x) ?? x;
    if (root === x) {
      this.parent.set(x, x);
      return x;
    }
    root = this.find(root);
    this.parent.set(x, root);
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

/**
 * The same author retyping one listing — translated to English, or simply
 * rewritten from scratch — keeps its numbers and almost nothing else. The
 * Danish and English copies of the Nordhavn flat share no 5-gram at all and
 * 7% of their words, so neither rule above can see them; rent, deposit,
 * square metres and walking distances do not translate, so the fingerprint
 * does. Same author only: two strangers quoting one building's price list is
 * not one listing.
 *
 * Two guards keep this from swallowing honest posts, because a wrong merge
 * hides a real home behind another one. The fingerprint has to be big enough
 * to be rare — an agency's room ads carry six or seven numbers and every ad
 * matches every other ad, so below eight a fingerprint identifies a template
 * and not a home. And the test is overlap rather than equality, because
 * someone retyping an ad introduces a typo: the Nordhavn post asks 36.500 kr.
 * deposit in Danish and 36.250 in English.
 *
 * Measured over 120 days of the corpus: of 1847 same-author pairs inside the
 * window, 14 clear this bar and all 14 are the same home posted twice. The
 * next rung down (seven numbers) admits an agency that reposts a dozen
 * different rooms at one price.
 */
const FINGERPRINT_MIN_SIZE = 8;
const FINGERPRINT_THRESHOLD = 0.7;

export function sameByNumbers(a: Set<string>, b: Set<string>): boolean {
  if (Math.min(a.size, b.size) < FINGERPRINT_MIN_SIZE) return false;
  return jaccard(a, b) >= FINGERPRINT_THRESHOLD;
}
