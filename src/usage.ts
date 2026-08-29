import { sql } from "./db/pg";
import { CLOUDFLARE_ACCOUNT_ID, RAILWAY_WORKSPACE_ID } from "./config";

/**
 * Usage collection for the /forbrug dashboard. Every provider is fetched
 * independently and failures are reported per provider, because the most
 * likely failure — a token missing from one service's environment — should
 * cost one card on the dashboard, not the whole reading.
 *
 * Each snapshot carries `totalUsd`: the provider's own cumulative consumption
 * counter (cycle-to-date for Apify and Railway, account-lifetime for
 * DeepInfra). The dashboard turns those counters into daily spend by diffing
 * one snapshot per day, so the collector never needs a daily API — which
 * DeepInfra does not offer.
 */

export type ProviderKey = "apify" | "deepinfra" | "railway" | "cloudflare" | "fx";

export type ProviderSnapshot = {
  provider: ProviderKey;
  capturedAt: string;
  data: Record<string, unknown>;
};

export type CollectResult = {
  snapshots: ProviderSnapshot[];
  errors: Array<{ provider: ProviderKey; error: string }>;
};

async function getJson(url: string, headers: Record<string, string>): Promise<any> {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 200);
    throw new Error(`${response.status} ${url}: ${body}`);
  }
  return response.json();
}

/* ---------- Apify ---------- */

async function fetchApify(): Promise<Record<string, unknown>> {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error("APIFY_TOKEN mangler i miljøet");
  const headers = { authorization: `Bearer ${token}` };

  const limits = (await getJson("https://api.apify.com/v2/users/me/limits", headers)).data;
  const me = (await getJson("https://api.apify.com/v2/users/me", headers)).data;
  // The monthly endpoint names a cycle by the month it *ends* in: the cycle
  // anchors on the signup day, so Aug 9 – Sep 8 is date=2026-09.
  const cycleEnd: string = limits.monthlyUsageCycle.endAt;
  const monthly = (
    await getJson(
      `https://api.apify.com/v2/users/me/usage/monthly?date=${cycleEnd.slice(0, 7)}`,
      headers,
    )
  ).data;

  const serviceUsd = (entry: any) =>
    Number(entry?.amountAfterVolumeDiscountUsd ?? entry?.baseAmountUsd ?? 0);

  return {
    totalUsd: Number(limits.current.monthlyUsageUsd),
    creditUsd: Number(me.plan?.monthlyUsageCreditsUsd ?? 0),
    // Two numbers, equal at $29 until Aug 2026 and now not: the credit is what
    // the subscription covers, the limit is where Apify actually stops runs.
    // Spend between them is real money billed on top of the plan.
    limitUsd: Number(limits.limits?.maxMonthlyUsageUsd ?? 0),
    isPaying: Boolean(me.isPaying),
    cycleStart: limits.monthlyUsageCycle.startAt,
    cycleEnd,
    daily: (monthly.dailyServiceUsages ?? []).map((day: any) => ({
      date: String(day.date).slice(0, 10),
      usd: Number(day.totalUsageCreditsUsd ?? 0),
    })),
    services: Object.entries(monthly.monthlyServiceUsage ?? {})
      .map(([name, entry]) => ({ name, usd: serviceUsd(entry) }))
      .filter((service) => service.usd >= 0.0001)
      .sort((a, b) => b.usd - a.usd),
  };
}

/**
 * Copies Apify's run log into apify_runs. The usage API cannot price a post:
 * it meters PAID_ACTORS_PER_EVENT in dollars (quantity == USD at $1/unit),
 * so the billed post count only exists per run, in chargedEventCounts — and
 * Apify forgets runs after its retention window. Stored here, the dashboard
 * can divide spend by posts for any period.
 */
