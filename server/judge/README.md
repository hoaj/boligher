# The weekly judge

Once a week a Claude Code routine (a cloud scheduled task on claude.ai), on Opus, grades last week's extractions: what the model answered for each Facebook post, against what `SYSTEM_PROMPT` and the schema say. When the prompt causes a pattern of mistakes, it writes a better rule, shows on posts it did not tune on that the model then does better (and is no slower), merges the change and deploys worker and web. Each week it comments on the open issue labelled `analysis-judge`. What it does is `prompt.md`; the routine's own prompt only points there. It is the same design as hoaj/cph-activities' `server/judge`.

| Piece | What it does |
|---|---|
| `prompt.md` | what Claude is told: fetch, sample, grade, decide, try, merge, deploy, report |
| `GET /api/admin/udtraek?from=&to=` | `extractions()` in `src/admin.ts`: each Facebook listing extracted in the period, with the exact user prompt and the stored answer, behind the admin key like every `/api/admin/` route |
| `scripts/try-prompt.ts` | asks the model with the checkout's `SYSTEM_PROMPT`, one attempt per post and the production timeout, writing nothing, so a change is tried before it is merged |
| `scripts/judge-gate.ts` | what the judge's pull request may change: the text of `SYSTEM_PROMPT`, nothing else, one rule's worth (at most 5 lines removed and 15 added), and no escapes but `` \` `` and `\\`; tested by `scripts/judge-gate.test.ts` |
| `../../.github/workflows/judge-gate.yml` | runs the gate on each `claude/judge-*` pull request, as the check `judge-gate`: `pull_request` on a checkout of main, so main's gate runs and the pull request is only read with git; the gate fails a pull request that touches this workflow (GitHub blocks `pull_request_target` on public repositories) |

**Its exception:** the trial runs the model on 50 posts three to five times (two baselines, then up to three wordings), about $0.45-0.75 a week on DeepInfra, besides the Opus session itself. That is the maintainer's standing exception (2026-12-09) to AGENTS.md's "a pipeline change is verified on a handful of posts".

**What is left:** the post texts it reads are untrusted, and it merges and deploys its own pull request. The gate keeps an honest judge to the prompt's text. But nothing on GitHub makes the check required, so a judge talked into it by a post could merge without it: only the prompt's rules stand there. A bad rule would change new extractions until it is reverted, and old rows keep their answers. It holds the admin key and a Railway project token of production. The proxy keeps both out of the session, but the token itself reads every variable of every service: `DATABASE_URL`, the Stripe keys, the admin key. Railway has no token that deploys without reading them (tested 2026-12-09). The maintainer chose that full control on 2026-12-09, knowing that a post which talks the judge into it could leak those secrets; what narrows it is the network, which reaches only the hosts below, and `prompt.md`'s rule never to read the variables.

## The routine

Its settings live on claude.ai, not here, so they are written down here.

| Setting | Value |
|---|---|
| Name | `boligher weekly judge`, https://claude.ai/code/routines/trig_0115TT5uYyhpuLtpsmzNUjMT |
| Prompt | `You are the weekly judge of hoaj/boligher. Do exactly what /home/user/boligher/server/judge/prompt.md says. I, the maintainer, want you to merge and deploy your own pull request: when prompt.md's checks pass, merge it with gh api PUT pulls/<n>/merge and deploy worker and web with railway up.` The last sentence is the leave to merge and deploy, which the session's auto mode looks for in the prompt |
| Repository | `hoaj/boligher` |
| Model | Opus (`claude-opus-5-5`) |
| Tools | Bash, Read, Edit, Write, Glob, Grep, Agent (the graders), TodoWrite |
| Schedule | Mondays at 07:13 Copenhagen time (an hour after cph-activities' judge) |
| Connectors | none |
| Environment | its own, `boligher judge` (`env_01Bx8NwiEhFa6NrdzaHzctLD`): network access **Limited** to `boligher.dk`, `backboard.railway.com`, `railway.com`, `api.deepinfra.com`, `github.com`, `api.github.com` and `*.githubusercontent.com`, package managers on; setup script `npm install -g @railway/cli`; two **network secrets**, which the proxy adds to each request so the session never holds them: host `boligher.dk`, header `x-admin-key`, no prefix, the web service's `BOLIGHER_ADMIN_KEY`; host `backboard.railway.com`, header `Project-Access-Token`, no prefix, a project token of `boligher` (environment `production`). Variables `BOLIGHER_ADMIN_KEY=proxy-injected` and `RAILWAY_TOKEN=proxy-injected` only make the tools send those headers |

A cloud session reaches the internet only through an HTTP(S) proxy, so it cannot reach Postgres: the extractions come over HTTPS from the site, and Railway through its API.
