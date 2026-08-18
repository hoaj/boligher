import { migrate, sql } from "../db/pg";
import { describe } from "../runner";
import { PUBLIC_ORIGIN, escapeHtml, sendMail } from "../mail";
// src/i18n.ts and not src/web/server.ts: importing the server here would start
// Bun.serve inside the cron container and the run would never exit.
import { t, type Lang } from "../i18n";
import { parseFilters, queryListings, type Filters } from "../web/query";
import { FRESH_DAYS } from "../config";

/**
 * The nightly mail step: agent digests first, then stale-listing warnings.
 * Runs inside ingest (between extraction and the usage reading, in its own
 * try/catch — mail being down must never fail a run that already stored
 * posts) and standalone via `bun run notify`.
 */

/** How many listings a digest prints; the rest collapse to one "…og N mere" link. */
const DIGEST_ROWS = 20;

/**
 * SQL-side window per agent. Generous because the diff happens in the query —
 * agent_notified is excluded before LIMIT applies — so this is a safety lid on
 * a first night against a huge corpus, not the dedup mechanism.
 */
const DIGEST_LIMIT = 200;

// The grouping separator follows the mail's language, not the container's:
// "6.500 kr." is 6.5 kr. to an English reader. Same rule as buildFormats() in
// public/konto.html.
const NF: Record<Lang, Intl.NumberFormat> = {
  da: new Intl.NumberFormat("da-DK", { maximumFractionDigits: 0 }),
  en: new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }),
};

interface AgentRow {
  id: string;
  name: string;
  query: string;
  unsubscribe_token: string;
  email: string;
  /** The owner's own choice; null means the welcome step was skipped. */
  lang: Lang | null;
}

/** The fields a digest row prints, out of the full shape() payload. */
interface DigestListing {
  id: string;
  record_type?: unknown;
  neighborhood?: unknown;
  room_sqm?: unknown;
  home_sqm?: unknown;
  title?: unknown;
  derived?: { title?: unknown; rent_all_in_dkk?: unknown };
}

const asString = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/**
 * The language a digest is written in. Unlike the signup and reset mails, this
 * one CAN read the stored choice: the agent belongs to an account that has had
 * the welcome step, and there is no request to take an Accept-Language from.
 */
const langOf = (agent: AgentRow): Lang => agent.lang ?? "da";

/** derived.title is the server-side repaired headline; raw data.title is the fallback. */
const titleOf = (l: DigestListing, lang: Lang): string =>
  asString(l.derived?.title) ?? asString(l.title) ?? t(lang, "digestFallbackTitle");

/** "Nørrebro · 6.500 kr. · 14 kvm" — same figures the card prints. */
function detailsOf(l: DigestListing, lang: Lang): string {
  const parts: string[] = [];
  const hood = asString(l.neighborhood);
  if (hood) parts.push(hood);
  const rent = asNumber(l.derived?.rent_all_in_dkk);
  if (rent !== null) parts.push(`${NF[lang].format(rent)} ${t(lang, "unitKr")}`);
  // A room offer's size is its room, never the whole home — see DISPLAYED_SQM.
  const sqm =
    l.record_type === "room_offer"
      ? asNumber(l.room_sqm)
      : (asNumber(l.room_sqm) ?? asNumber(l.home_sqm));
  if (sqm !== null) parts.push(`${NF[lang].format(sqm)} ${t(lang, "unitSqm")}`);
  return parts.join(" · ");
}

