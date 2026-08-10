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
railway environment edit --service-config web    build.dockerfilePath "Dockerfile.web"
railway environment edit --service-config worker build.dockerfilePath "Dockerfile.worker"
```

Equivalent fallback on older CLIs, using the Railway-recognised build variable:

```sh
railway variable set RAILWAY_DOCKERFILE_PATH=Dockerfile.web    --service web
railway variable set RAILWAY_DOCKERFILE_PATH=Dockerfile.worker --service worker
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

Worker — daily at 05:00 UTC, which is 07:00 CEST in summer and 06:00 CET in
winter. Railway cron expressions are five-field and always UTC; there is no
timezone setting, so the local firing time shifts with DST by design.

```sh
railway environment edit --service-config worker deploy.cronSchedule "0 5 * * *"
railway environment edit --service-config worker deploy.restartPolicyType "NEVER"
```

`NEVER` matters: a cron container that crashes must not be restarted into a
loop that re-bills Apify. A failed run is visible in the logs and the next
window is 24 hours away.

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
| `APIFY_TOKEN` | — | yes | **paste by hand** |
| `DEEPINFRA_API_KEY` | — | yes | **paste by hand** |
| `BOLIGHER_MODEL` | — | yes | literal `google/gemma-4-31B-it` |

Shared by both: `DATABASE_URL` plus the four `S3_*`. Worker-only:
`APIFY_TOKEN`, `DEEPINFRA_API_KEY`, `BOLIGHER_MODEL`. The web service reads
images out of the bucket to serve `/img/:hash`, which is why it needs the S3
credentials but none of the ingest secrets.

**Only `APIFY_TOKEN` and `DEEPINFRA_API_KEY` are pasted values** — they are
third-party keys Railway has no reference for. Everything else resolves inside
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
printf "%s" "$APIFY_TOKEN"       | railway variable set APIFY_TOKEN       --stdin --service worker
printf "%s" "$DEEPINFRA_API_KEY" | railway variable set DEEPINFRA_API_KEY --stdin --service worker
```

Export the two secrets into the shell first (`export APIFY_TOKEN=...`, or source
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

## 5. First deploy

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

### The shape that ended up working

```
one.com            registrar; its DNS zone still exists — see the trap below
  └─ NS ─────────> malcolm.ns.cloudflare.com, pola.ns.cloudflare.com
                     └─ CNAME @ ──────────────> tz6k9j60.up.railway.app  (proxied)
                        TXT   @ ──────────────> google-site-verification=…
                        TXT   _railway-verify ─> railway-verify=…
```

Cloudflare is in the path for one reason: **Railway routes the apex by `CNAME`,
and a bare apex cannot hold a `CNAME`.** RFC 1034 forbids a `CNAME` alongside
the `SOA` and `NS` that every zone apex must carry, so registrars either refuse
it or offer a proprietary alias. one.com offers neither — its `CNAME` form
hardcodes a `.boligher.dk` suffix on the name field, so the record can only ever
be a subdomain. Cloudflare's CNAME flattening resolves the target itself and
answers the apex query with `A` records, which is legal and invisible to Railway.

Current live answers, for comparison when something looks wrong:

| Name | Answered by | Value |
| --- | --- | --- |
| `boligher.dk` | Cloudflare, proxied | `104.21.88.24`, `172.67.150.73`, `188.114.96.1`, … — anycast, varies by POP |
| `tz6k9j60.up.railway.app` | Railway edge | `69.46.46.110` |
| `boligher.dk` | one.com, if the resolver still has the old delegation | `46.30.211.38` — parking page |

Any `188.114.*`, `104.21.*` or `172.67.*` answer is Cloudflare and correct.
`69.46.46.110` means the record is unproxied — also fine, just no CDN.
`46.30.211.38` is the one.com parking page and means the query never reached
Cloudflare.

### Trap: changing nameservers does not stop the old provider answering

This cost hours. After the nameservers were moved to Cloudflare, the site loaded
on some networks and showed one.com's parking page on others — including the
author's phone, which is what proved it was not a local cache.

Two things have to be true for a delegation change to take effect, and only the
first is under your control:

1. The registry publishes the new `NS` records. Immediate.
2. Every resolver on earth expires the **old** `NS` delegation it already
   cached. That TTL was 86400s, and it is not shortened by the change.

Until (2) completes, a resolver holding the old delegation keeps asking one.com
— and **one.com keeps answering authoritatively**, because deleting the records
in their panel did not delete the zone. It still had a parking `A` record and
still considered itself authoritative. So the split was not propagation lag but
two live authoritative sources disagreeing.

There is no way to flush other people's resolvers. What works is to stop the two
sources disagreeing: point the **old** zone at the same destination.

```
one.com:  A  @  ->  104.21.88.24     # a Cloudflare edge IP for this zone
```

Mirror **both** Cloudflare apex addresses rather than betting on one anycast IP,
and use the lowest TTL the panel offers. Both answers then lead to Cloudflare.

### Trap: the stale delegation does not age out on its own

An earlier version of this file said the bridge record was safe to delete "after
24h; a week is generous". **That is wrong, and deleting it caused a second
outage.** The delegation does not expire on a timer, because one.com's zone
publishes its *own* `NS` RRset:

```sh
$ dig NS boligher.dk @ns01.one.com
boligher.dk.  14400  IN  NS  ns01.one.com.
boligher.dk.  14400  IN  NS  ns02.one.com.
```

A resolver that is already asking one.com gets told, every four hours, to keep
asking one.com. It never re-consults the registry, so it never learns about
Cloudflare. Nearly two days after the nameserver move, this machine's resolver
still held `ns01/ns02.one.com` with 7455s to run and was refreshing it from
one.com indefinitely. The registry has been correct the whole time:

```sh
$ dig +norec NS boligher.dk @c.nic.dk
pola.ns.cloudflare.com.  malcolm.ns.cloudflare.com.
```

So the order is the opposite of what it looks like:

1. **Delete the one.com DNS zone**, so one.com answers `REFUSED` instead of an
   authoritative answer. Their panel usually will not delete a zone for a domain
   they still register — this is a support request.
2. **Only then** delete the bridge `A` record.

Deleting the record while the zone is still alive hands every stale resolver
straight back to one.com's parking server. Verify with `dig NS boligher.dk
@ns01.one.com`: while that returns an answer with the `aa` flag rather than
`REFUSED`, the bridge record must stay.

### What the failure looks like

one.com's parking host serves `CN=*.one.com`, with no SAN for the domain, so
HTTPS does not merely bypass the CDN — it **hard-fails**, and the browser falls
back to plain HTTP:

```sh
$ openssl s_client -connect 46.30.211.38:443 -servername boligher.dk </dev/null \
    | openssl x509 -noout -subject
