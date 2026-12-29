# Deploying boligher to Railway

Two services out of this one directory: `web` (long-running HTTP, public domain)
and `worker` (daily cron, no port, exits when done). The Railway project
`boligher` already exists with a `Postgres` service and a bucket named
`boligher-images`; nothing below creates or migrates those.

Run every command from the repo root.

## 0. Prerequisites

```sh
railway --version          # need >= 5.23 for `railway environment edit --service-config`
railway login
railway link --project boligher
railway status --json      # confirm project + environment before mutating anything
```

All commands below target the `production` environment. Pass
`--environment production` explicitly in CI, where nothing is linked.

## 1. Create the two services

```sh
railway add --service web --json
railway add --service worker --json
railway service list --json
```

`--json` is not optional: without it a successful create prints nothing to
stdout and a blind retry provisions a duplicate service.

Check the listing for the exact, case-sensitive names of the Postgres service
and the bucket — step 4 interpolates them literally.

## 2. Point each service at its Dockerfile

> Steps 2 and 3 are written with `railway environment edit --service-config`
> because that is the documented command. **It exits 0 and applies nothing** —
> read *Trap: `railway environment edit` silently does nothing* at the end of
> this file before running either step, and verify every value against the live
> API afterwards.


`railway.json` sits at the repo root and is read by **both** services, so it can
only hold what they genuinely share — `build.builder: DOCKERFILE`. A
`railway.json` has no per-service key (the schema forbids extra top-level
fields), and anything service-specific put there would leak across: a
`healthcheckPath` would fail the portless worker, a `cronSchedule` would turn
the web service into a cron job. Everything that differs is therefore set on the
service config, once, here.

Neither Dockerfile is named `Dockerfile`, so without this step the build has no
file to use and fails loudly rather than quietly falling back to Railpack.

```sh
railway environment edit --service-config web    build.dockerfilePath "server/Dockerfile.web"
railway environment edit --service-config worker build.dockerfilePath "server/Dockerfile.worker"
```

Equivalent fallback on older CLIs, using the Railway-recognised build variable:

```sh
railway variable set RAILWAY_DOCKERFILE_PATH=server/Dockerfile.web    --service web
railway variable set RAILWAY_DOCKERFILE_PATH=server/Dockerfile.worker --service worker
```

## 3. Per-service deploy settings

Web — Railway's own healthcheck gates a new deployment before it takes traffic.
It is separate from the `HEALTHCHECK` instruction in `Dockerfile.web`, which
Railway does not execute; that one exists for `docker run` and any other
runtime.

```sh
railway environment edit --service-config web deploy.healthcheckPath "/health"
railway environment edit --service-config web deploy.healthcheckTimeout 30
railway environment edit --service-config web deploy.restartPolicyType "ON_FAILURE"
railway environment edit --service-config web deploy.restartPolicyMaxRetries 10
```

Worker — every hour. Railway cron expressions are
five-field and always UTC; there is no timezone setting, so the local firing
times shift with DST by design.

**The schedule must contain `DAILY_JOBS_UTC_HOUR`.** `ingest.ts` gates
the photo prune on one hour, today 07. A schedule that does
not fire in that hour stops it, silently — which is what `0 */2` would do
to the old value 05. Change the schedule and the constant together, in that commit. If the
cadence ever drops below hourly the gate needs the minute too, because `*/30`
hits both 07:00 and 07:30 and would prune twice. `CADENCE.md` has the rest.

```sh
railway environment edit --service-config worker deploy.cronSchedule "0 * * * *"
railway environment edit --service-config worker deploy.restartPolicyType "NEVER"
```

`NEVER` matters: a cron container that crashes must not be restarted into a
loop that spends proxy traffic. A failed run is visible in the logs and the
next cycle is an hour away.

The ingest process must exit when it is done — Railway skips a scheduled run if
the previous container is still alive. `src/db/pg.ts` holds a pooled Postgres
connection, so `src/jobs/ingest.ts` owns closing it.

## 4. Environment variables

