# The pipeline fixer

When the ingest pipeline breaks, a Claude Code routine (a cloud scheduled task on claude.ai), on Opus, finds out why and fixes what is ours to fix: a hung worker (restart), a provider outage (the `BOLIGHER_MODEL` fallback, tested first), or a bug (a tested, reviewed pull request it merges and deploys). What is not ours, it reports: Drift in the facebook-groups CLI, the proxy, Railway, a provider with no fallback. Since 2026-12-15 it also takes what breaks around the pipeline: a GitHub workflow or a Railway deploy that failed (`ops-watch`, step 6 of `prompt.md`). What it does is `prompt.md`; the routine's own prompt only points there.

| Piece | What it does |
|---|---|
| `../../.github/workflows/pipeline-watch.yml` | every hour at :25, reads `/api/health/ingest` and opens an issue labelled `pipeline-crash` when the pipeline is broken; that opening starts the routine. Closes the issue once a run is healthy. One issue per incident: none is opened while one is open, and a break within six hours of a close reopens it, which starts no new fixer. Run it by hand with `test` to open a `TEST:` issue and see the fixer start |
| `src/pipeline-health.ts`, `GET /api/health/ingest` | what "broken" means: two runs in a row failed, were killed, or had every Facebook group fail; or no run for two hours; or the site does not answer. One bad run is not enough (a deploy kills the run in flight). Public, so it answers only `{ state, reason }` and never a run's error text. Tested by `src/pipeline-health.test.ts` |
| `../../.github/workflows/ops-watch.yml` | every hour at :40, opens an issue labelled `ops-failure`, which starts the same routine: `Workflow failing: <name>` when a workflow's latest run outside pull requests failed or timed out, or its latest pull request run ended in `startup_failure`; `Deploy failed: …` when `/api/health/deploy` says so. Closes each once the next run or deploy goes through; one issue per incident, as above |
| `src/deploy-health.ts`, `POST /api/hooks/railway`, `GET /api/health/deploy` | Railway posts every deployment event to the hook (`DEPLOY.md`, "Deploy webhook"), which keeps each production service's latest in `deploy_status`; the public health answers "broken" while one's latest is a failed deploy. A crash is pipeline-watch's. Tested by `src/deploy-health.test.ts` |
| `prompt.md` | what the fixer is told: diagnose with AGENTS.md's traps, restart, swap the model, or fix by pull request; report on the issue |

**The two hours assume the hourly cron** (`0 * * * *` since 2026-12-07, `CADENCE.md`). With a window again, every night would read as broken: change `SILENT_AFTER` with the cron. Replayed over the 30 days before 2026-12-09, it would have opened three real incidents (the extraction outage of 9-12 November, the hung worker of 26-28 November, the silent day of 28-29 November) and nothing on the hourly cron that was not one.

**Cost:** an Opus session per incident. The workflow is free: the repo is public.

**What it holds:** the same environment as the weekly judge (`judge/README.md`): the admin key and a Railway project token of production, which reads every variable of every service. The maintainer chose that full control on 2026-12-09. The workflow holds no secret: the health endpoint is public.

## The routine

Its settings live on claude.ai, not here, so they are written down here.

| Setting | Value |
|---|---|
| Name | `boligher pipeline fixer`, https://claude.ai/code/routines/trig_01XZXdgokanWHqMK8ZNHJJgN |
| Prompt | `You are the pipeline fixer of hoaj/boligher. Do exactly what /home/user/boligher/server/fixer/prompt.md says. I, the maintainer, want you to fix it yourself: when prompt.md's checks pass, merge your pull request with gh api PUT pulls/<n>/merge and deploy it with railway up; and you may restart the worker and set or delete BOLIGHER_MODEL on it as prompt.md says.` |
| Repository | `hoaj/boligher` |
| Model | Opus (`claude-opus-5-5`) |
| Tools | Bash, Read, Edit, Write, Glob, Grep, Agent (the reviewer), TodoWrite |
| Trigger | no schedule; GitHub `issues.opened` on hoaj/boligher where the labels include `pipeline-crash`, and the same for `ops-failure` (both labels exist; `gh issue create --label` fails without them) |
| Connectors | none |
| Environment | `boligher judge` (`env_01Bx8NwiEhFa6NrdzaHzctLD`), shared with the weekly judge; see `judge/README.md` |