async function syncApifyRuns(): Promise<void> {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error("APIFY_TOKEN mangler i miljøet");
  const headers = { authorization: `Bearer ${token}` };

  // Runs already stored are revisited six hours back: one may still have been
  // RUNNING at the last sync, and its charges grow until it ends. Six, not the
  // three days this used to be, because the collector runs every cycle now and
  // a run is finished or aborted within waitSecs — revisiting three days of
  // final runs sixteen times a day is ~480 detail GETs per cycle for numbers
  // that cannot move. A gap is still covered: the floor hangs off the newest
  // run STORED, so a worker that was down for a day resumes from where it
  // stopped rather than from six hours ago.
  const [newest] = await sql<Array<{ floor: string | null }>>`
    SELECT (max(started_at) - interval '6 hours')::text AS floor FROM apify_runs`;
  const floor = newest?.floor ? Date.parse(newest.floor) : 0;

  const pending: Array<{ id: string }> = [];
  for (let offset = 0; ; offset += 100) {
    const page = (
      await getJson(`https://api.apify.com/v2/actor-runs?desc=true&limit=100&offset=${offset}`, headers)
    ).data.items as Array<{ id: string; startedAt: string }>;
    pending.push(...page.filter((run) => Date.parse(run.startedAt) >= floor));
    if (page.length < 100 || page.some((run) => Date.parse(run.startedAt) < floor)) break;
    if (offset >= 900) break; // a first sync stops at the API's own retention long before this
  }

  for (let i = 0; i < pending.length; i += 8) {
    await Promise.all(
      pending.slice(i, i + 8).map(async (run) => {
        // Only the run detail carries chargedEventCounts, not the list.
        const detail = (await getJson(`https://api.apify.com/v2/actor-runs/${run.id}`, headers)).data;
        await sql`
          INSERT INTO apify_runs (run_id, started_at, status, posts, usd)
          VALUES (${detail.id}, ${detail.startedAt}, ${detail.status},
                  ${Number(detail.chargedEventCounts?.post ?? 0)},
                  ${Number(detail.usageTotalUsd ?? 0)})
          ON CONFLICT (run_id) DO UPDATE
            SET status = EXCLUDED.status, posts = EXCLUDED.posts, usd = EXCLUDED.usd`;
      }),
    );
  }
}

/* ---------- DeepInfra ---------- */

async function fetchDeepinfra(): Promise<Record<string, unknown>> {
  const token = process.env.DEEPINFRA_API_KEY;
  if (!token) throw new Error("DEEPINFRA_API_KEY mangler i miljøet");
  const headers = { authorization: `Bearer ${token}` };

  // The usage API only buckets by calendar month ("YYYY.MM"; timestamps are
  // rejected despite the docs). Ask for the current month first to learn the
  // account's first month, then widen so the lifetime total is right.
  let usage = await getJson("https://api.deepinfra.com/payment/usage?from=current", headers);
  const initial: string | undefined = usage.initial_month;
  if (initial && !usage.months?.some((m: any) => m.period === initial)) {
    usage = await getJson(
      `https://api.deepinfra.com/payment/usage?from=${initial}&to=current`,
      headers,
    );
  }

  const months = (usage.months ?? []).map((month: any) => ({
    period: month.period,
    usd: Number(month.total_cost) / 100,
    items: (month.items ?? [])
      .map((item: any) => ({
        model: item.model?.model_name ?? "ukendt",
        type: item.pricing_type,
        units: Number(item.units),
        usd: Number(item.cost) / 100,
      }))
      .sort((a: any, b: any) => b.usd - a.usd),
  }));

  const invoices = (await getJson("https://api.deepinfra.com/payment/invoices", headers))
    .invoices as any[];
  const prepaidUsd = (invoices ?? [])
    .filter((invoice) => invoice.status === "paid")
    .reduce((sum, invoice) => sum + Number(invoice.total) / 100, 0);
  const consumedUsd = months.reduce((sum: number, month: any) => sum + month.usd, 0);

  return {
    totalUsd: consumedUsd,
    prepaidUsd,
    balanceUsd: prepaidUsd - consumedUsd,
    months,
  };
}