| Variable | web | worker | Value |
| --- | :-: | :-: | --- |
| `DATABASE_URL` | yes | yes | reference `${{Postgres.DATABASE_URL}}` |
| `S3_ENDPOINT` | yes | yes | reference `${{boligher-images.ENDPOINT}}` |
| `S3_ACCESS_KEY_ID` | yes | yes | reference `${{boligher-images.ACCESS_KEY_ID}}` |
| `S3_SECRET_ACCESS_KEY` | yes | yes | reference `${{boligher-images.SECRET_ACCESS_KEY}}` |
| `S3_BUCKET` | yes | yes | reference `${{boligher-images.BUCKET}}` |
| `DEEPINFRA_API_KEY` | — | yes | **paste by hand** |
| `BOLIGHER_MODEL` | — | yes | literal `google/gemma-4-31B-it` |
| `SITE_CLI_PROXY` | — | yes | **paste by hand**: the Webshare rotating residential proxy URL, pinned to Denmark (`user-DK-rotate`, see the README) |
| `SITE_CLI_HOME` | — | yes | literal `/data/facebook-groups` |
| `RAILWAY_RUN_UID` | — | yes | literal `0` |
| `DEPLOY_WEBHOOK_SECRET` | yes | — | a random string, also the `X-Webhook-Secret` header of the deploy webhook (below) |
| `HOAJ_SITE_KEY` | yes | — | **paste by hand**: the same key as in Cloudflare's rules (Scraping, below) |
| `APIFY_TOKEN` | — | optional | reads no posts: only the old Apify spend on `/admin/forbrug`, from before December 2026 |

The worker has a volume, `worker-volume`, mounted at `/data`
(`railway volume add -m /data`; with `-p`, `-s`, `-e` as ids, since names make
CLI 5.63 panic). The facebook-groups CLI keeps its state there
(`SITE_CLI_HOME`): above all Chrome's disk cache of Facebook's scripts, which
would otherwise load cold, through the proxy that bills by the gigabyte, in
every hourly container. Railway mounts a volume owned by root, and
`Dockerfile.worker` runs as `bun`, so `RAILWAY_RUN_UID=0` runs the worker as
root to write to it; Chrome runs as root without its sandbox, as Playwright
starts it anyway.

Shared by both: `DATABASE_URL` plus the four `S3_*`. Worker-only:
`SITE_CLI_PROXY`, `DEEPINFRA_API_KEY`, `BOLIGHER_MODEL`. The web service reads
images out of the bucket to serve `/img/:hash`, which is why it needs the S3
credentials but none of the ingest secrets.

**Only `SITE_CLI_PROXY` and `DEEPINFRA_API_KEY` are pasted values** — they are
third-party credentials Railway has no reference for. Everything else resolves inside
Railway, so credentials are never copied into shell history and a bucket
credential reset propagates without touching either service.

Single-quote every reference: `${{...}}` must reach Railway intact rather than
being expanded by the shell.

```sh
# Both services
for svc in web worker; do
  railway variable set \
    DATABASE_URL='${{Postgres.DATABASE_URL}}' \
    S3_ENDPOINT='${{boligher-images.ENDPOINT}}' \
    S3_ACCESS_KEY_ID='${{boligher-images.ACCESS_KEY_ID}}' \
    S3_SECRET_ACCESS_KEY='${{boligher-images.SECRET_ACCESS_KEY}}' \
    S3_BUCKET='${{boligher-images.BUCKET}}' \
    --service "$svc"
done

# Worker only
railway variable set BOLIGHER_MODEL="google/gemma-4-31B-it" --service worker
printf "%s" "$SITE_CLI_PROXY"    | railway variable set SITE_CLI_PROXY    --stdin --service worker
printf "%s" "$DEEPINFRA_API_KEY" | railway variable set DEEPINFRA_API_KEY --stdin --service worker
```

Export the two secrets into the shell first (`export SITE_CLI_PROXY=...`, or source
the local `.env`) so they never appear as literal arguments. Verify:

```sh
railway variable list --service web    --json
railway variable list --service worker --json
```

Setting a variable triggers a redeploy by default. That is what you want here;
add `--skip-deploys` only if you are batching changes before the first deploy.

