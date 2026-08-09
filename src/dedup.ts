import type { FacebookGroupPost } from "./types";

/**
 * Below this length we don't trust text equality as a duplicate signal —
 * two unrelated people both posting "Kom og bo med os 🥰" are not the same
 * listing, so short posts fall back to being unique per post id.
 */
const MIN_HASH_LENGTH = 100;

/**
 * The listing body, which is not simply `post.text`.
 *
 * A reshare carries an empty top-level text and the listing on the shared post.
 * A *bump* carries both: a one-line wrapper ("Vi nærmer os deadline!") plus the
 * original listing underneath — dropping either loses information, so keep both
 * with the wrapper first, since that's where updated deadlines get announced.
 */
export function resolveText(post: FacebookGroupPost): string {
  const own = (post.text ?? "").trim();
  const shared = (post.sharedPost?.text ?? "").trim();
  if (own && shared && own !== shared) return `${own}\n\n---\n\n${shared}`;
  return own || shared;
}

/**
 * When the listing was actually written. For a bump or reshare that's the
 * shared post's timestamp — `post.time` is only when someone pushed it back
 * to the top of the feed, so sorting on it makes stale rooms look fresh.
 */
export function resolveListedAt(post: FacebookGroupPost): string | null {
  const shared = post.sharedPost?.time;
  return typeof shared === "string" && shared ? shared : null;
}

/**
 * Collapse the cosmetic differences between two copies of the same listing:
 * casing, whitespace, emoji, zero-width characters and punctuation all vary
 * between an original post and a reshare of it.
 */
export function normalizeText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[​-‍﻿]/g, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[^\p{Letter}\p{Number}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Identity of the *listing*, as opposed to identity of the post.
 * Short or empty posts hash to their own id so they never collapse together.
 */
export function contentHash(post: FacebookGroupPost): string {
  const normalized = normalizeText(resolveText(post));
  if (normalized.length < MIN_HASH_LENGTH) {
    return `post:${post.id ?? post.url ?? normalized}`;
  }
  const digest = new Bun.CryptoHasher("sha256").update(normalized).digest("hex");
  return `text:${digest}`;
}
