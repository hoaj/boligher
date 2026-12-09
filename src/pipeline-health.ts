/**
 * Is the ingest pipeline broken? Served to anyone at /api/health/ingest, which
 * .github/workflows/pipeline-watch.yml reads every hour: "broken" opens the
 * issue labelled `pipeline-crash` that starts the fixer (fixer/README.md),
 * "healthy" closes it, and "unsure" leaves it as it is. Public, so the reason
 * never carries a run's error text: the fixer reads that behind the admin key.
 *
 * Broken is two bad runs in a row, or no run for two hours. One is not
 * enough: a deploy kills the run in flight, and one bad cycle is often the
 * provider having a minute.
 */
export type Run = {
  startedAt: string;
  finishedAt: string | null;
  ok: boolean;
  groupsOk: number;
  groupsFailed: number;
};

export type Health = { state: "broken" | "healthy" | "unsure"; reason: string };

const MINUTE = 60_000;
/** Dockerfile.worker kills a run after 45 minutes; one still unfinished after 50 was killed. */
const KILLED_AFTER = 50 * MINUTE;
/** The cron is hourly, so this is two slots missed. */
const SILENT_AFTER = 120 * MINUTE;

/** What was wrong with a settled run, or null when nothing was. */
export function fault(run: Run): string | null {
  if (!run.finishedAt) return "the run was killed before it finished";
  if (!run.ok) return "the run failed";
  if (run.groupsOk === 0 && run.groupsFailed > 0) return "every Facebook group failed";
  return null;
}

export function health(runs: Run[], now: number): Health {
  const sorted = [...runs].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const last = sorted.at(-1);
  if (!last || now - Date.parse(last.startedAt) > SILENT_AFTER) {
    return { state: "broken", reason: last ? `no ingest run has started since ${last.startedAt}` : "no ingest run in the log" };
  }
  const settled = sorted.filter((r) => r.finishedAt || now - Date.parse(r.startedAt) > KILLED_AFTER);
  const latest = settled.at(-1);
  const before = settled.at(-2);
  if (!latest) return { state: "unsure", reason: "no settled run yet" };
  const latestFault = fault(latest);
  if (!latestFault) return { state: "healthy", reason: `the run of ${latest.startedAt} was fine` };
  const beforeFault = before ? fault(before) : null;
  if (beforeFault) return { state: "broken", reason: `two runs in a row went wrong; the last (${latest.startedAt}): ${latestFault}` };
  return { state: "unsure", reason: `one run went wrong (${latest.startedAt}): ${latestFault}` };
}