async function sendDigest(agent: AgentRow, listings: DigestListing[]): Promise<void> {
  const lang = langOf(agent);
  const n = listings.length;
  const subject =
    n === 1
      ? t(lang, "digestSubjectOne", { name: agent.name })
      : t(lang, "digestSubjectMany", { n, name: agent.name });

  const shown = listings.slice(0, DIGEST_ROWS);
  const unsubscribeUrl = `${PUBLIC_ORIGIN}/agent/afmeld?token=${encodeURIComponent(agent.unsubscribe_token)}`;
  // The stored query is already URLSearchParams-serialized, so it embeds as-is;
  // only the HTML attribute context needs escaping.
  const matchUrl = `${PUBLIC_ORIGIN}/?${agent.query}`;

  const htmlRows = shown
    .map((l) => {
      const details = detailsOf(l, lang);
      return (
        `<p style="margin: 0 0 0.75rem">` +
        `<a href="${escapeHtml(`${PUBLIC_ORIGIN}/opslag/${encodeURIComponent(l.id)}`)}" style="font-weight: 600">${escapeHtml(titleOf(l, lang))}</a>` +
        (details ? `<br>${escapeHtml(details)}` : "") +
        `</p>`
      );
    })
    .join("");
  const htmlMore =
    n > DIGEST_ROWS
      ? `<p><a href="${escapeHtml(matchUrl)}">${escapeHtml(t(lang, "digestMore", { n: n - DIGEST_ROWS }))}</a></p>`
      : "";
  const html =
    `<div style="font-family: system-ui, sans-serif; line-height: 1.5">` +
    `<p>${escapeHtml(subject)}:</p>` +
    htmlRows +
    htmlMore +
    `<p style="margin-top: 2rem; font-size: 0.875rem; color: #666">` +
    `<a href="${escapeHtml(`${PUBLIC_ORIGIN}/konto`)}">${t(lang, "digestManage")}</a> · ` +
    `<a href="${escapeHtml(unsubscribeUrl)}">${t(lang, "digestUnsubscribe")}</a></p></div>`;

  const textRows = shown
    .map((l) => {
      const details = detailsOf(l, lang);
      return `${titleOf(l, lang)}${details ? `\n${details}` : ""}\n${PUBLIC_ORIGIN}/opslag/${encodeURIComponent(l.id)}`;
    })
    .join("\n\n");
  const textMore = n > DIGEST_ROWS ? `\n\n${t(lang, "digestMore", { n: n - DIGEST_ROWS })}: ${matchUrl}` : "";
  const text =
    `${subject}:\n\n${textRows}${textMore}\n\n` +
    `${t(lang, "digestManage")}: ${PUBLIC_ORIGIN}/konto\n` +
    `${t(lang, "digestUnsubscribe")}: ${unsubscribeUrl}\n`;

  await sendMail({
    to: agent.email,
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  });
}

async function runDigests(): Promise<{ sent: number; failed: number }> {
  // Unverified users are simply skipped, not errors: an agent created before
  // the mail was confirmed starts sending the night the confirmation lands.
  const agents = await sql<AgentRow[]>`
    SELECT a.id, a.name, a.query, a.unsubscribe_token, u.email, u.lang
    FROM agents a
    JOIN users u ON u.id = a.user_id
    WHERE a.active AND u.email_verified AND u.email IS NOT NULL
    ORDER BY a.created_at`;

  let sent = 0;
  let failed = 0;
  for (const agent of agents) {
    try {
      // The stored query was canonicalised at creation, but is parsed with the
      // exact rules the site uses. The view toggles are forced: an agent's
      // criteria are about listings, not about how someone once browsed.
      const filters: Filters = {
        ...parseFilters(new URL(`http://x/?${agent.query}`)),
        includeExpired: false,
        sort: "newest",
        offset: 0,
        limit: DIGEST_LIMIT,
      };
      const { listings } = await queryListings(filters, { excludeNotifiedFor: agent.id });
      if (listings.length === 0) {
        await sql`UPDATE agents SET last_run_at = now() WHERE id = ${agent.id}`;
        continue;
      }

      await sendDigest(agent, listings as DigestListing[]);

      // Only after a successful send, and every returned id — the mail's row
      // cap is presentation only. A send failure tonight means a retry
      // tomorrow, never a listing silently marked as seen.
      const groups = (listings as DigestListing[]).map((l) => ({ grp: l.id }));
      // The array goes to ::jsonb RAW — Bun encodes it, and JSON.stringify
      // would double-encode it into a jsonb string. See src/store.ts.
      await sql`
        INSERT INTO agent_notified (agent_id, listing_group)
        SELECT ${agent.id}, v.grp
        FROM jsonb_to_recordset(${groups}::jsonb) AS v(grp text)
        ON CONFLICT DO NOTHING`;
      await sql`UPDATE agents SET last_run_at = now() WHERE id = ${agent.id}`;
      sent += 1;
    } catch (error) {
      // One broken agent (or one bouncing address) must not cost the rest
      // their night's mail.
      failed += 1;
      console.error(`[notify] agent ${agent.id}: ${describe(error)}`);
    }
  }
  return { sent, failed };
}

