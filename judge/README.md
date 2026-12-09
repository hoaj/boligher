# The weekly judge

Once a week a Claude Code routine (a cloud scheduled task on claude.ai), on Opus, grades last week's extractions: what the model answered for each Facebook post, against what `SYSTEM_PROMPT` and the schema say. When the prompt causes a pattern of mistakes, it writes a better rule, shows on posts it did not tune on that the model then does better (and is no slower), merges the change and deploys worker and web. Each week it comments on the open issue labelled `analysis-judge`. What it does is `prompt.md`; the routine's own prompt only points there. It is the same design as hoaj/cph-activities' `server/judge`.

| Piece | What it does |
|---|---|
| `prompt.md` | what Claude is told: fetch, sample, grade, decide, try, merge, deploy, report |
| `GET /api/admin/udtraek?from=&to=` | `extractions()` in `src/admin.ts`: each Facebook listing extracted in the period, with the exact user prompt and the stored answer, behind the admin key like every `/api/admin/` route |
| `scripts/try-prompt.ts` | asks the model with the checkout's `SYSTEM_PROMPT`, one attempt per post and the production timeout, writing nothing, so a change is tried before it is merged |
| `scripts/judge-gate.ts` | what the judge's pull request may change: the text of `SYSTEM_PROMPT`, nothing else; tested by `scripts/judge-gate.test.ts` |
| `.github/workflows/judge-gate.yml` | runs the gate on each `claude/judge-*` pull request, as the check `judge-gate`: `pull_request_target`, so main's workflow and main's gate on a checkout of main, the pull request only read with git |

**Its exception:** the trial runs the model on 50 posts, twice or more, about $0.30-0.60 a week. That is the maintainer's standing exception (2026-12-09) to CLAUDE.md's "a pipeline change is verified on a handful of posts".

**What is left:** the post texts it reads are untrusted, and it merges and deploys its own pull request. The gate keeps an honest judge to the prompt's text. But nothing on GitHub makes the check required, so a judge talked into it by a post could merge without it: only the prompt's rules stand there. A bad rule would change new extractions until it is reverted, and old rows keep their answers. It holds the admin key and a Railway token of production (the maintainer's choice, so it can maintain the project), which can do far more than it is told to.

## The routine

Its settings live on claude.ai, not here, so they are written down here.

| Setting | Value |
|---|---|
| Name | `boligher weekly judge` |
| Prompt | `You are the weekly judge of hoaj/boligher. Do exactly what /home/user/boligher/judge/prompt.md says. I, the maintainer, want you to merge and deploy your own pull request: when prompt.md's checks pass, merge it with gh api PUT pulls/<n>/merge and deploy worker and web with railway up.` The last sentence is the leave to merge and deploy, which the session's auto mode looks for in the prompt |
| Repository | `hoaj/boligher` |
| Model | Opus (`claude-opus-5-5`) |
| Tools | Bash, Read, Edit, Write, Glob, Grep, Agent (the graders), TodoWrite |
| Schedule | Mondays at 07:13 Copenhagen time (an hour after cph-activities' judge) |
| Connectors | none |
| Environment | its own, `boligher judge`: network access **Full**; setup script `npm install -g @railway/cli`; two **network secrets**, which the proxy adds to each request so the session never holds them: host `boligher.dk`, header `x-admin-key`, no prefix, the web service's `BOLIGHER_ADMIN_KEY`; host `backboard.railway.com`, header `Project-Access-Token`, no prefix, a project token of `boligher` (environment `production`). Variables `BOLIGHER_ADMIN_KEY=proxy-injected` and `RAILWAY_TOKEN=proxy-injected` only make the tools send those headers |

A cloud session reaches the internet only through an HTTP(S) proxy, so it cannot reach Postgres: the extractions come over HTTPS from the site, and Railway through its API.