Not set, deliberately:

- `PORT` — `Dockerfile.web` sets `ENV PORT=8080`, and Railway only injects its
  own `PORT` when the variable exists on the service. Leaving it unset keeps the
  container, `EXPOSE`, the healthcheck probe and `railway domain --port` all
  agreeing on 8080.
- `S3_REGION` — optional in `src/images.ts`. Railway buckets report region
  `auto` and use virtual-hosted-style URLs. Add
  `S3_REGION='${{boligher-images.REGION}}'` to both services only if signature
  errors show up.
- `PG_POOL_MAX` — `src/db/pg.ts` defaults to 5, which is right for one worker
  process and a read-mostly web service.

No `preDeployCommand`: `migrate()` is idempotent and runs on boot in both
services, so the schema is applied by whichever container starts first.

Login and mail (OAuth clients, Resend, `ADMIN_EMAIL`) have their own variables
and their own third-party setup — §8.

## 5. First deploy

Run `railway up` from the repo's root, never from `server/`: both images are built
from the root, since the worker's needs `skills/` too.

`railway up` uploads the working tree, not a git ref — uncommitted changes ship.
`.dockerignore` keeps `node_modules`, the legacy SQLite files, the scraped JSON
dumps and `.env` out of the build context.

```sh
railway up --service web    --environment production --detach -m "web: initial deploy"
railway up --service worker --environment production --detach -m "worker: initial deploy"
```

`--detach` returns at QUEUED, not deployed. Poll until terminal:

```sh
railway deployment list --service web    --environment production --json
railway deployment list --service worker --environment production --json
```

`SUCCESS` means deployed. On `FAILED` or `CRASHED`, read the build log:

```sh
railway logs --service web --build --lines 200
```

The worker's first deploy runs immediately, then follows the cron. Watch it:

```sh
railway logs --service worker --lines 200
```

## 6. Domain and DNS

```sh
railway domain --service web --port 8080 --json              # <name>.up.railway.app
railway domain boligher.dk --service web --port 8080 --json  # custom domain
railway domain status boligher.dk --service web --json
```

The custom-domain call returns two records — the routing `CNAME` and an
ownership `TXT`. Railway serves 404 for the domain until the `TXT` verifies.

### Topology

```
.dk registry ── NS ──> pola.ns.cloudflare.com, malcolm.ns.cloudflare.com
                         ├─ CNAME @               -> tz6k9j60.up.railway.app  (proxied)
                         ├─ TXT   @               -> google-site-verification=…
                         └─ TXT   _railway-verify -> railway-verify=…

one.com    registrar; its DNS zone still exists and still answers — see below
                         └─ A @ -> 104.21.88.24      (bridge to Cloudflare)
```

Cloudflare is in the path for one reason: **Railway routes the apex by `CNAME`,
and a zone apex cannot hold one** — RFC 1034 forbids a `CNAME` beside the `SOA`
and `NS` every apex must carry. one.com offers no alias workaround (its `CNAME`
form hardcodes a `.boligher.dk` suffix, so the record can only ever be a
subdomain). Cloudflare's CNAME flattening resolves the target itself and answers
the apex query with `A` records, which is legal and invisible to Railway.

Who is answering, at a glance:

| Address | Belongs to | Meaning |
| --- | --- | --- |
| `104.21.88.24`, `172.67.150.73` | Cloudflare anycast, this zone | correct — proxied |
| `188.114.96.1`, `188.114.97.1` | Cloudflare anycast, other POPs | correct — proxied |
| `69.46.46.110` | Railway edge | record unproxied; works, just no CDN |
| `46.30.211.38` | one.com parking host | the query never reached Cloudflare |

### Why one.com is still in the picture

Moving the nameservers updated the registry immediately, but a delegation
change only completes when every resolver drops the **old** `NS` set it cached —
TTL 86400, not shortened by the change. And here the stale state never ages out
at all, because one.com's zone publishes its *own* `NS` RRset:

```sh
$ dig NS boligher.dk @ns01.one.com        # `aa` flag: still authoritative
boligher.dk.  14400  IN  NS  ns01.one.com.
boligher.dk.  14400  IN  NS  ns02.one.com.
```

