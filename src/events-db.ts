import { sql } from "./db/pg";
import type { EventRow } from "./events";

/**
 * The database half of the behaviour log: the insert, the prune and the one
 * read /admin/adfaerd makes. The rules for what a row may hold are in
 * events.ts, which stays free of the database so it can be tested bare.
 */

export async function recordEvent(row: EventRow): Promise<void> {
  await sql`
    INSERT INTO events (name, page, view_id, visit_id, visitor_id, country, device, source, host, props)
    VALUES (${row.name}, ${row.page}, ${row.viewId}, ${row.visitId}, ${row.visitorId}, ${row.country}, ${row.device}, ${row.source}, ${row.host}, ${row.props}::jsonb)`;
}

/**
 * A yes arrives after the page it was given on has already logged its view —
 * the question is asked on the first page of the first visit, which is the page
 * a funnel needs most. So the yes carries that page's in-memory view_id, and
 * the rows it already wrote get the visit number now. Bounded to the last two
 * hours and to rows that have none, so a forged view_id can only ever label
 * rows that were anonymous a moment ago with a random number.
 */
export async function linkConsentedView(viewId: string, visitId: string, visitorId: string | null): Promise<void> {
  await sql`
    UPDATE events SET visit_id = ${visitId}, visitor_id = ${visitorId}
     WHERE view_id = ${viewId} AND visit_id IS NULL AND at > now() - interval '2 hours'`;
}

/** Thirteen months, so a month can be read against the same month a year ago. */
export async function pruneEvents(): Promise<number> {
  const rows = await sql`DELETE FROM events WHERE at < now() - interval '13 months'`;
  return (rows as unknown as { count?: number }).count ?? 0;
}

type Count = { key: string; n: number };

export type BehaviourOverview = {
  totals: Record<string, number>;
  views: number;
  lejer: {
    forside: number;
    searched: number;
    opened: number;
    searchedThenOpened: number;
    opslagFromList: number;
    opslag: number;
    facebook: number;
  };
  konto: { bell: number; save: number; saveWithMail: number; locked: number; upgradeView: number; checkout: number; paying: number };
  udlejer: { opret: number; read: number; readOk: number; readSeconds: number | null; publish: number };
  /**
   * The true funnel, one row per VISIT, only for visits whose visitor said yes.
   * Each step counts visits that also passed every step before it.
   */
  besoeg: { visits: number; forside: number; searched: number; opened: number; opslag: number; facebook: number };
  /** Distinct visitor numbers among page views — people who said yes, not everyone. */
  uniqueVisitors: number;
  consent: { yes: number; no: number; shown: number };
  /** Page views per country code, measured rows only. */
  countries: Count[];
  daily: Array<{ day: string; views: number; facebook: number; imported_views: number; imported_facebook: number }>;
  /** Cloudflare's own counts from before the log existed: views and Facebook presses only. */
  history: { rows: number; opslag: number; facebook: number };
  measuredSince: string | null;
  filters: Count[];
  empty: Count[];
  relax: Count[];
  positions: Count[];
  sources: Count[];
  devices: Count[];
  topFacebook: Array<{ id: string; title: string | null; n: number }>;
};

/**
 * Rows tagged props.imported are Cloudflare's history from before the log
 * existed (scripts/import-cloudflare.ts): page views and Facebook presses,
 * nothing else. They count in the totals, the per-day chart, the devices and
 * the most-opened list, and NEVER in the funnel, whose steps between those two
 * were not recorded then — a front-page total without its searches would drag
 * every share down.
 *
 * Everything /admin/adfaerd draws, for one period of Danish days — the same
 * bucket parsePeriod bounds by. One statement per panel, run together.
 */
