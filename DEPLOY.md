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
| `BOLIGHER_MODEL` | — | yes | literal `zai-org/GLM-5.2` |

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
railway variable set BOLIGHER_MODEL="zai-org/GLM-5.2" --service worker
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

This directory is not a git repo, so deploys upload the working tree.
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

## 6. Domain

```sh
railway domain --service web --port 8080 --json            # <name>.up.railway.app
railway domain boligher.dk --service web --port 8080 --json  # custom domain
railway domain status boligher.dk --service web --json
```

The custom-domain call returns two DNS records — the routing record and the
ownership `TXT`. Add both at the registrar exactly as returned. The domain
returns 404 until the `TXT` verifies, and propagation can take up to 72 hours.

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
The pin is currently `1.2.23`, the last patch of the 1.2 line the code is
developed against.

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