A resolver already asking one.com is re-told every four hours to keep asking
one.com; it never re-consults the registry, so it never learns about Cloudflare.
Deleting the records in one.com's panel did not delete the zone — it stayed
authoritative and served its parking `A`, which is why the site worked on some
networks and showed a parking page on others. Not propagation lag: two live
authoritative sources disagreeing.

There is no flushing other people's resolvers. The fix is to stop the sources
disagreeing: the one.com zone holds a bridge record, `A @ -> 104.21.88.24`, a
Cloudflare edge address for this zone, so both answers lead to the same site.

### The rule: zone first, bridge second

Two steps remain, strictly in this order:

1. **Get one.com to delete the DNS zone.** Their panel will not delete a zone
   for a domain they still register, so this is a support request. Done means
   `dig NS boligher.dk @ns01.one.com` returns `REFUSED` instead of an `aa`
   answer.
2. **Only then delete the bridge `A` record.**

Deleting the bridge while the zone is alive hands every stale resolver straight
to one.com's parking server — that was the second outage. While step 1 is not
done, the bridge stays. It cannot stay forever, though: it hardcodes an anycast
address Cloudflare can stop routing, which is why the zone has to go.

### Recognising the parking host instantly

one.com's parking host serves `CN=*.one.com` with no SAN for the domain, so
HTTPS does not merely bypass the CDN — it **hard-fails**, and the browser drops
to plain HTTP: Chrome shows "Not Secure" and a struck-through `https`. What that
host then serves varies — `404 Not Found` on any path it has no vhost for, a
"Hosted by one.com" page on `/` when their parking is configured — but the
`Server: nginx/1.18.0 (Ubuntu)` header is constant, and neither Cloudflare nor
Railway runs nginx. **nginx plus "Not Secure" is the signature; treat it as
one.com answering and check the bridge record.**

```sh
$ openssl s_client -connect 46.30.211.38:443 -servername boligher.dk </dev/null \
    | openssl x509 -noout -subject
subject= /CN=*.one.com
```

### Cloudflare proxy order

Set **SSL/TLS → Overview → Full (strict)** *before* proxying the record.
Railway serves a valid public certificate, so strict verification passes. With
mode Flexible, Cloudflare speaks plain HTTP to Railway, Railway redirects to
HTTPS, and the loop surfaces as `ERR_TOO_MANY_REDIRECTS`. `525`/`526` is a TLS
failure between Cloudflare and Railway — for a Railway origin, usually the
custom domain's certificate not yet issued.

### Verifying: ask each party separately

A single `curl` cannot tell you who answered. The registry, Cloudflare, one.com
and your own caches can all disagree at once.

```sh
# The only authoritative answer to "where is the domain delegated". The reply
# is a delegation in the AUTHORITY section, so `+short` prints nothing — read
# the full output. (`dig +short NS boligher.dk` shows your resolver's cache
# instead, which on a stale resolver is still the one.com pair. The .dk servers
# are b, c, h, l, s, t — there is no a.nic.dk.)
dig +norec NS boligher.dk @c.nic.dk

dig +short boligher.dk @malcolm.ns.cloudflare.com    # what Cloudflare serves
dig +short boligher.dk @1.1.1.1                      # a cold public resolver
dig +short boligher.dk @8.8.8.8                      # a second one, other POP
dig NS boligher.dk @ns01.one.com                     # `aa` = old zone still alive
dig +short boligher.dk @ns01.one.com                 # the bridge: 104.21.88.24
dig +short TXT _railway-verify.boligher.dk @malcolm.ns.cloudflare.com

# What curl and Chrome ACTUALLY use. macOS keeps its own cache, separate from
# the one `dig` consults — the two can disagree, and when they do, this one is
# what breaks.
dscacheutil -q host -a name boligher.dk

# Pin the IP so DNS is out of the picture and only the origin is under test.
curl -sS --resolve boligher.dk:443:104.21.88.24 https://boligher.dk/health
```

Your own machine is the **least** reliable witness — `dig` and the system
resolver have been wrong here in both combinations. Flush both, plus Chrome's
own cache, before concluding anything is broken:

```sh
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
# then in Chrome: chrome://net-internals/#dns     → Clear host cache
#                 chrome://net-internals/#sockets → Flush socket pools
```

A stale local entry is not evidence of a DNS problem. Check `@1.1.1.1` and
`@8.8.8.8` before touching any record.

`_railway-verify.boligher.dk` resolves empty on any resolver still using the old
delegation — one.com's zone has no such `TXT`. It is present at Cloudflare and
Railway reports `verified: true`, so an empty answer is a symptom of the stale
delegation, not a verification failure to go and fix.

## 7. Verify

```sh
curl -fsS https://<domain>/health
curl -fsS "https://<domain>/api/listings?limit=1"
railway logs --service web --lines 100
```

## 8. Login and mail: Google, Facebook, Resend

The web service runs OAuth login (Google + Facebook) and both services send
mail through Resend. Everything here degrades instead of crashing: missing
OAuth vars make `/auth/*` answer 503 with a Danish message, a missing
`RESEND_API_KEY` makes mail calls throw where each caller decides what a lost
mail costs, and an unset `ADMIN_EMAIL` silently skips moderation alerts. The
site boots and serves listings with none of this configured — the variables
turn the features on.

### Google OAuth client

1. [console.cloud.google.com](https://console.cloud.google.com) → a project →
   **APIs & Services → OAuth consent screen**. External, app name `boligher`.
   The login asks only for `openid email profile` — all non-sensitive scopes,
   so there is no Google verification review. **Publish** the app: in Testing
   status only allow-listed test users can log in, which looks exactly like a
   working integration until the first real user.
2. **APIs & Services → Credentials → Create credentials → OAuth client ID**,
   type *Web application*. Authorized redirect URIs, both of them:

   ```
   https://boligher.dk/auth/google/callback
   http://localhost:4173/auth/google/callback
   ```

   No authorized JavaScript origins — this is a server-side code flow, the
   browser never loads Google's JS.
3. Client ID and secret → `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` on web.

The redirect URI is rebuilt per request from `x-forwarded-proto` + host, so
the one client serves boligher.dk and local dev — as long as both URIs above
are registered. A missing URI fails on Google's own consent screen with
`redirect_uri_mismatch` and never reaches our logs.

### Facebook app

1. [developers.facebook.com](https://developers.facebook.com) → **Create
   app** → use case "Authenticate and request data from users with Facebook
   Login". Add the **Facebook Login** product to the app.
2. **Facebook Login → Settings → Valid OAuth Redirect URIs**:

   ```
   https://boligher.dk/auth/facebook/callback
   http://localhost:4173/auth/facebook/callback
   ```

3. Switch the app to **Live** (the toggle wants a privacy policy URL under
   **Settings → Basic** first). In Development mode only the app's own
   admins and testers can log in — the same silent trap as Google's Testing
   status.
4. **No app review.** `public_profile` and `email` sit at the default access
   level; review only starts at permissions beyond those two, and the login
   asks for nothing more.
5. App ID and secret → `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` on web.

Facebook does not assert that the email it returns is verified, and the code
treats it accordingly — stored, never trusted, never used for account
linking. The rule is in `AGENTS.md` and `src/auth.ts`; do not loosen it here
to save a verification mail.

### Resend

1. [resend.com](https://resend.com) → **Domains → Add domain** →
   `boligher.dk`.
2. Resend answers with DNS records — a DKIM `TXT` plus an SPF `TXT`/`MX` pair
   on a sending subdomain. They go into the **Cloudflare** zone, every one of
   them **DNS only (grey cloud), never proxied**: these names exist for other
   mail servers to look up, and the proxy would answer with Cloudflare edge
   IPs instead of the record. Cloudflare defaults TXT/MX to DNS-only — just
   don't "fix" it.
3. Once the domain verifies: **API Keys → Create** (sending access is
   enough) → `RESEND_API_KEY` on **both** services. Web sends verification
   mails and admin alerts; worker sends agent digests and stale-listing
   warnings.
4. `MAIL_FROM` must be an address on the verified domain. The code defaults
   to `Boligher <ingen-svar@boligher.dk>`, so the variable exists only to
   override that.

### The variables

| Variable | web | worker | Value |
| --- | :-: | :-: | --- |
| `GOOGLE_CLIENT_ID` | yes | — | **paste by hand** |
| `GOOGLE_CLIENT_SECRET` | yes | — | **paste by hand** |
| `FACEBOOK_APP_ID` | yes | — | **paste by hand** |
| `FACEBOOK_APP_SECRET` | yes | — | **paste by hand** |
| `RESEND_API_KEY` | yes | yes | **paste by hand** |
| `ADMIN_EMAIL` | yes | yes | literal — where moderation alerts land; unset skips them |
| `MAIL_FROM` | optional | optional | defaults to `Boligher <ingen-svar@boligher.dk>` |
| `PUBLIC_ORIGIN` | optional | optional | defaults to `https://boligher.dk` — absolute links in worker mail; web prefers the request origin |

Same idiom as step 4 — secrets through `--stdin`, literals as arguments:

```sh
# Web only — the OAuth client credentials
railway variable set GOOGLE_CLIENT_ID="<id>" FACEBOOK_APP_ID="<id>" --service web
printf "%s" "$GOOGLE_CLIENT_SECRET" | railway variable set GOOGLE_CLIENT_SECRET --stdin --service web
printf "%s" "$FACEBOOK_APP_SECRET"  | railway variable set FACEBOOK_APP_SECRET  --stdin --service web

# Both services
for svc in web worker; do
  printf "%s" "$RESEND_API_KEY" | railway variable set RESEND_API_KEY --stdin --service "$svc"
  railway variable set ADMIN_EMAIL="<address>" --service "$svc"
done
```

`MAIL_FROM` and `PUBLIC_ORIGIN` stay unset in production — the defaults *are*
the production values, and an unset variable cannot drift from them.

Not in the table, but part of going live with landlord posting: the spam
check runs in the **web** container (`src/moderate.ts`) and reuses
`DEEPINFRA_API_KEY` (with the `BOLIGHER_MODEL` default from `src/llm.ts`).
Without the key on web nothing crashes — the check fails closed and every
landlord listing waits in the moderation queue for a human:

```sh
printf "%s" "$DEEPINFRA_API_KEY" | railway variable set DEEPINFRA_API_KEY --stdin --service web
```

## Deploy webhook

Railway posts every deployment event of the project to web's `/api/hooks/railway`, so a failed deploy
opens an `ops-failure` issue for the fixer (`fixer/README.md`, `src/deploy-health.ts`). Set it up once,
in the project's Settings, Webhooks:

- URL: `https://web-production-14991.up.railway.app/api/hooks/railway`, the Railway origin and not
  boligher.dk, whose Cloudflare may refuse a caller that is not a browser.
- Events: deployment status changes.
- Header: `X-Webhook-Secret` with the value of web's `DEPLOY_WEBHOOK_SECRET`. Railway signs nothing,
  so without the header the hook answers 403.

"Test Webhook" must then log `[railway] …` in web's logs. Railway delivers on a best-effort basis: a lost
failure is caught by nobody, and a lost success leaves the issue open until the next deploy of that service.

## Scraping

The listings may be read by search engines and AI assistants, but not taken by someone's script again and
again (the owner's wish, 2026-12-29). Cloudflare, on the zone boligher.dk:

- **Challenge:** `/api/listings`, `/api/listing/*`, `/api/facets`, `/api/prices` and `/api/grupper` answer a
  script that is not a verified bot (Googlebot, Bingbot and the AI assistants Cloudflare verifies) a
  challenge, 403 with `cf-mitigated: challenge`. The page's `public/clearance.js` then runs Turnstile (widget
  "boligher.dk API pre-clearance", pre-clearance level managed), which gives the browser Cloudflare's
  `cf_clearance` cookie, and asks again. The pages, `/api/lejekort` (named in llms.txt) and everything behind
  a login are not challenged.
- **Rate limit:** more than 60 requests in 10 seconds to `/api/` or `/opslag/` from one address that is not a
  verified bot is blocked for 10 seconds (the Free plan's one rule).
- **Bot Fight Mode is off:** on the Free plan nothing can skip it, and it answered GitHub's runners 403.
- **The owner's own scripts, agents and routines** send `x-hoaj-key: $HOAJ_SITE_KEY` and skip both (the first
  custom rule). The key is in the Mac's Keychain (`hoaj-site-key`, exported in `~/.zshrc`), the repository's
  Actions secrets and the cloud environment `boligher judge`.
- **The Railway address:** Cloudflare adds the same header to every request it passes on (a late transform
  rule), and web refuses one without it (`HOAJ_SITE_KEY`), so the Railway address is no way around the rules.
  `/health`, `/api/health/*` and the two webhooks stay open (`SITE_KEY_FREE` in `src/web/server.ts`).

## Operating notes

```sh
railway redeploy --service worker --yes    # run ingestion now, off-schedule
railway restart --service web --yes        # restart without rebuilding
railway logs --service worker --lines 200  # last run's output
railway run --service worker bun run src/jobs/ingest.ts   # run locally against production vars
```

`railway up --service worker` does **not** run the job. On a cron service it
only stages the new image for the next scheduled window — verified: two `up`
deploys reported SUCCESS while the container never started, the watermarks
stayed at the morning cron's timestamps and the deployments produced zero log
lines. `railway redeploy` is the command that actually fires the container
off-schedule. So: config changes ship with `up` and take effect at the next
cron; use `redeploy` only when the run itself must happen now (it spends proxy traffic).

Bumping Bun: change `ARG BUN_VERSION` in **both** `Dockerfile.web` and
`Dockerfile.worker`, match it locally with `bun upgrade`, then redeploy both.
The pin is `1.2.13` and is **not** just "the version we happened to build on" —
1.2.23 serialises a JS array bound to a `::jsonb` parameter differently and
breaks every batch write in production while passing locally. `AGENTS.md`
has the detail. Do not bump without running `bun run ingest` against a real
database first.

## Trap: `railway environment edit` silently does nothing

The per-service deploy settings in step 3 (`--service-config worker
deploy.cronSchedule …`) exit 0, print `> Environment production`, and **do not
apply**. Re-running then reports `{"committed":false,"message":"No changes to
apply"}` — it compares against a staged config, not the live one, so it looks
idempotent when in fact nothing was ever set. Verified against the API: cron was
`null` on every service after four such commands, so the worker would never have
fired.

Read the live values rather than trusting the command:

```sh
TOKEN=$(bun -e 'const fs=await import("node:fs");
  const j=JSON.parse(fs.readFileSync(process.env.HOME+"/.railway/config.json","utf8"));
  process.stdout.write(j.user.accessToken)')

curl -s https://backboard.railway.com/graphql/v2 \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"query":"query($id:String!){environment(id:$id){serviceInstances{edges{node{serviceName cronSchedule restartPolicyType healthcheckPath}}}}}","variables":{"id":"<ENVIRONMENT_ID>"}}'
```

And set them with the mutation, which does work:

```sh
curl -s https://backboard.railway.com/graphql/v2 \
  -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"query":"mutation($serviceId:String!,$environmentId:String!,$input:ServiceInstanceUpdateInput!){serviceInstanceUpdate(serviceId:$serviceId,environmentId:$environmentId,input:$input)}","variables":{"serviceId":"<WORKER_ID>","environmentId":"<ENVIRONMENT_ID>","input":{"cronSchedule":"0 5 * * *","restartPolicyType":"NEVER"}}}'
```

Note the credential is `user.accessToken` in `~/.railway/config.json`; the
`user.token` field the docs reference is empty under an OAuth login.

Current live values: worker `0 * * * *` / `NEVER` (since 2026-12-07; it was
`0 7-22 * * *`, see `inDayWindow` in `src/jobs/ingest.ts`), web healthcheck
`/health`. The worker moved off `0 5 * * *` on 2026-08-15, when the fetch window
stopped overlapping by six hours; `CADENCE.md` has what a cycle costs.