export async function behaviourOverview(from: string, to: string): Promise<BehaviourOverview> {
  // Written into each statement rather than shared as a fragment: an
  // interpolation inside sql`…` is a bind parameter, never SQL.
  const [totalsRows, funnel, konto, udlejer, daily, filters, empty, relax, positions, sources, devices, top, since, visits, countries] =
    await Promise.all([
      sql<Count[]>`SELECT name AS key, count(*)::int AS n FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date GROUP BY 1`,
      // The linked steps count PAGE LOADS (distinct view_id) rather than
      // events: three searches on one front page are one page that searched.
      sql<
        Array<{ forside: number; searched: number; opened: number; searched_then_opened: number; opslag_from_list: number; opslag: number; facebook: number; opslag_all: number; facebook_all: number; imported: number }>
      >`
        WITH f AS (
          SELECT view_id,
                 bool_or(name = 'view') AS viewed,
                 bool_or(name = 'search') AS searched,
                 bool_or(name = 'open') AS opened
            FROM events
           WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND page = 'forside' AND view_id IS NOT NULL
           GROUP BY view_id
        )
        SELECT (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' AND page = 'forside' AND (props->>'imported') IS NULL)::int AS forside,
               (SELECT count(*) FROM f WHERE searched)::int AS searched,
               (SELECT count(*) FROM f WHERE opened)::int AS opened,
               (SELECT count(*) FROM f WHERE searched AND opened)::int AS searched_then_opened,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' AND page = 'opslag'
                   AND props->>'from' = 'forside')::int AS opslag_from_list,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' AND page = 'opslag' AND (props->>'imported') IS NULL)::int AS opslag,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'facebook' AND (props->>'imported') IS NULL)::int AS facebook,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' AND page = 'opslag')::int AS opslag_all,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'facebook')::int AS facebook_all,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND NOT (props->>'imported') IS NULL)::int AS imported`,
      sql<Array<{ bell: number; save: number; save_mail: number; locked: number; up_view: number; checkout: number; paying: number }>>`
        SELECT count(*) FILTER (WHERE name = 'bell')::int AS bell,
               count(*) FILTER (WHERE name = 'save')::int AS save,
               count(*) FILTER (WHERE name = 'save' AND props->>'mail' = 'true')::int AS save_mail,
               count(*) FILTER (WHERE name = 'bell_locked')::int AS locked,
               count(*) FILTER (WHERE name = 'upgrade' AND props->>'step' = 'view')::int AS up_view,
               count(*) FILTER (WHERE name = 'upgrade' AND props->>'step' = 'checkout')::int AS checkout,
               (SELECT count(*) FROM users WHERE mail_paid_until > now())::int AS paying
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date`,
      sql<Array<{ opret: number; read: number; read_ok: number; read_s: number | null; publish: number }>>`
        SELECT count(DISTINCT view_id) FILTER (WHERE name = 'view')::int AS opret,
               count(DISTINCT view_id) FILTER (WHERE name = 'read')::int AS read,
               count(DISTINCT view_id) FILTER (WHERE name = 'read' AND props->>'ok' = 'true')::int AS read_ok,
               round(avg((props->>'s')::int) FILTER (WHERE name = 'read' AND props->>'ok' = 'true'))::int AS read_s,
               count(DISTINCT view_id) FILTER (WHERE name = 'publish')::int AS publish
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND page = 'opret'`,
      sql<Array<{ day: string; views: number; facebook: number; imported_views: number; imported_facebook: number }>>`
        SELECT ((at AT TIME ZONE 'Europe/Copenhagen')::date)::text AS day,
               count(*) FILTER (WHERE name = 'view')::int AS views,
               count(*) FILTER (WHERE name = 'facebook')::int AS facebook,
               count(*) FILTER (WHERE name = 'view' AND NOT (props->>'imported') IS NULL)::int AS imported_views,
               count(*) FILTER (WHERE name = 'facebook' AND NOT (props->>'imported') IS NULL)::int AS imported_facebook
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date GROUP BY 1 ORDER BY 1`,
      sql<Count[]>`
        SELECT g AS key, count(*)::int AS n
          FROM events, jsonb_array_elements_text(props->'groups') AS g
         WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'search' GROUP BY 1 ORDER BY 2 DESC`,
      // The combination, not each group: "Område + Pris" giving nothing is a
      // different finding from either alone.
      sql<Count[]>`
        SELECT coalesce(nullif((SELECT string_agg(g, ' + ' ORDER BY g) FROM jsonb_array_elements_text(props->'groups') g), ''), '(ingen)') AS key,
               count(*)::int AS n
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'empty' GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
      sql<Count[]>`
        SELECT props->>'group' AS key, count(*)::int AS n
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'relax' AND props->>'group' IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
      sql<Count[]>`
        SELECT CASE WHEN (props->>'pos')::int <= 3 THEN '1-3'
                    WHEN (props->>'pos')::int <= 10 THEN '4-10'
                    WHEN (props->>'pos')::int <= 20 THEN '11-20'
                    WHEN (props->>'pos')::int <= 40 THEN '21-40'
                    ELSE '41+' END AS key,
               count(*)::int AS n
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'open' AND props->>'pos' IS NOT NULL GROUP BY 1`,
      sql<Count[]>`
        SELECT source AS key, count(*)::int AS n
          FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' AND source IS NOT NULL AND source <> 'internal'
         GROUP BY 1 ORDER BY 2 DESC`,
      sql<Count[]>`
        SELECT device AS key, count(*)::int AS n FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' GROUP BY 1 ORDER BY 2 DESC`,
      // A listing's title is its derived headline; the id is any copy's, so it
      // resolves through posts exactly as the redirect did.
      sql<Array<{ id: string; title: string | null; n: number }>>`
        SELECT e.id, max(l.derived->>'title') AS title, e.n
          FROM (SELECT props->>'id' AS id, count(*)::int AS n
                  FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'facebook' AND props->>'id' IS NOT NULL
                 GROUP BY 1 ORDER BY 2 DESC LIMIT 10) e
          LEFT JOIN posts p ON p.legacy_id = e.id
          LEFT JOIN listings l ON l.listing_group = p.listing_group
         GROUP BY e.id, e.n ORDER BY e.n DESC`,
      // When the page started logging for itself — the line under the heading,
      // and the edge between imported history and measured rows. Not bounded
      // by the period: it is a fact about the table.
      sql<Array<{ at: Date | null }>>`
        SELECT min(at) AS at FROM events WHERE name = 'view' AND (props->>'imported') IS NULL`,
      // Per visit: which steps each consented visit reached, then the nested
      // counts — a visit only counts at a step if it also reached the ones
      // before, which is what makes the shares true shares.
      sql<Array<{ visits: number; forside: number; searched: number; opened: number; opslag: number; facebook: number; uniq: number; yes: number; no: number; shown: number }>>`
        WITH v AS (
          SELECT visit_id,
                 bool_or(name = 'view' AND page = 'forside') AS f,
                 bool_or(name = 'search') AS s,
                 bool_or(name = 'open') AS o,
                 bool_or(name = 'view' AND page = 'opslag') AS l,
                 bool_or(name = 'facebook') AS b
            FROM events
           WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND visit_id IS NOT NULL
           GROUP BY visit_id
        )
        SELECT (SELECT count(*) FROM v)::int AS visits,
               (SELECT count(*) FROM v WHERE f)::int AS forside,
               (SELECT count(*) FROM v WHERE f AND s)::int AS searched,
               (SELECT count(*) FROM v WHERE f AND s AND o)::int AS opened,
               (SELECT count(*) FROM v WHERE f AND s AND o AND l)::int AS opslag,
               (SELECT count(*) FROM v WHERE f AND s AND o AND l AND b)::int AS facebook,
               (SELECT count(DISTINCT visitor_id) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'view' AND visitor_id IS NOT NULL)::int AS uniq,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'consent' AND props->>'ans' = 'yes')::int AS yes,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'consent' AND props->>'ans' = 'no')::int AS no,
               (SELECT count(*) FROM events WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date AND name = 'consent_shown')::int AS shown`,
      sql<Count[]>`
        SELECT country AS key, count(*)::int AS n
          FROM events
         WHERE (at AT TIME ZONE 'Europe/Copenhagen')::date BETWEEN ${from}::date AND ${to}::date
           AND name = 'view' AND country IS NOT NULL
         GROUP BY 1 ORDER BY 2 DESC LIMIT 12`,
    ]);

  const totals = Object.fromEntries(totalsRows.map((r) => [r.key, r.n]));
  const f = funnel[0]!;
  const k = konto[0]!;
  const u = udlejer[0]!;
  return {
    totals,
    views: totals.view ?? 0,
    lejer: {
      forside: f.forside,
      searched: f.searched,
      opened: f.opened,
      searchedThenOpened: f.searched_then_opened,
      opslagFromList: f.opslag_from_list,
      opslag: f.opslag,
      facebook: f.facebook,
    },
    konto: {
      bell: k.bell,
      save: k.save,
      saveWithMail: k.save_mail,
      locked: k.locked,
      upgradeView: k.up_view,
      checkout: k.checkout,
      paying: k.paying,
    },
    udlejer: { opret: u.opret, read: u.read, readOk: u.read_ok, readSeconds: u.read_s, publish: u.publish },
    besoeg: (({ visits, forside, searched, opened, opslag, facebook }) => ({ visits, forside, searched, opened, opslag, facebook }))(visits[0]!),
    uniqueVisitors: visits[0]!.uniq,
    consent: { yes: visits[0]!.yes, no: visits[0]!.no, shown: visits[0]!.shown },
    countries,
    daily,
    history: { rows: f.imported, opslag: f.opslag_all, facebook: f.facebook_all },
    measuredSince: since[0]?.at ? new Date(since[0].at).toISOString() : null,
    filters,
    empty,
    relax,
    positions,
    sources,
    devices,
    topFacebook: top,
  };
}
