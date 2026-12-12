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
 *
 * The bar is 0.5 because a rewrite is not an edit. The Vanløse case,
 * 2026-08-29: one author cross-posted a flat to four groups, retyped the same
 * sentence in a different word order two minutes later and posted it to the
 * same four groups. Nothing but the order changed — "3 værelses lejlighed i
 * Vanløse hvor 2 af værelserne er til leje" against "3 værelses lejlighed hvor
 * jeg lejer 2 af værelserne og den ligger i Vanløse" — and it scored 0.54,
 * showing the same two rooms as two cards.
 *
 * Measured over 120 days: of the 969 same-author pairs the other rules leave
 * unmerged, five authors clear 0.5 with an identical fingerprint and all five
 * are one home written twice (a word-order retype, two rewrites, a translation
 * pair, and a rækkehus posted twice under the same boligsiden URL). They sit at
 * 0.50, 0.54, 0.61, 0.65 and 0.67. The floor is where it is because the next
 * pair down is 0.467 — two of Rent a Room Copenhagen's own ads, where the
 * template's phone number and zone make the fingerprints match and only the
 * offering differs. Below that, at 0.435, come the same author's two cleaning
 * adverts. The fingerprint cannot separate an agency's product line, so the
 * word bar has to.
 */
export const AUTHOR_SIMILARITY_THRESHOLD = 0.5;

export function wordSet(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter(Boolean));
}

/** Whether the smaller word set is (nearly) contained in the larger. A first
 * draft rewritten five minutes later fails Jaccard on the added lines alone —
 * the Valby case: a draft posted with its "**Facebook-opslag (Dansk)**" header
 * still on it, then reposted three minutes later with the rent, the deposit
 * and two more lines added, scores 0.46 even against the lowered word bar.
 * Every word of the draft survives into the rewrite. Containment barely moves
 * on additions, so it reads the draft⊂rewrite shape Jaccard cannot. The floor
 * keeps a degenerate three-word post from being "contained" in half the
 * corpus; the caller still demands an identical numeric fingerprint, which is
 * what separates a rewrite from the same author's second room at the same
 * rent and a stated size. */
const AUTHOR_CONTAINMENT_THRESHOLD = 0.9;
const MIN_CONTAINMENT_WORDS = 5;

export function containedRewrite(a: Set<string>, b: Set<string>): boolean {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size < MIN_CONTAINMENT_WORDS) return false;
  let shared = 0;
  for (const s of small) if (large.has(s)) shared++;
  return shared / small.size >= AUTHOR_CONTAINMENT_THRESHOLD;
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

/** Dates written numerically — "1/9-2026", "01.09.26", "1/9" — deserve the
 * same excuse as the month-name dates below, but normalizeText strips their
 * separators and mashes them into one junk number ("192026") before
 * numericFingerprint can see them. So they are removed from the RAW text,
 * ahead of normalization. The lookarounds keep thousands separators intact:
 * "15.750" never matches because its final group is three digits wide. */
const NUMERIC_DATE = /(?<!\d)\d{1,2}[\/.–—-]\d{1,2}(?:[\/.–—-]\d{2,4})?(?!\d)/g;

export function stripNumericDates(raw: string): string {
  return raw.replace(NUMERIC_DATE, " ");
}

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
 * Measured over 120 days of the corpus: of the 738 same-author pairs the rules
 * above leave unmerged, 10 clear this bar across 4 authors and all 10 are the
 * same home posted twice. Seven numbers was clean too; the floor sits at eight
 * to keep a step of margin from six, where one agency's room ads flood in.
 */
const FINGERPRINT_MIN_SIZE = 8;
const FINGERPRINT_THRESHOLD = 0.7;

export function sameByNumbers(a: Set<string>, b: Set<string>): boolean {
  if (Math.min(a.size, b.size) < FINGERPRINT_MIN_SIZE) return false;
  return jaccard(a, b) >= FINGERPRINT_THRESHOLD;
}

/**
 * Every number in the text plus the months it names, "maj" and "May" alike. The
 * dates numericFingerprint() excuses count here: one flat let in January and
 * again in May is two offers, whatever the photos say.
 */
export function datedFingerprint(normalized: string): Set<string> {
  const out = new Set<string>();
  for (const token of normalized.split(" ")) {
    for (const digits of token.match(/\d+/g) ?? []) out.add(digits);
    if (MONTHS.has(token)) out.add(token.slice(0, 3).replace("maj", "may").replace("okt", "oct"));
  }
  return out;
}

/**
 * The same photos on two posts by one author, with the same numbers and dates
 * in the text. The Frederiksberg case, 2026-12-12: a flat posted in Danish and
 * in English three minutes apart, five identical photos, but only six distinct
 * numbers — under sameByNumbers' floor, which has to stay where it is.
 *
 * The photos alone are not enough. Of the four same-author pairs sharing a
 * photo on the site that day, three were separate offers: one studio let for
 * two different periods, another at two rents, and a flatshare's two rooms.
 * So the text has to agree completely, on enough numbers to say which home it
 * is (two rooms in one flat are photographed alike and may state no number at
 * all), and one shared photo, which can be an agency's picture of the
 * building, does not count.
 */
const PHOTO_THRESHOLD = 0.5;
const MIN_SHARED_PHOTOS = 2;
const PHOTO_MIN_NUMBERS = 4;

export interface PhotoPrint {
  photos: Set<string>;
  nums: Set<string>;
  dated: Set<string>;
}

export function sameByPhotos(a: PhotoPrint, b: PhotoPrint): boolean {
  if (a.nums.size < PHOTO_MIN_NUMBERS || !sameSet(a.dated, b.dated)) return false;
  const shared = [...a.photos].filter((hash) => b.photos.has(hash)).length;
  return shared >= MIN_SHARED_PHOTOS && jaccard(a.photos, b.photos) >= PHOTO_THRESHOLD;
}