subject= /CN=*.one.com
```

**`404 Not Found` from `nginx/1.18.0 (Ubuntu)`, with Chrome showing "Not Secure"
and a struck-through `https`, means one.com is answering and the bridge record is
gone.** Neither Cloudflare nor Railway runs nginx or would produce that page.

### Trap: enable the Cloudflare proxy in the right order

Turning the orange cloud on while SSL mode is **Flexible** gives a redirect loop:
Cloudflare speaks plain HTTP to Railway, Railway redirects to HTTPS, repeat.
Set **SSL/TLS → Overview → Full (strict)** *first*, then proxy the record.
Railway serves a valid public certificate, so strict verification passes.

Failure signatures worth recognising: `ERR_TOO_MANY_REDIRECTS` is the mode being
Flexible; `525`/`526` is a TLS handshake or certificate failure between
Cloudflare and Railway, which for a Railway origin usually means the custom
domain has not finished issuing its cert.

### Verifying

Ask each party separately — a single `curl` cannot tell you which of them is
wrong.

```sh
# The only authoritative answer to "where is this domain delegated". Ask the
# registry directly — `dig +short NS boligher.dk` returns whatever YOUR resolver
# has cached, which is the one.com pair on a stale resolver and looks alarming
# while being normal. (The .dk set is b, c, h, l, s, t — there is no a.nic.dk.)
dig +norec NS boligher.dk @c.nic.dk

dig +short boligher.dk @malcolm.ns.cloudflare.com      # what Cloudflare itself serves
dig +short boligher.dk @1.1.1.1                        # what a cold public resolver sees
dig +short boligher.dk @8.8.8.8                        # a second one, different POP
dig +short boligher.dk @ns01.one.com                   # is the old zone still answering?
dig NS boligher.dk @ns01.one.com                       # `aa` here = the zone still lives
dig +short TXT _railway-verify.boligher.dk

# What Chrome and curl ACTUALLY resolve. macOS keeps its own cache, so this can
# disagree with every dig above — and when it does, this one is what breaks.
dscacheutil -q host -a name boligher.dk

# Pin the IP so DNS is out of the picture and only the origin is under test.
curl -sS -o /dev/null --resolve boligher.dk:443:104.21.88.24 \
  -w 'http=%{http_code} ver=%{http_version} size=%{size_download}\n' https://boligher.dk/
```

Your own machine is the **least** reliable witness, and during the second outage
`dig` was correct and the system resolver was wrong at the same instant. Flush
both, plus Chrome's own cache, before concluding anything is broken:

```sh
sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder
# then in Chrome: chrome://net-internals/#dns  → Clear host cache
#                 chrome://net-internals/#sockets → Flush socket pools
```

A stale local entry is not evidence of a DNS problem. Check `@1.1.1.1` and
`@8.8.8.8` before touching any record.

`_railway-verify.boligher.dk` resolves empty on any resolver still using the old
delegation — one.com's zone has no such `TXT`. It is present at Cloudflare and
Railway reports `verified: true`, so an empty answer here is a symptom of the
stale delegation, not a verification failure to go and fix.

## 7. Verify

```sh
curl -fsS https://<domain>/health
curl -fsS "https://<domain>/api/listings?limit=1"
railway logs --service web --lines 100
```

## Operating notes

```sh
railway redeploy --service worker --yes    # run ingestion now, off-schedule
railway restart --service web --yes        # restart without rebuilding
railway logs --service worker --lines 200  # last run's output
railway run --service worker bun run src/jobs/ingest.ts   # run locally against production vars
```

Bumping Bun: change `ARG BUN_VERSION` in **both** `Dockerfile.web` and
`Dockerfile.worker`, match it locally with `bun upgrade`, then redeploy both.
The pin is `1.2.13` and is **not** just "the version we happened to build on" —
1.2.23 serialises a JS array bound to a `::jsonb` parameter differently and
breaks every batch write in production while passing locally. `CLAUDE.md`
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

Current live values: worker `0 5 * * *` / `NEVER`, web healthcheck `/health`.