interface StaleRow {
  id: string;
  title: string | null;
  email: string;
  lang: Lang | null;
}

/**
 * A live manual listing older than the 14-day freshness window has silently
 * dropped off the site; its owner gets exactly one warning per staleness.
 * `stale_warned_at < p.posted_at` re-arms the mail after a Forny (which moves
 * posted_at forward), so the next lapse warns again.
 */
async function runStaleWarnings(): Promise<{ sent: number; failed: number }> {
  const rows = await sql<StaleRow[]>`
    SELECT ul.listing_group AS id, l.derived->>'title' AS title, u.email, u.lang
    FROM user_listings ul
    JOIN posts p ON p.legacy_id = ul.listing_group
    JOIN users u ON u.id = ul.user_id
    LEFT JOIN listings l ON l.listing_group = ul.listing_group
    WHERE ul.status = 'live'
      AND p.source = 'manual'
      -- Same midnight boundary as isFresh() in query.ts — now()-based drift
      -- would mail "vises ikke længere" while the listing is still visible
      -- until midnight. ::int disambiguates date - $n to date - integer.
      AND p.posted_at < current_date - ${FRESH_DAYS}::int
      AND (ul.stale_warned_at IS NULL OR ul.stale_warned_at < p.posted_at)
      AND u.email_verified AND u.email IS NOT NULL`;

  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const lang = row.lang ?? "da";
      const title = row.title ?? t(lang, "staleMailTitleFallback");
      const kontoUrl = `${PUBLIC_ORIGIN}/konto`;
      const account = t(lang, "myAccount");
      await sendMail({
        to: row.email,
        subject: t(lang, "staleMailSubject", { title }),
        html:
          `<div style="font-family: system-ui, sans-serif; line-height: 1.5">` +
          `<p>${t(lang, "staleMailLine", { title: escapeHtml(title) })} ` +
          `${t(lang, "staleMailFix", { account: `<a href="${escapeHtml(kontoUrl)}">${account}</a>` })}</p></div>`,
        text:
          `${t(lang, "staleMailLine", { title })} ` +
          `${t(lang, "staleMailFix", { account })}: ${kontoUrl}\n`,
      });
      // updated_at rides along: dataVersion() reads max(updated_at) and
      // Postgres does not auto-touch it.
      await sql`
        UPDATE user_listings SET stale_warned_at = now(), updated_at = now()
        WHERE listing_group = ${row.id}`;
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error(`[notify] stale warning ${row.id}: ${describe(error)}`);
    }
  }
  return { sent, failed };
}

export async function runNotify(): Promise<{ digests: number; warnings: number; failed: number }> {
  const digests = await runDigests();
  const warnings = await runStaleWarnings();
  return { digests: digests.sent, warnings: warnings.sent, failed: digests.failed + warnings.failed };
}

// Standalone entry — the ingest imports runNotify() and must not re-run it here.
if (import.meta.main) {
  await migrate();
  const { digests, warnings, failed } = await runNotify();
  console.log(`\n${digests} digests, ${warnings} stale warnings, ${failed} failed`);
  process.exit(failed > 0 && digests + warnings === 0 ? 1 : 0);
}