/* ---------- Railway ---------- */

/**
 * Railway Hobby metered rates, Aug 2026: $20/vCPU/mo, $10/GB RAM/mo,
 * $0.15/GB volume/mo, $0.05/GB egress. The usage API reports minutes-based
 * units (vCPU-minutes, GB-minutes), and a metered month is 43 200 minutes.
 * Only the per-service split uses these; the headline number comes from
 * Railway's own dollar counter.
 */
const RAILWAY_MINUTES_PER_MONTH = 43_200;
const RAILWAY_RATES: Record<string, number> = {
  CPU_USAGE: 20 / RAILWAY_MINUTES_PER_MONTH,
  MEMORY_USAGE_GB: 10 / RAILWAY_MINUTES_PER_MONTH,
  DISK_USAGE_GB: 0.15 / RAILWAY_MINUTES_PER_MONTH,
  NETWORK_TX_GB: 0.05,
};

async function railwayToken(): Promise<string> {
  if (process.env.RAILWAY_API_TOKEN) return process.env.RAILWAY_API_TOKEN;
  // Local development: the CLI's session token. In a container the file simply
  // does not exist and the env var is the only path.
  try {
    const config = await Bun.file(`${process.env.HOME}/.railway/config.json`).json();
    if (config.user?.accessToken) return config.user.accessToken;
  } catch {
    // fall through to the error below
  }
  throw new Error("RAILWAY_API_TOKEN mangler i miljøet");
}

