/**
 * Did a deploy fail? Railway posts every deployment event of the project to
 * /api/hooks/railway (DEPLOY.md, "Deploy webhook"), which keeps each
 * production service's latest event in `deploy_status`. Served to anyone at
 * /api/health/deploy, which .github/workflows/ops-watch.yml reads every hour:
 * "broken" opens the issue labelled `ops-failure` that starts the fixer
 * (fixer/README.md), "healthy" closes it.
 *
 * Only a failed deploy counts. A crashed web or worker is pipeline-watch's:
 * the site stops answering, or the runs stop. Railway keeps the last good
 * deployment running when a new one fails, so a failed deploy breaks nothing
 * you can see, and the fix waits on main undeployed until someone looks.
 */
import type { Health } from "./pipeline-health";

export type DeployEvent = { service: string; status: string; at: string };

/**
 * The events that settle whether a service's last deploy got through. All the
 * others are ignored, above all a crash or a finished cron run: they come from
 * the deployment still running, the old one when a new one failed, and must not
 * clear that failure.
 */
const DEPLOYED = new Set(["deployed", "success"]);

/**
 * A Railway webhook payload's production deployment event that failed or got
 * through, or null for any other. The status is the type's suffix ("Deployment.failed" -> "failed"):
 * Railway's documented example carries a `details.status` that contradicts its
 * own type, so the type is the one to trust.
 */
export function deployEvent(payload: unknown, now: number): DeployEvent | null {
  const p = payload as any;
  const type = p?.type;
  if (typeof type !== "string" || !type.startsWith("Deployment.")) return null;
  if (p?.resource?.environment?.name !== "production") return null;
  const service = p?.resource?.service?.name;
  if (typeof service !== "string" || !service) return null;
  const at = typeof p?.timestamp === "string" && !Number.isNaN(Date.parse(p.timestamp))
    ? new Date(p.timestamp).toISOString()
    : new Date(now).toISOString();
  const status = type.slice("Deployment.".length).toLowerCase();
  if (!status.includes("fail") && !DEPLOYED.has(status)) return null;
  return { service, status, at };
}

/** Broken while any service's latest event is a failed deploy; a later deploy that got through clears it. */
export function deployHealth(latest: DeployEvent[]): Health {
  const failed = latest.filter((e) => e.status.includes("fail")).sort((a, b) => a.service.localeCompare(b.service));
  if (failed.length) {
    return { state: "broken", reason: failed.map((e) => `the last deploy of ${e.service} failed (${e.at})`).join("; ") };
  }
  return { state: "healthy", reason: latest.length ? "no service's last deploy failed" : "no deploy event yet" };
}
