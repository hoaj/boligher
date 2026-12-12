import { newId } from "./auth";
import { sql } from "./db/pg";
import type { Lang } from "./i18n";

/**
 * What visitors write in the closing notice (public/lukning.js), read on
 * /admin/adfaerd. The text and its language, nothing about who wrote it: the
 * notice promises the message is anonymous, so a signed-in account is
 * deliberately not stored with it.
 */

export const FEEDBACK_MAX = 2000;

/** The message as stored, or null when there is nothing in it to store. */
export function feedbackText(v: unknown): string | null {
  // Postgres refuses a NUL in text; left in, it would be a 500 on a public route.
  const text = typeof v === "string" ? v.replaceAll("\0", "").trim().slice(0, FEEDBACK_MAX) : "";
  return text || null;
}

export async function saveFeedback(text: string, lang: Lang): Promise<void> {
  await sql`INSERT INTO feedback (id, text, lang) VALUES (${newId("fb")}, ${text}, ${lang})`;
}

export async function listFeedback(): Promise<{
  total: number;
  messages: Array<{ text: string; lang: string; createdAt: string }>;
}> {
  const rows = await sql<Array<{ text: string; lang: string; created_at: Date; total: number }>>`
    SELECT text, lang, created_at, count(*) OVER ()::int AS total
      FROM feedback ORDER BY created_at DESC LIMIT 5000`;
  return {
    total: rows[0]?.total ?? 0,
    messages: rows.map((r) => ({ text: r.text, lang: r.lang, createdAt: r.created_at.toISOString() })),
  };
}