async function railwayQuery(token: string, query: string, variables: Record<string, unknown>) {
  const response = await fetch("https://backboard.railway.com/graphql/v2", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await response.json()) as { data?: any; errors?: Array<{ message: string }> };
  if (json.errors?.length) {
    throw new Error(`Railway API: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  return json.data;
}

async function fetchRailway(): Promise<Record<string, unknown>> {
  const token = await railwayToken();

  const customerData = await railwayQuery(
    token,
    `query($id: String!) { workspace(workspaceId: $id) { customer {
      currentUsage remainingUsageCreditBalance isTrialing trialDaysRemaining
      billingPeriod { start end }
    } } }`,
    { id: RAILWAY_WORKSPACE_ID },
  );
  const customer = customerData.workspace.customer;

  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const usageData = await railwayQuery(
    token,
    `query($id: String!, $m: [MetricMeasurement!]!, $s: DateTime!) {
      usage(workspaceId: $id, measurements: $m, startDate: $s, groupBy: [SERVICE_ID]) {
        measurement value tags { serviceId }
      }
    }`,
    { id: RAILWAY_WORKSPACE_ID, m: Object.keys(RAILWAY_RATES), s: since },
  );

  // Service names live behind a separate query that needs broader access than
  // the usage one; short ids are an acceptable fallback on the dashboard.
  const names = new Map<string, string>();
  try {
    const projects = await railwayQuery(
      token,
      `query($id: String!) { workspace(workspaceId: $id) { projects { edges { node {
        services { edges { node { id name } } }
      } } } } }`,
      { id: RAILWAY_WORKSPACE_ID },
    );
    for (const project of projects.workspace.projects.edges ?? []) {
      for (const service of project.node.services.edges ?? []) {
        names.set(service.node.id, service.node.name);
      }
    }
  } catch {
    // ids it is
  }

  const perService = new Map<string, number>();
  for (const row of usageData.usage ?? []) {
    const id = row.tags.serviceId ?? "ukendt";
    const rate = RAILWAY_RATES[row.measurement] ?? 0;
    perService.set(id, (perService.get(id) ?? 0) + row.value * rate);
  }

  return {
    totalUsd: Number(customer.currentUsage),
    creditLeftUsd: Number(customer.remainingUsageCreditBalance),
    isTrialing: Boolean(customer.isTrialing),
    trialDaysRemaining: customer.trialDaysRemaining,
    periodStart: customer.billingPeriod?.start ?? null,
    periodEnd: customer.billingPeriod?.end ?? null,
    services: [...perService.entries()]
      .map(([id, usd]) => ({ name: names.get(id) ?? id.slice(0, 8), usd }))
      .sort((a, b) => b.usd - a.usd),
  };
}

/* ---------- Cloudflare ---------- */

/**
 * The zone is on the Free plan, so there is no billing to read — totalUsd
 * stays 0 and keeps the provider in the daily-spend machinery. What the card
 * shows instead is traffic. The token is account-scoped with no zone
 * permissions, so zone analytics is denied; the account-level overview
 * dataset covers it, because the account holds exactly one zone.
 */
async function fetchCloudflare(): Promise<Record<string, unknown>> {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN mangler i miljøet");

  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      query: `query($acct: String!, $start: Date!, $end: Date!) {
        viewer { accounts(filter: {accountTag: $acct}) {
          httpRequestsOverviewAdaptiveGroups(
            filter: {date_geq: $start, date_leq: $end}, limit: 40, orderBy: [date_ASC]
          ) {
            dimensions { date }
            sum { requests cachedRequests bytes cachedBytes }
          } } } }`,
      // The Free plan rejects ranges wider than 4w4d, so 30 days is the roof.
      variables: {
        acct: CLOUDFLARE_ACCOUNT_ID,
        start: day(Date.now() - 30 * 86_400_000),
        end: day(Date.now()),
      },
    }),
  });
  const json = (await response.json()) as { data?: any; errors?: Array<{ message: string }> };
  if (json.errors?.length) {
    throw new Error(`Cloudflare API: ${json.errors.map((e) => e.message).join("; ")}`);
  }

  const groups = json.data?.viewer?.accounts?.[0]?.httpRequestsOverviewAdaptiveGroups ?? [];
  return {
    totalUsd: 0,
    plan: "Free",
    daily: groups.map((group: any) => ({
      date: group.dimensions.date,
      requests: Number(group.sum.requests),
      cachedRequests: Number(group.sum.cachedRequests),
      bytes: Number(group.sum.bytes),
      cachedBytes: Number(group.sum.cachedBytes),
    })),
  };
}

/* ---------- exchange rate ---------- */

/**
 * The providers all bill USD; the dashboard offers DKK as a view. ECB daily
 * fixing via frankfurter.app — keyless, and a day-old rate is plenty for a
 * cost readout. Stored like a provider so the last known rate survives a
 * failed fetch and a restart.
 */
async function fetchFx(): Promise<Record<string, unknown>> {
  const json = await getJson("https://api.frankfurter.app/latest?from=USD&to=DKK", {});
  const rate = Number(json?.rates?.DKK);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Ingen USD/DKK-kurs i svaret");
  return { usdToDkk: rate, source: "ECB", date: json.date };
}

/* ---------- collection and reads ---------- */

const FETCHERS: Record<ProviderKey, () => Promise<Record<string, unknown>>> = {
  apify: fetchApify,
  deepinfra: fetchDeepinfra,
  railway: fetchRailway,
  cloudflare: fetchCloudflare,
  fx: fetchFx,
};

export async function collectUsage(): Promise<CollectResult> {
  const providers = Object.keys(FETCHERS) as ProviderKey[];
  const settled = await Promise.allSettled(providers.map((provider) => FETCHERS[provider]()));

  const snapshots: ProviderSnapshot[] = [];
  const errors: CollectResult["errors"] = [];
  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i]!;
    const result = settled[i]!;
    if (result.status === "rejected") {
      errors.push({ provider, error: String(result.reason?.message ?? result.reason) });
      continue;
    }
    snapshots.push({ provider, capturedAt: new Date().toISOString(), data: result.value });
  }

  for (const snapshot of snapshots) {
    // The object goes in raw: Bun already JSON-encodes a parameter bound to a
    // ::jsonb cast, so stringifying here would double-encode (see store.ts).
    await sql`
      INSERT INTO usage_snapshots (provider, data)
      VALUES (${snapshot.provider}, ${snapshot.data as unknown}::jsonb)`;
  }

  // Separate from the snapshot fetch so a failed sync costs a visible error
  // on the Apify card, not the meter reading itself.
  try {
    await syncApifyRuns();
  } catch (error) {
    errors.push({ provider: "apify", error: `Run-log: ${String((error as Error).message ?? error)}` });
  }

  return { snapshots, errors };
}

export type UsagePayload = {
  latest: Partial<Record<ProviderKey, ProviderSnapshot>>;
  history: Array<{ provider: ProviderKey; day: string; totalUsd: number }>;
  /** Billed scraper activity per day inside the period, from apify_runs. */
  scrape: Array<{ day: string; runs: number; posts: number; usd: number }>;
  /** Where the run log begins — the period may reach further back than it. */
  scrapeSince: string | null;
};

export async function usagePayload(period: { from: string; to: string }): Promise<UsagePayload> {
  const latestRows = await sql<
    Array<{ provider: ProviderKey; captured_at: string; data: Record<string, unknown> }>
  >`
    SELECT DISTINCT ON (provider) provider, captured_at, data
    FROM usage_snapshots
    ORDER BY provider, captured_at DESC`;

  // One reading per provider per day feeds the daily-spend chart; the last of
  // the day wins so a manual refresh after the cron doesn't double a bar. The
  // window opens one day before the period: most providers only expose a
  // running counter, so the period's first day needs the previous reading as
  // its diff baseline.
  //
  // The day is the Danish one throughout — label, bound and the DISTINCT ON key
  // that decides which reading is "the last of the day"; see ingestRuns() in
  // src/admin.ts for the trap. All three have to name the same day or the
  // baseline diff is taken against a reading from another bar.
  const historyRows = await sql<
    Array<{ provider: ProviderKey; day: string; total_usd: string | null }>
  >`
    SELECT DISTINCT ON (provider, (captured_at AT TIME ZONE 'Europe/Copenhagen')::date)
      provider,
      to_char(captured_at AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS day,
      data->>'totalUsd' AS total_usd
    FROM usage_snapshots
    WHERE (captured_at AT TIME ZONE 'Europe/Copenhagen')::date
          BETWEEN ${period.from}::date - 1 AND ${period.to}::date
    ORDER BY provider, (captured_at AT TIME ZONE 'Europe/Copenhagen')::date, captured_at DESC`;

  const scrapeRows = await sql<
    Array<{ day: string; runs: number; posts: number; usd: string }>
  >`
    SELECT to_char(started_at AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS day,
      count(*)::int AS runs, sum(posts)::int AS posts, sum(usd) AS usd
    FROM apify_runs
    WHERE (started_at AT TIME ZONE 'Europe/Copenhagen')::date
          BETWEEN ${period.from}::date AND ${period.to}::date
    GROUP BY 1
    ORDER BY 1`;
  const [logStart] = await sql<Array<{ since: string | null }>>`
    SELECT to_char(min(started_at) AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD') AS since FROM apify_runs`;

  const latest: UsagePayload["latest"] = {};
  for (const row of latestRows) {
    latest[row.provider] = {
      provider: row.provider,
      capturedAt: new Date(row.captured_at).toISOString(),
      data: row.data,
    };
  }

  return {
    latest,
    history: historyRows.map((row) => ({
      provider: row.provider,
      day: row.day,
      totalUsd: Number(row.total_usd ?? 0),
    })),
    scrape: scrapeRows.map((row) => ({
      day: row.day,
      runs: row.runs,
      posts: row.posts,
      usd: Number(row.usd ?? 0),
    })),
    scrapeSince: logStart?.since ?? null,
  };
}
