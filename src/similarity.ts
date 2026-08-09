/** Word n-gram size. 5 is long enough that shared Danish stock phrases
 * ("vi glæder os til at møde dig") don't by themselves imply a match. */
const SHINGLE_SIZE = 5;

/** Two posts are the same listing above this Jaccard overlap. Tuned against
 * the Småland case: three housemates posting edits of one room description. */
export const SIMILARITY_THRESHOLD = 0.6;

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
