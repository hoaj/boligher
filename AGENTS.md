# boligher — notes for an agent picking this up cold

Reads Facebook housing posts for greater Copenhagen with the facebook-groups CLI
(https://github.com/hoaj/facebook-groups-plugin), dedupes them, extracts a
filterable schema with an LLM, and serves a Danish filtering site.
Bun + TypeScript, Postgres, S3, all on Railway. Read `server/ARCHITECTURE.md` for
the shape and `server/DEPLOY.md` for the infrastructure.

**Two folders:** `skills/` holds the sources, one CLI each, and `server/` the
website and the worker, with everything that is theirs. A path in this file is
from `server/` unless it starts with `skills/` or `.github/`, and `bun run …` is
run there. Only `railway up` runs from the repo's root. `package.json`,
`scripts/`, `tests/` and the `.*-plugin` folders at the root belong to the
sources.

This file is the stuff you cannot see from the code, and that costs real money
or hours to rediscover. Everything below was learned by getting it wrong.

## Checking one Facebook post against the site

**Is this post on boligher, and where? Ask the public API, not the database.**
A Facebook post's number is its boligher id (`posts.legacy_id`), so
`facebook.com/groups/<any name or number>/posts/<N>` is
`https://boligher.dk/opslag/<N>`, and

```sh
curl -s https://boligher.dk/api/listing/<N>
```

answers the listing as JSON, or 404 when the post was never collected or is
hidden. Any copy's number opens the same listing: the lookup goes through the
post's `listing_group`. Only a 404 you need explained (hidden or never
collected?) is worth the database connection below.

## Getting a database connection locally

`DATABASE_URL` on Railway points at `postgres.railway.internal`, which does not
resolve from your machine. There is a TCP proxy for local work:

```sh
export PATH="$HOME/.railway/bin:$PATH"
PGPASS=$(railway variable list --service Postgres --json \
  | bun -e 'const j=JSON.parse(await Bun.stdin.text());process.stdout.write(j.PGPASSWORD)')
export DATABASE_URL="postgresql://postgres:${PGPASS}@reseau.proxy.rlwy.net:47287/railway"
```

**`bun run dev` against that URL runs `migrate()` against production, and it
can deadlock.** Every migration statement is idempotent, but `ALTER TABLE …
ADD COLUMN IF NOT EXISTS` still takes an AccessExclusiveLock even when there is
nothing to add — and the live web service and the worker's ingest hold
AccessShareLock on the same tables. Starting a local server while a cycle is
running loses the race and exits with `deadlock detected` (40P01). It is a race,
not a wall: retry, and prefer a moment outside the worker's schedule. If you are
only checking a visual change, that is the whole cost; if you need writes, point
at a throwaway local Postgres instead of production.

**A whole-corpus `bun run rederive` against production stalls the live site,
and used to stall it for six minutes.** Each UPDATE is its own round trip over
the TCP proxy, so 1807 of them take minutes — and the loop used to sit inside
one `sql.begin`. Any container booting meanwhile blocks on `ALTER TABLE listings
ADD COLUMN IF NOT EXISTS`, and because an AccessExclusiveLock request queues
ahead of ordinary readers, every facet and totals query on the site then queues
behind the ALTER. Observed 2026-08-29: a growing queue of blocked SELECTs, plus
web and worker containers piling up on the advisory lock. The transaction is
gone now (derive() is a pure recompute, so a half-finished run just finishes on
the next invocation), which caps the damage at one row's lock — but the round
trips remain, so prefer `bun run rederive <listing_group>` with the ids `bun run
golden` printed, and keep a full run for a change that genuinely moves the whole
corpus.

S3 credentials come the same way, from `railway bucket credentials --bucket
boligher-images --json` — but the JSON keys are camelCase (`endpoint`,
`accessKeyId`, `secretAccessKey`, `bucketName`), not the `S3_*` names the app
reads. Map them when exporting `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`,
`S3_SECRET_ACCESS_KEY`, `S3_BUCKET`.

**`.env` is denied to you** by the user's permission settings — you can neither
Read it nor touch it from Bash, and the rule catches `.env.example` and any
compound shell command mentioning either. That is deliberate. To check whether a secret is
present without printing it, run a Bun one-liner that reports only presence and
length; to add one, ask the user to run `! echo 'KEY=…' >> .env` themselves.
Note `>>`, not `>` — the file holds several keys.

## Traps that will cost you if you don't know them

**Bun is pinned to 1.2.13 in both Dockerfiles, on purpose.** 1.2.23 serialises a
JS array bound to a `::jsonb` parameter differently, and every batch write dies
in production with `cannot call jsonb_to_recordset on a non-array` while passing
locally. Do not bump it without re-running `bun run ingest` against a real
database.

**Pass arrays to `::jsonb` raw. Never `JSON.stringify` them first.** Bun already
JSON-encodes a parameter bound to a jsonb cast, so stringifying double-encodes:
the value arrives as a jsonb *string* and Postgres rejects it. This looks like
the obvious fix for the error above and makes it worse. See `src/store.ts`.

**An interpolation inside a `` sql`…` `` tagged template is a bind parameter, not
SQL.** `` sql`WHERE ${predicate}` `` compiles to `WHERE $1`. For composed SQL use
`sql.unsafe(text, params)` — as `facets()` and `queryListings()` do — and keep
user input in real parameters.

**`railway environment edit --service-config …` exits 0 and applies nothing.**
Re-running reports `{"committed":false,"message":"No changes to apply"}`, which
looks idempotent but means it never set anything. Four such commands left the
worker with no cron at all. Use the `serviceInstanceUpdate` GraphQL mutation and
verify against the live API — both are written out in `DEPLOY.md`. The credential
is `user.accessToken` in `~/.railway/config.json`; `user.token` is empty under an
OAuth login.

**`new Response(s3File, { headers })` throws in Bun.** An S3File body takes no
ResponseInit. Use `.stream()` — `src/web/server.ts` does.

**`railway up` from a git worktree uploads the linked checkout, not your cwd.**
The project link sits on the repo root and `up` climbs to it, so the deploy
builds whatever the shared checkout happens to hold — and reports SUCCESS.
Passing a PATH argument does not help: the directory name becomes a prefix
inside the archive and the build dies with "couldn't locate the dockerfile at
path server/Dockerfile.web". Deploy a worktree by extracting `git archive HEAD` into a
temp dir and running `railway up -p <project> -e <environment>` from there;
hash-compare the served file afterwards, because the wrong-tree failure mode
looks exactly like success.

**A worker deployment marked CRASHED is usually the extraction alarm, not a
broken container.** `src/jobs/ingest.ts` ends with `if (extractionBroken)
process.exit(1)` — `extractionBroken` is "posts came in and every single
extraction failed" — so Railway paints the deployment CRASHED. That is the
alarm working: it is how a silent LLM outage becomes visible at all. Two things
that follow. The cron keeps firing regardless (`restartPolicy NEVER` does not
stop a scheduled service, verified on 2026-08-19: the deployment sat CRASHED and
still ran 10:00 and 11:00 UTC), so the pipeline is not down — check
`railway logs` before assuming it is. And the status is sticky, so a service
reading CRASHED tells you nothing about the *latest* run; read the `[done]` line
instead, which prints `N extracted · M failed`.

**A broken pipeline opens an issue, and the issue starts a fixer** (since
2026-12-09, `fixer/README.md`). `pipeline-watch` reads `/api/health/ingest` every hour
and opens an issue labelled `pipeline-crash` after two bad runs in a row or two
hours without one; that starts a cloud routine that works through the traps
below, may restart the worker, set `BOLIGHER_MODEL`, or merge and deploy a fix,
and reports on the issue. Read that issue's thread before you debug the same
incident by hand. Its "two hours" assumes the hourly cron: change both together.

**A worker that logs only "Starting Container" every hour is being skipped
behind a hung run.** Railway does not start a cron slot while the previous
container is still running. On 2026-11-28 a run hung in the link check and
nothing came in for 24 hours. `railway status --json` shows the worker RUNNING
with `canRedeploy: false`, `railway redeploy` refuses, and `railway restart
--service worker` clears it and runs a cycle at once (spends proxy traffic). Since
2026-11-29 `Dockerfile.worker` kills a run after 45 minutes; the run row then
reads "Afbrudt" on `/admin/indhentning`.

**When extraction fails, probe the provider before touching the prompt.**
DeepInfra hung `google/gemma-4-31B-it` for hours on 2026-08-19 — every call
timing out at Bun's fetch default, plain completions included, while
`gemma-3-27b-it` on the same key answered in 15-22 s. Nothing in the repo was
wrong. `BOLIGHER_MODEL` exists for exactly this: a Railway variable swaps the
model with no deploy and no code change. Probe with a raw
`POST https://api.deepinfra.com/v1/openai/chat/completions` before anything
else, and test the alternative for `json_schema` support first —
`gemma-4-31B-it-turbo` is fast and answers 405 to a structured request, which
would fail every extraction in a subtler way than a timeout.

**The override is GONE, reverted 2026-08-29, and production is back on the
default.** `BOLIGHER_MODEL` was set to `google/gemma-3-27b-it` on 2026-08-19 and
sat there for ten days. Retested on that day's rule — real `listingSchema`, real
`SYSTEM_PROMPT`, four real posts — `gemma-4-31B-it` answered 4/4 with a 14.8 s
median while the fallback managed 3/4 at 25.1 s with one 90 s timeout, so the
fallback had become the slower and less reliable of the two. The 15:00 UTC cycle
confirmed it: `listings.model` reads `google/gemma-4-31B-it`. Verify a model
swap there, not in the Railway variable list — the variable says what the
service is configured with, the column says what actually ran.

**Do not test the revert with a ping.** Later the same day the default answered a
40-token chat request in 431 ms and still failed 0/4 on the real extraction call,
every one timing out at 90 s: DeepInfra was serving the model for plain
completions while its `json_schema` path stayed dead. A green ping would have
sent the corpus back to a model that extracts nothing. The only valid test is a
`generateObject` with the real `listingSchema` and `SYSTEM_PROMPT` on a handful
of posts — 4 of 4, not 1 of 1. Then:

```sh
railway variable delete BOLIGHER_MODEL --service worker \
  -p bb4ba44f-2c34-4d9d-a7fb-98cc0b04e5bc -e bce8702c-e104-47c3-ac15-b17c73940d87
```

which drops back to the `??` default in `src/llm.ts`. No `SCHEMA_VERSION` bump
either way: the rows extracted by the fallback are ordinary rows, and the corpus
turns over in `FRESH_DAYS` regardless.

**A call that timed out is not a verdict on the post.** `extraction_failures`
carries a 7-day cooldown so an unparseable post is not re-paid for nightly, and
a listing disappears after 7 days — so benching a good listing over a provider
outage can drop it before it is ever read. `providerNeverAnswered()` in
`src/runner.ts` (timeout, abort, 402, 429, 5xx) is what keeps an outage out of that
log; those posts stay pending and are picked up by the next healthy cycle
instead. Extraction calls also carry an explicit `CALL_TIMEOUT_MS`, because
without one a hung provider ate the whole 1800 s cron budget on four posts.

**A deploy stuck in INITIALIZING and then FAILED is usually Railway, not you.**
The failure carries no build log at all — `railway logs --build <id>` answers
"Deployment does not have an associated build" — and the reason is only visible
through the API:

```sh
TOKEN=$(python3 -c "import json;print(json.load(open('$HOME/.railway/config.json'))['user']['accessToken'])")
curl -s https://backboard.railway.com/graphql/v2 -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"query":"query($id:String!){deployment(id:$id){status meta}}","variables":{"id":"<deployment-id>"}}' \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['deployment']['meta']['configErrors'])"
```

"Repository snapshot operation timed out … large repository size or network
issues" is theirs: this tree is 1.7 MB and 94 files. **Check status.railway.com
before debugging your own archive** — on 2026-08-18 five consecutive attempts
failed against an open "Deployments are slow to progress" incident covering all
four regions. Retrying is the whole remedy; nothing in the repo needed changing.

Two things that are NOT the cause, both checked: the size of the upload, and
running two `railway up` at once (that produces the same symptom and is worth
avoiding anyway — deploy one service, wait for SUCCESS, then the next).

**A domain that loads for you and not for the user is usually two authoritative
nameservers, not propagation.** Moving `boligher.dk` to Cloudflare did not stop
one.com answering: their zone still existed, so every resolver still holding the
old 86400s delegation kept getting the parking IP. Flushing your own cache proves
nothing. `DEPLOY.md` §6 has the diagnosis, the bridge record that fixed it, and
which IP belongs to whom.

**Use `@ai-sdk/openai-compatible`, not `@ai-sdk/deepinfra`.** The dedicated
package hardcodes `supportsStructuredOutputs: false`, so the AI SDK silently
drops the JSON schema and only logs a warning. The model then invents its own
field names and every response fails validation. `src/llm.ts` explains it.

**Structured calls are only fast on the proven prompt+schema pair — do not
vary either half.** Measured 2026-08-26 on gemma-3-27b: `SYSTEM_PROMPT` +
`buildUserPrompt` + the exact `listingSchema` answers in 11-19 s, while a
wrapper object around the schema, a flat `.extend()` with one string field,
and the same schema behind a rewritten system prompt each hang past 90 s —
constrained json_schema decoding stalls off the trained pattern. A new
structured need should reuse the proven pair or be probed with a timed script
before it ships. `/opret` is what this rule bought: the paste field calls
`draftFromText` VERBATIM, prompt and schema untouched, because the ad text a
landlord pastes is the same shape the scraper feeds it.

The pair was also measured BIMODAL on transcript-shaped text — the same call
ran 10.7 s and then hung past 120 s back to back (2026-08-26). On real ad
text, which is what `/opret` now sends, it behaves: `DRAFT_TIMEOUT_MS` is 45 s
and the page says "10 til 20 sekunder" because that is what it takes. A hung
attempt never finishes, so if hangs ever return here the answer is a short lid
plus one retry, not a longer wait.

**The opret chat is gone (2026-08-29), and it is not to be rebuilt by
accident.** `src/samtale.ts`, `/api/mine/samtale`, the 50-turn daily lid and
the scripted question queue were all deleted. `/opret` is now one paste field
above the form that already existed: paste, press **Læs teksten**, and the
fields fill in; do not, and you fill them in yourself. There is no mode, no
toggle and no fallback flow — the form IS the fallback, and it has never needed
a model. That is one model call per listing against the chat's two per turn.

**Only the button spends that call.** An auto-start on paste was built and
removed the same day on request: pasting, typing and editing the field must do
nothing but repaint the counter. A landlord pastes to look at their own text,
or pastes the wrong thing first, and neither is a request to read anything. Do
not re-add a paste/input trigger. The design lives on the
canvas page "Opret · indsæt" (`design/Indsaet-*.dc.html`).

Three rules in `public/opret.html` hold that page together, and each was a
real break:

- **`runUdkast()` restores the controls the landlord TOUCHED, never "every
  control that holds a value".** Five radio groups ship with "vil ikke oplyse"
  already ticked, so a value-based snapshot put every one of them straight
  back over the enum the model had just read: møblering and CPR came back
  blank from a paste that stated both.
- **Beskeder is ticked by default and survives a read by name.** `contact_chat`
  is a preference of the account, not something an ad text can state, so a
  draft can never speak to it — and `prefill()` writes EVERY control from the
  draft, which would silently untick it. It is read before the call and written
  back after, as is the account's mail address. Only the landlord may untick
  it; mail and telephone are what they add to also be reached directly. The
  server has accepted chat alone as a contact since beskeder shipped.
- **The pasted text becomes the beskrivelse BEFORE the call, not after.** That
  is what makes a failed read cost the landlord nothing, and it is why a dead
  provider is an okker line rather than lost work.

**The Facebook link is OPEN again (2026-09-09, on request), and the address
still never leaves the server as data.** The gate built 2026-09-02 — a gæst
reads everything, a konto opens the post — is switched off, not deleted in
spirit: mail about new listings remains the one thing that costs money, and
the user expects to enforce the konto tier again later. Turning it back on is
two edits, named in a `ponytail:` comment on the route: `GET
/opslag/:id/facebook` refuses a session-less request with 302 to
`/konto?login=1&next=/opslag/:id`, and the CTA in `public/opslag.html` gets
its logged-out branch back (`ctaLoginToOpen`/`ctaLoginLede`, plus the `login`
sprite, went with it; `loginPostLede` on the login page is left standing for
that day). `konto.html` still picks it off a `next` beginning `/opslag/`.

What did NOT move is the address. `shape()` in `src/web/query.ts` emits `link:
boolean` and no `url` — `/api/listing/:id` and `/api/listings` are public,
cached bodies that must not vary by session, and a `url` field there would
also be one more thing to unpick the day the gate returns. The only reader is
`listingLink()`, called by that one route, which answers 302 to Facebook,
`no-store`. **Do not put `url` back in `shape()` for a convenience**: the
card, the digest and the og-tags all link to `/opslag/:id` and never needed
it, `query.test.ts` pins the shape, and `scripts/copies.ts` asserts both that
the list carries no address and which copy the redirect picks. `/opslag` still
calls `/api/me`, now only for the header's unread badge. The discretion rules
about the mail (never "gratis", never "altid", the price in its six places)
are untouched. The boards are the Forretningsmodel page in `design/`.

**Facebook CDN image URLs expire in about 4.5 days** (the `oe=` query parameter
is a hex unix expiry). Hotlinking is not an option; images are downloaded during
ingestion and content-addressed in the bucket.

**`post.legacyId` is the stable key, not `post.id`.** `id` is base64 and carries
viewer context, so it changes between calls. `legacyId` equals the number in the
permalink URL.

**A bump carries both a wrapper and the original listing.** `post.text` can be
44 characters of "Vi nærmer os deadline!" while `sharedPost.text` holds the real
5 KB listing — and `post.time` is the bump, `sharedPost.time` the actual listing
date. `resolveText`/`resolveListedAt` in `src/dedup.ts` own this; don't read
`post.text` directly anywhere.

**OAuth identities link by `(provider, provider_user_id)` only — never by
email.** `resolveUser()` in `src/auth.ts` matches a known identity or creates a
fresh user; it does not merge accounts across providers by address. Email
auto-linking was removed because self-service verification (`POST
/api/me/email`) lets any account set `email_verified` for an address it may not
own, so a victim clicking a "confirm your email" link would have merged their
real Google login into the attacker's account. The cost: someone using both
Google and Facebook gets two separate accounts — add a *session-authenticated*
"link account" action if that ever needs solving, never email-based auto-merge.
Related: a new user whose verified email already belongs (verified) to another
account is stored `email_verified = false` so the login can't collide on
`idx_users_email_verified` or lock the person out. Facebook profile emails are
always stored unverified. **Facebook token exchange is a POST with the secret in
the body and the access token in an `Authorization` header** — never in the URL,
where a logged request line would leak the permanent app secret.

**Mail + password login shares `users` with OAuth and still never merges with
it.** `users.password_hash` is argon2id from `Bun.password`; the flows live in
`credentialApi()` in `src/web/server.ts`, the primitives in `src/auth.ts`. Five
rules hold the thing together:

- **Every `email_tokens` lookup must filter `purpose`.** One table now holds
  verification tokens (24 h, deliberately *not* single-use, because mail
  scanners prefetch) and reset tokens (1 h, single-use, and they delete their
  siblings). Drop the filter and a verification link becomes a password-setter,
  or a reset link silently verifies an address.
- **Password login demands `email_verified`.** A signup row is inert until the
  link in the mail is clicked, so claiming an address you do not own gains
  nothing. It also means "sæt adgangskode" is only offered on a verified account.
- **Signup always INSERTs a fresh row; it never re-uses an unconfirmed one.**
  A pending link is not bound to the password it was minted for, so overwriting
  the hash on an existing row hands the account to whoever POSTed last before
  the mailbox owner clicked — on the owner's own link. Separate rows let the
  click decide. Unverified duplicates are harmless because
  `idx_users_email_verified` is partial, and the send caps bound the litter.
- **Reset resolves only to a verified address, and deliberately works for an
  account that has no password yet** — that is how a Google user adds one, and
  it costs exactly what any reset costs: the mailbox. It is not a merge; no code
  path links two accounts.
- **The login brake is keyed on the ADDRESS, never the IP.** Cloudflare *appends*
  to `X-Forwarded-For` rather than replacing it, and the Railway origin answers
  with Cloudflare out of the path entirely, so an IP key is one an attacker
  re-picks per request. The counter is in-process — fine at one web replica.
- **argon2id is pinned to 19 MB and at most 4 concurrent hashes.** Bun's 64 MB
  default times a few hundred unauthenticated logins is an OOM on the container.
  Over the limit the routes answer 429 instead of queueing.

Signup answers 409 when the address already has an account, which does confirm
that the account exists. Deliberate: an immediate "du har allerede en konto"
beats hiding a fact this site does not treat as secret.

**A post that links to a blocked domain is refused at the door AND purged from
the archive — one list, `BLOCKED_DOMAINS` in `src/config.ts`, drives both.**
`linksToBlockedDomain()` in `src/dedup.ts` is the one predicate: `upsertPosts`
drops a new post before it ever reaches `posts` (no row means no image
download — `storePostImages` checks for the parent row before it fetches
bytes — no model call, no cluster slot, and nothing downstream that has to
remember to exclude it), and `purgeBlockedPosts()` in `src/images.ts` applies
the same verdict to already-stored rows every ingest, so adding a domain also
cleans the archive on the next cycle, S3 photos included. The purge's SQL is
only a coarse prefilter; the decision is the shared function, so the two paths
cannot drift apart.

Three things the check gets right and a naive one would not. It searches the
**whole payload, not the body text**: of the 17 such posts in the corpus all 17
carried the link in `link`, only 9 in `text`, and the rest sat in the attachment
preview. It **excludes `topComments`**, because those are written by other
people — without that, a stranger could delete an honest post from the site by
commenting a referral link under it. And it matches the **domain, not the word**:
`boligskift` is ordinary Danish for moving house, so a bare substring test would
have eaten real posts. Validated against the full corpus: 17/17 caught, 0 false
positives in the other 1646. A fourth learned later: the whole-payload search
also covers `ocrText` — one findroommate.dk post carried the domain only in
Facebook's OCR of its own photos, screenshots of the aggregator, never in link
or body. Adding a domain is one entry in `BLOCKED_DOMAINS`; the purge removes
what is already stored on the next ingest.

**Manual (landlord) listings must never re-enter the ingest pipeline.** They
share `posts`/`listings` with the scraper and are protected only by the
`source = 'facebook'` filters in `pendingExtractions()` and `clusterListings()`
(`src/store.ts`) and the `model <> 'manual'` skip in `src/jobs/rederive.ts`.
Drop one and a `SCHEMA_VERSION` bump pays the LLM to overwrite the landlord's
own structured data, clustering re-keys their post into a Facebook cluster and
orphans its `user_listings` row, or rederive clobbers their explicit boligtype
with text regexes.

**The landlord sources live in `skills/`, one CLI each, and are a plugin of their
own.**
One per landlord, made with
[site-cli-creator](https://github.com/hoaj/site-cli-creator) (`add-skill` for a
new one, `fix` for Drift). They have their own dependencies, their own Bun
(1.4.3, the app is held at 1.2.13) and their own tests (`bun run test` at the
root; in `server/` it runs the app's). `Dockerfile.worker` compiles every folder in
`skills/` into a binary on the PATH, which the app starts as a process and
never imports: so a source change reaches production with a worker deploy, not
with a release. A change under `skills/` still needs `bun run bump` at the root, which
CI checks; `server/` needs none (`UNVERSIONED` in the root's `scripts/versions.ts`). The
one source outside is facebook-groups: https://github.com/hoaj/facebook-groups-plugin
keeps its own repo because https://github.com/hoaj/facebook-groups-apify uses it
too. `server/Dockerfile.worker` takes a pinned release of it, so a fix there
reaches boligher with a new release and a bump of `FACEBOOK_GROUPS_VERSION`. A
landlord becomes a feed in `FEEDS` (`src/landlord-feeds.ts`). The daily
`drift-check` runs each source's `check` against its site and opens an issue
labelled `drift` or `bug`.

**A third kind of row: landlord feeds (`source = 'heimstaden' | 'kereby' |
'letsstay' | 'balder' | 'akf' | 'newsec'`, `model = 'feed'`,
`src/landlord-feeds.ts`).** One CLI per landlord, in
`skills/`. Built from the landlord's list, like a manual row skips the model, and synced every hour by
`syncFeed()`.
Every source gate is now one of three questions, and a new feed must answer
all of them the way these do: *only Facebook* (extraction, clustering,
checklinks, expiry in `notExpired()`, the clock in `isFresh()` and
`pruneStaleImages()`, the Messenger fallback in `opslag.html`), *everything but
manual* (`PUBLIC_GATE`, `hasLink`), and *not the model's* (rederive skips
`'manual'` and `'feed'`). A feed home lives exactly as long as it is on the
landlord's list: leaving it sets `deleted_at`, which `hasLiveCopy()` reads, and
coming back clears it. **`syncFeed()` only runs on a full reading** —
`readFeed()` throws on any CLI failure, because an empty list it believed would
mark every home let. A row is rewritten when the home as read OR the
`data`/`derived` built from it differ (`sameJson()`, never a plain
`JSON.stringify`: jsonb comes back in its own key order, and the plain compare
rewrote all 62 homes and moved the ETag every hour) — rederive skips feed rows,
so this is how a mapping change reaches them. A reading of zero homes is refused
while more than 5 are live. Homes sharing one photo (Heimstaden, AKF and Newsec
use one per building) each get their own `images` row: the key is
`(hash, legacy_id)`, the bucket object stays one per hash, and a delete only
removes the object once no row points at it.

**`#summary` is the page's status line, not just a count — and it is on screen
at every width.** It carries "312 lejemål fra de sidste 7 dage" most of the
time, and it is also where `pressBell()` prints "Søgningen er gemt…", where a
failed delete and a failed "Hent flere" print, and where any future receipt for
something the reader just did belongs. There is no toast on this page and none
is wanted: `#summary` is one node with `aria-live="polite"`, so a message
written there is announced once and read in the place the reader is already
looking. Three things hold that together and each was a real decision.

- **`seatRow()` owns where it sits, and it is never cloned.** Above 861px the
  node is MOVED into `#filterBar` beside the order, and `.listhead` — whose
  whole content those two are — is hidden, because an empty flex row still
  spends its 12px. Below 861px the bar is fixed to the phone's bottom edge and
  has no room, so both sit in `.listhead`, which is `position: sticky` under
  the header there (2026-08-29, on request): a row that says what is on screen
  has to be on screen the whole way down the list, which is the same argument
  the bar makes above 861px. A second `#summary` would be a second live region
  announcing the same sentence twice.
- **Prisudvikling is the one desktop case that keeps the row.** Its count is
  two sentences rather than a phrase, and `body.view-priser .summary` lets it
  wrap; a bar item that may take three lines is not a bar. That is the only
  reason `setView()` calls `seatRow()`.
- **In the bar it is `flex: 0 1 auto`, never `1 1 auto`.** The søgefelt is the
  row's elastic item; a growing count would eat the slack `.sort-group`'s own
  `margin-left: auto` needs to hold the right end. Measured at 861px, the
  narrowest desktop: the 60-character bell receipt renders unclipped, the field
  giving way from 320px to 190px, and the ellipsis in `.summary` stays a guard
  rather than something anyone sees.

**Filtre is ONE scrolling page in the modal, and the panel is a hidden host.**
`<aside id="filters">` is `display: none` at every width: it is where the
eleven `<fieldset data-group="…">` live, and `openSheet()` **moves** all of
them — plus the bar's `.fb-q` — into `#sheetBody` as `.sheet-sec` wrappers in
`PAGE_ORDER` (Boligform first, Søg last), one comment marker each, and
`stashSheet()` moves them back on close. Until 2026-09-01 it was a menu of
eleven rows that each opened a sheet of its own; the design that replaced it
is the canvas page "Filtre · én side". Moved, never cloned — every reader in
`index.html` live-queries `input[name=…]`, so a second checkbox with the same
name and value would be counted twice by `currentParams()` and drop a
duplicate parameter into every stored søgning. Four consequences worth
knowing: the delegated `input` listener is on `document` with an explicit
guard (a listener bound to `#filters` stops seeing its own controls the moment
they are the ones on screen); `#apply` is one node moved into the sheet's
footer, so the sheet's count and the toolbar's cannot disagree mid-request;
the head is followed straight by the scrolling body — a three-stop rail
(Boligen · Lejeaftalen · Listen, with `syncRail()` reading the current stop off
`scrollTop`) stood between them until 2026-09-06 and was removed on request:
twelve groups on one page is a scroll, and a second navigation over a surface
you can already scroll is a row of chrome for nothing; and **focus must never
be handed to
a hidden control**: the first control on the page is a group head's Ryd,
hidden until the group holds something, and `focus()` on a `display:none` node
is a no-op — focus stayed on the toggle, the toggle went inert, and the fixup
dropped it to `<body>`, where the sheet's capturing Escape listener never saw
it. `firstControl()` is the one finder, and the per-group Ryd hands focus on
before it hides itself. Two riders from 2026-09-02: **Område on the page is a
field, its forslag and chips, and `#hoods` stays in the DOM `display: none`**
— its checkboxes are the state every reader queries, so a forslag row ticks
one and a chip's × unticks one, and `renderHoodChips()` re-settles the chips
on the same renderChips() beat as the heads (it re-focuses by index, because
the rebuild `load()` triggers would otherwise drop the chip that just took
focus). And **the `--line-strong` edge between groups is the only line on
the page**: "Ikke oplyst i opslaget" is a tick like the others, in the grid
with them, and `.check.split`/`.check.full` are gone — the axis break was drawn
heavier than the boundary, then lighter, and was removed on request because
either way it made one row different for no reason a reader could use.
"Område ukendt" is off the page unless something holds it (`:not(:has(:checked))`),
so a stored søgning carrying `neighborhood=unknown` keeps a control to drop.

**Three projections of the filter state, and they are not interchangeable.**
`groupDefs()` is one entry per group with its label and its `clear()` — the pills
and the gear's list read it. `chipsFor()` is one entry per VALUE — the badge
counts it, because three ticks in one group are three filters. `activeFilters()`
is whole sentences — the empty state reads it. Merging any two makes all three
worse; this has been tried.

**The empty state's "uden dette filter: N" is a promise the button must keep.**
`relaxCounts()` in `query.ts` counts each active group with that group cleared,
and only when the list came back empty. The panel and the server must agree on
what a group IS: `forms`, `dwellings` and the legacy `types` are ONE fieldset
here, so they are one `RELAX_GROUPS` entry — split, the state offered the same
relaxation twice with two different numbers and one control that cleared both.
For the same reason the `view` group carries a separate `relax()`: the server
counts the quality relaxation with `includeExpired` untouched, so the row that
prints that number may only clear the one tick it was counted for.

**The facet counts follow the filters, and each group is BLIND TO ITS OWN.**
`facets(f)` takes the search on screen and counts every group under the *other*
groups' filters; `facetWhere()` drops the group's own by borrowing the same
`RELAX_GROUPS[].clear()` the empty state uses, so the two can never disagree
about what a group is. Counting under all the filters instead is the trap: tick
Nørrebro and every other område reads 0, the panel only ever lets you narrow,
and a second område can never be reached. Four riders.

- **The `totals` statement stays corpus-wide** — the first-run lede and the
  summary's fallback denominator are sentences about what boligher holds, not
  about what is on screen. `scripts/facets.ts` pins that along with both halves
  of the blindness rule; run `bun run facets-check` against a throwaway local
  Postgres after touching any of it.
- **Every group must ship all its keys, seeded at zero.** A GROUP BY only emits
  buckets that have rows, and corpus-wide they all did — under a filter they do
  not, and `.check .count:empty::before` renders a missing key as the dash that
  means "not counted", which is a different claim from "ticking this returns
  none".
- **`FACETS_SHAPE` in `server.ts` is the ETag basis, exactly like
  `PRICE_SHAPE`.** The version half is the corpus's and does not move for a
  deploy, so a body cached before a shape change revalidates 304 forever.
- **The område list is built once and never repainted.** `#hoods` is
  `display: none` at every width; what the reader sees is the forslag row's
  count, read live out of `hoodCounts` by `areaCount()`, so replacing that map
  in `paintFacets()` IS the repaint. Rebuilding the list would fold every open
  kommune and take the checkbox out from under the finger that just ticked it.

**Agents store the wire-format query string.** `agents.query` is the canonical
`/api/listings` querystring, produced by parse → `serializeFilters()` at
creation and re-parsed with `parseFilters()` on every cycle by the digest job.
Renaming or re-keying a filter parameter silently changes what every stored
agent matches; keep `serializeFilters` the exact inverse of `parseFilters` for
the matching fields.

**The digest runs on EVERY ingest cycle, not once a night.** Moved out of the
`dailyJobs` gate on request 2026-08-29: a gemt søgning with mail on promises to
say so when a matching opslag turns up, and the cycle that scraped it is the
first moment we know. Sixteen cycles a day means the mail lands within the hour.
What makes that safe is that the dedup is per LISTING and not per day —
`agent_notified` is checked inside the SQL (`excludeNotifiedFor`) and a new agent
is seeded with the whole current corpus by `seedNotified()` at creation, so a
cycle with nothing new for an agent sends that agent nothing. The photo prune
still sits behind `DAILY_JOBS_UTC_HOUR`; only the mail moved. What it costs is
that a broad søgning can now get several mails a day where it used to get one —
that is the point, and no cap was added. If one is ever wanted, it belongs in
`runDigests()` as a floor on `agents.last_run_at`, which the job already writes
on every path. Five strings promised the old cadence and moved with it:
`digestWhy` and `unsubOnLead` in `src/i18n.ts`, `saveMailNote` in
`public/index.html`, `agentMailOn`/`agentMailOff` in `public/konto.html`, and
`agentDd` in `public/privatliv.html` — both halves of each.

**Every press in the digest lands on an opslag — the front page is not a
destination the mail has.** The button opened `/?<agent.query>` until
2026-09-06, so a mail that had already picked the lejemål out sent the reader
to a list to find it again — and to a different list, since that one holds the
whole søgning newest first rather than what is new. `listingUrl()` in
`src/jobs/notify.ts` is the one address builder now. Three rules hold it: the
button is drawn ONLY for `n === 1` and points at that listing (`digestOpen`,
one key for both places, replacing `digestCtaOne`/`digestCtaMany`); with several
listings there is no button and each row draws its own "Se lejemålet →" with
the photo on the same link; and `matchUrl` survives in exactly one place, the
"…og N mere" footnote past `DIGEST_ROWS`, because no single opslag stands for
"the other N" — the text part now carries that URL, which the deleted closing
CTA line used to. `notify.test.ts` asserts no `boligher.dk/?` appears in either
part, so putting the button back fails the test rather than the review. Render
both shapes against real rows with `bun run scripts/mailpreview.ts <outdir>`;
it writes files and sends nothing unless `--send <address>` is spelled out.

**"N nye" counts the last 24 hours, NOT what has yet to be mailed.**
`recentOnly` in `src/web/query.ts`, read by `/api/agents?counts=1` alone. The
badge asked `excludeNotifiedFor` — the digest's own question — until the digest
started running every cycle, and that basis then gave three wrong answers at
once: **nothing** for a søgning that mails (everything is marked sent within the
hour), a **hardcoded nothing** for one that does not (the `!row.active` early
return existed because `agent_notified` never advances for a paused søgning, so
the count would climb forever), and an **unbounded count** for a søgning whose
account is not `email_verified` — the digest's WHERE skips it, so nothing is
ever marked, and that is the state `/konto` labels "Sender, når du har bekræftet
din mail". Reading the listing's own age answers all three with one predicate,
no new column and no new write path, and the `!row.active` carve-out could go
with it — a paused søgning is exactly the row where the badge is the only news
there is. Two things it deliberately is NOT: "nyt siden du sidst kiggede", which
needs a `last_seen_at` per søgning and a write on every panel open; and gone,
which was the smaller diff but takes away the answer to "which of my five
søgninger do I open". `excludeNotifiedFor` stays — the digest still needs it and
is now its only caller. Note the predicate does NOT carry `isFresh()`'s manual
exemption: a landlord's listing never expires, but one that has been up a month
is not news either, so it reads `posted_at` for scraped and manual alike.

**A kommune is stored as ONE `kommune=` value and expanded at query time.**
`kommuneFor()` in `src/derive.ts` is the one map; `listingWhere()` turns
`kommune=København` into its 14 member områder in the WHERE clause, so a gemt
søgning on the kommune starts matching a new bydel the day `NEIGHBORHOODS`
gains one — which a stored list of `neighborhood=` values never could. Two
consequences. The panel writes `kommune=` only for a kommune that HAS several
områder; a single-område kommune stays a plain `neighborhood=` tick, which is
the spelling every old link and stored agent already carries, so nothing had to
be migrated. And the two spellings are one axis everywhere they are read
together: one `RELAX_GROUPS` entry, one pill, one `isActive` case — split, the
empty state would offer to clear the place filter twice. `KOMMUNE_OF` in
`public/index.html` mirrors the map for the grouping; a new entry needs both.

**A row in `agents` is a "gemt søgning" everywhere the user can see it**, and
`agents.active` is only whether it also mails — not whether it exists. The two
were one product from the start (the same stored query the digest reads is the
one the dropdown at the top of the filter panel re-applies), and calling it a
lejeagent in the panel and a saved search in the dropdown would have been two
names for one row. The table, the API path and the `opretagent` resume flag keep
the old spelling; only the Danish strings moved. Boligsiden's wording is the
reference: "Gem søgning", "Gemte søgninger", "Filtre", "Nulstil søgning".

**The gemte-søgninger row answers three questions and spends no words on any
of them (2026-09-06, on request).** It was a line of text with a faint pencil
at the far end, and it said none of them: that a press LAYS THE FILTERS on the
page, whether the lejeagent is on, and that the pencil is a button at all.
Three marks now do it, and the rule that ties them together is that a thing
which can be pressed carries a plate and a thing which cannot does not.

- **The row is a plate** — its own edge, ground and radius — because a bordered
  box with an icon in it is what this site means by "press me" everywhere else.
  In front of the name is the toolbar's own FUNNEL, so the glyph is learned
  once; on the søgning already applied it is the BOOKMARK instead, the site's
  mark for "this one".
- **The bell is a STATE and never a control.** It has no plate for exactly that
  reason: the pencil beside it has one, and two round things side by side that
  are not both pressable is the confusion this row was redrawn to end. Lit and
  green when it mails, struck through and grey when it does not, and carrying a
  padlock when turning it on costs money — that third state is not a fourth
  glyph, it is the off bell plus `mailLocked()`. This reverses the old rule
  that the list must never draw a bell; the list has room for it now, and a
  reader with five identical rows could not tell which two write to them.
- **`.saved-list` is `grid-template-columns: minmax(0, 1fr)`, never a bare
  `1fr`.** A grid track's floor is its content, so one long name widened the
  track and every row with it, and the pencils hung off the sheet's edge at
  390px. `.saved-name` stopped being a flex row for the same class of reason: a
  flex container cannot ellipsise its own child.

**The lejeagent is a SURFACE in both forms, and the price stands where a tick
would be.** `mailPlate()` replaced a 22px tick with a paragraph under it — both
"is it on" and "can I turn it on" were words. The plate is the answer: green
edge and ground when it mails, plain when it does not, ochre with a padlocked
bell when it costs money. Three things about it.

- **The locked account gets no tick at all.** It used to get one it could press
  and that sprang back, with `teaserNote()`'s sentence below. A tick you cannot
  tick is a lie; the `.mail-price` pill stands in its place, carries the figure
  from `/api/me`'s `mailPrice`, and IS the link to `/konto?opgrader=1`. The
  sentence it replaced lives on the link's `aria-label`, so nothing is lost to
  a screen reader — the words only became a picture on screen.
- **The medallion must be repainted on `change`.** The plate's ground follows
  the tick by itself (`:has(:checked)`), but the bell is a glyph: drawn once
  from the stored value it stayed struck through under a ticked box.
- **`mailNote()` returns null now, except under a pause.** Everything else it
  used to say the plate draws. A pause is the one thing a glyph cannot: it
  belongs to the ACCOUNT rather than to this søgning, and it carries the way
  back.

**A gemt søgning's name is a HANDLE, not an inventory: two filter groups, and
the chips carry the rest.** `src/agent-name.ts` owns it. `shortAgentName()` is
"Værelse i Nørrebro" — what, and where — where the old generator joined all
eleven groups with ", " and produced a line no row could print unellipsised.
Four things about it are load-bearing:

- **Uniqueness is only ever needed among FIVE rows.** `AGENT_CAP` is 5, so a
  name never has to be unique in the world, which is what let the name shrink
  to two groups in the first place. `uniqueAgentName()` adds the first
  criterion the twin does not have ("Værelse i Nørrebro, maks. 8.000 kr.") and
  falls back to a number only when two søgninger differ in nothing a name can
  carry. It is checked against what the account already SHOWS, not what its
  rows store, so a søgning saved before names got short cannot be collided with.
- **The extras are spelled as their chips**, deliberately: the row drops any
  chip whose text its name already contains — one case-insensitive substring
  test, which also means a name somebody typed matches nothing and that row
  keeps its criteria in full. Change the spelling in one place and the other
  starts printing the same phrase twice.
- **"i {sted}", never "på"**, the way `titleInHood` ("Lejemål i Nørrebro")
  already spells it. Getting "på Nørrebro" but "i Gentofte" right needs a table
  of every område's idiom, which goes silently wrong the day `NEIGHBORHOODS`
  gains one.
- **Nothing is backfilled.** `displayAgentName()` re-derives the short name for
  a row whose stored name equals what `legacyAgentName()` would have written —
  the long form is recognised, not rewritten — so old rows read short with no
  migration, and a renamed one matches neither form and is left alone. That is
  the upgrade path the field's own note proposed. It lives outside
  `src/web/server.ts` because `src/jobs/notify.ts` needs it in the worker
  container, for the reason `src/i18n.ts` does: importing the server there
  would start `Bun.serve` inside a cron job. A mail whose subject names the
  søgning differently from the row that saved it is two names for one thing.

One CSS rider: the applied row is tinted `--accent-soft`, which is
`.saved-chip`'s own fill, so on that row alone the chips take `--panel` or the
pills dissolve into the tint.

**`criteriaChips()` exists TWICE — `index.html` and `konto.html` — and each
copy was missing a different key.** index.html never read `kommune=`, so a
søgning saved on a whole kommune drew the "Alle lejemål" fallback and said
nothing about where it looked; konto.html never read `period=`. Both are one
saved søgning's criteria on two surfaces, and the naming rule above now leans
on them agreeing: a name built from a chip spelling that only one file has
would be de-duplicated on one page and doubled on the other. Add a filter to
both, or to neither.

**No native dialog is left on the site, and none may come back.**
`window.confirm` went first (`<dialog class="confirm">` on both pages);
`window.prompt` and the last two `window.alert` calls went with the inline
rename. The reasons are the same three every time: the box is painted by the
browser and cannot take a single token from `tokens.css`, it is prefixed with
"boligher.dk says", and Safari offers to mute it for the rest of the tab — which
would silence a delete warning. A prompt has a fourth: it stands at the top of
the screen with nothing on it to say WHICH row it is about.

The rename field replaces the row's pick button rather than sitting inside it —
a button may not contain a field, and `.saved-pick::after` is stretched over the
whole row, so a caret click would land on the button underneath. Three things
that are easy to get wrong here:

- **Escape needs a guard in `sheetEl`'s handler**, beside the ones the ⋯ menu
  and Søg's forslag already have. That listener CAPTURES, so a field's own
  bubble-phase Escape never runs: without the guard one press reverted nothing
  and closed the modal instead.
- **Blur commits, and disabling the field fires blur.** The `done` flag is what
  keeps `field.disabled = true` from posting the same name twice.
- **The row's bell and ⋯ are `disabled` while editing.** Either one re-renders
  the row from the agent, which would take the caret and the draft with it.

An error goes where the thing that failed is: at the field for a refused rename
(the field keeps what was typed — re-opening a prompt with the old value back is
where the work is lost), under the list for a failed *Dupliker* (there is no row
to point at), and in `#summary` for the editbar's Gem, which is the aria-live
line a failed delete already writes to.

**Nothing filtered is not a refusal.** The Gem button used to disable itself and
say why — a dead end whose one remedy was a press away. It is that press now:
"Vælg filtre", the same `openSheet()` the row menu's "Ret filtrene" makes.
One consequence to know: the `?opretagent=1` resume path clicks that button, so
a reload of that URL with no filters opens the filter page rather than doing
nothing. It still cannot store a duplicate — pressing is the check.

**Every UPDATE on `user_listings` must set `updated_at = now()`.** It is the
ETag basis: `dataVersion()` reads `max(updated_at)` and Postgres does not
auto-touch the column, so a forgotten touch means an approve or deactivate
that never busts the `/api/listings` cache.

**Beskeder exist only where BOTH ends have an account, and `startConversation()`
in `src/messages.ts` is the one gate.** A manual listing has a `user_listings`
row with a `user_id`; a scraped Facebook post has an author name and nobody to
deliver to. The gate is three conditions — `source = 'manual'`, `status =
'live'`, and the landlord's own `contact_chat` tick — and all three answer with
the same `closed`, because they are all "you cannot write here". Everything
upstream (the button on `/opslag`, a link in a mail) may be stale or forged, and
nothing downstream re-checks. Access inside a thread is `owner_id = me OR
tenant_id = me`, written into the WHERE of every statement and never checked
after a row is in hand; a foreign thread id answers 404, because a 403 would
confirm the thread exists.

**`contact_chat` lives on `user_listings`, NOT in `listings.data`.** It is a
preference of the account that owns the listing, not something a post can state,
so the model is never asked about it: no `schema.ts` entry, no `prompt.ts`
clause, no `SCHEMA_VERSION` question, and a scraped row cannot carry it because
only a row in this table can. It is also why `contact_method` stayed a
four-value enum — adding `"chat"` would put a value in `listingSchema` that the
prompt then has to explain, for a field nothing reads. A manual listing with
neither address nor number writes `contact_method: "unknown"`, which is the
honest reading: the text names no channel.

**`messages.created_at` is `timestamptz(3)`, and the precision is load-bearing.**
The value leaves as an ISO string and comes back as the poll's `?efter=`. An ISO
string carries milliseconds; a default `timestamptz` stores microseconds. At full
precision every poll re-fetched the message it had just been handed — `.857922`
is greater than the `.857` it was told about — so the browser showed each of its
own messages twice, 15 seconds apart. Truncating in the WHERE would also work and
would cost the index; storing what the wire can carry costs nothing. For the same
reason `insert()` returns the row's `created_at` via `RETURNING` rather than a JS
`new Date()`: the client compares that value against the database's clock.

**The notification mail goes out only on the read → unread flip.** Five messages
in a row send one mail; the next one waits until the recipient has caught up.
That needs no cooldown column and no queue — it falls out of the read stamps the
inbox needs anyway (`recipient_unread === 0` before the insert). Two riders: a
recipient who read the thread within `PRESENT_WINDOW` is not mailed, because
being mailed about a message you are mid-reply to reads as a bug; and an account
whose address is not `email_verified` gets nothing but the header badge, which
`/konto` already explains. The send is fire-and-forget AFTER the write — a dead
mail provider must never lose a message that is already stored.

**Search engines index the landing pages and NOT the listings (2026-10-06,
on request).** `/opslag/:id` answers `X-Robots-Tag: noindex` and is in no
sitemap: the page carries the poster's name and often a phone number or a mail
address copied from Facebook, and putting a private person's number into
Google is not ours to do. It is also gone in `FRESH_DAYS`. What IS indexed is
`src/web/seo.ts`: `/lejemaal`, `/vaerelser`, `/lejligheder`, each alone and
per område or multi-område kommune (`/vaerelser/noerrebro`,
`/lejemaal/koebenhavn`), rendered on the server with title, rent, size and
område and nothing that names a person — `seo.test.ts` asserts the leak list.
Four things hold it together. **Do not add `/opslag/` to `robots.txt`**: a
crawler has to fetch the page to read its noindex, and a disallowed URL can
still be indexed from links alone. **A landing under `MIN_INDEXED` (3) is
`noindex, follow` and out of the sitemap** — it still renders and links on,
because a one-room page is thin and would flicker in and out of the index as
the corpus turns over. **One query feeds every landing, the sitemap and
`/llms.txt`**, cached on `dataVersion()`, and `belongs()` mirrors
`listingWhere()`'s `form=`/`neighborhood=`/`kommune=` rules in JS — change
one and change the other, or a landing's count disagrees with the list behind
its button. **`TOKENS_VERSION` in seo.ts must equal index.html's `?v=`**; the
test reads the file. The front page carries `<link rel="canonical">` to `/`
and the WebSite/Organization JSON-LD; every filtered view is the same page to
a search engine — except `/?view=priser` (and `&lang=en`), which the server
answers with `pricesPage()`: its own title, canonical, hreflang and FAQPage
JSON-LD, the card filled in for the default view, and the median archive by
område and udlejer under the chart. `/huslejer` was that page standing alone
for a few days in 2026-12 and now answers 301 to it. `/` and `/?lang=en` carry
the default view's first page in `#cards` (`frontPage()`): card() in the same
classes with only title, rent, size, område and the link (no photo, post
text, name or contact), and the count in `#summary`. The boot keeps them only
for the default view in the language they were written in (`data-lang`), and
starts from skeletons otherwise.

**The behaviour log (`events`, `/admin/adfaerd`) asks before it links
anything — option B on the canvas page "Samtykke", 2026-10-14, replacing
option A of the day before.** No IP, no user id, no search text, no full
referrer, ever. What changed is that `public/cookies.js` is now a consent
QUESTION, not a notice: with a yes, `public/track.js` keeps two random numbers
in localStorage — `visitor_id` for twelve months and `visit_id` rolling over
after thirty minutes idle — and every event carries them, which is what gives
the admin page its Besøg tab (a true funnel per visit) and unique visitors.
With a no, or no answer, nothing is stored on the device and the row is
exactly what option A wrote: `view_id` only, one page load in memory. Five
things to know:

- **The question is the law, not the design.** It is a small bar at the
  bottom (made discreet the same day, on request — board "Diskret bjælke"),
  not a dialog. Nej and ja are the same button type, side by side; leaving the
  bar standing is not a yes, so it returns on the next page and nothing is
  stored meanwhile; `/privatliv` changes the answer and a no deletes both
  numbers. Making ja green, or treating an ignored bar as consent, is the
  thing the Danish DPA fines. On a phone the bar sits ON the front page's
  fixed filter bar (it measures `.filterbar`), never over it.
- **A yes back-stamps the page it was given on.** The question appears on the
  first page of a first visit, after that page has logged its view. The
  `consent` event carries the page's `view_id`, and `linkConsentedView()` in
  `src/events-db.ts` gives those rows the visit number (two hours, nulls
  only). Without it every funnel loses its first step.
- **`?fra=<tag>` on any link we put out names its source** — `mail` on the
  digest, and any short tag (`fb`, `fb-gruppe`, …) on links posted elsewhere,
  stored as `fra:<tag>`. It is the only reliable source there is: the
  Facebook app, Messenger and most other apps send no referrer, so nearly
  every untagged visit reads "direct" (measured 2026-10-16: 153 of 159).
- **The Facebook press gets the visit number through the link** (`?b=`, set
  on click in `public/opslag.html`), because the redirect is logged by the
  server, which has no localStorage.
- **Bots are dropped by user agent, including `HeadlessChrome`** — a Playwright
  check without `setExtraHTTPHeaders({"user-agent": …})` logs nothing.
- **`track.js` and `cookies.js` share one module instance by url**: pages load
  `/track.js?v=…`, `cookies.js` imports the same url, and a page that logs
  more imports it too. Bump the `?v=` everywhere at once, or the question and
  the page get two VIEW_IDs and the back-stamp misses. `src/events.ts` stays
  free of the database so its tests run bare; rows older than 13 months go in
  the daily jobs; `scripts/import-cloudflare.ts` is the one-off history
  backfill (page views and Facebook presses only, tagged `imported`, never in
  the funnels).

**The site-future notice (`public/lukning.js`) is off since 2026-12-07: no
page loads it.** It said the site might close (2026-11-29), then that it stays
open (2026-12-06). The file, `POST /api/feedback` and the messages on
`/admin/adfaerd` are kept; to show it again, add the script tag back to the
eight pages and `src/web/seo.ts`. Two things to keep: the notice and `/privatliv` promise the message is
anonymous, so never add a user id to the table, and the dialog carries its own
button and label rules because `/grupper` styles the bare elements. Bump `?v=`
on all nine tags when the file changes.

## Behaviour that looks like a bug but is not

**A quiet group is not fetched every cycle, on purpose.** Every reading costs
proxy traffic (about 0.5-0.9 MB, `CADENCE.md`), so `backoffDecision` in
`src/jobs/ingest.ts` rests a group after 3 straight ok runs with no post in the
window (every 2 h) and deeper after 6 (every 4 h). Consequences that look wrong but are not:
a healthy cycle can log fewer than 10 groups and print "N grupper hviler" in
`[done]`; a resting group writes no `ingest_group_runs` row, so its admin
status and last-run age go stale by up to 4 h; and a post in a quiet group can
be up to 4 h old before it appears. The first real post resets the group to
hourly, and a skip never touches the watermark, so nothing is lost — only
delayed.

**`includeUnknown` defaults to true and must stay that way.** With LLM
extraction, "the post doesn't say" is the most common value for half the fields.
Turning it off is what made the previous version of this project unusable — a
max-rent filter silently deleted every listing whose price the model couldn't
read, and the author ended up hand-deleting rows. It covers the numeric filters
(NULL) — `nullable` in `src/web/query.ts`. It once covered enum filters too,
through sentinel strings (`"unknown"` / `"any"`) in `oneOf`. Five groups opt out —
Lejeperiode, Møblering, CPR-registrering, Boligform and Køn give the unknowns a
visible tick instead; see below for why that keeps the rule rather than breaking
it. Køn was the enum escape's last caller, so `oneOf` no longer takes an
unknown token at all: `includeUnknown` is a numeric-only flag now, and a new
group with counts has nothing to reach for.

**Expiry is computed in the query, never stored.** It depends on today's date,
so a stored verdict freezes at extraction time and stale rooms stay on the front
page forever. See `notExpired()` in `src/web/query.ts`.

**A cluster shows and extracts its *newest* copy, not its canonical post.** The
canonical id (earliest post) names the cluster — stable URL, stable extraction
key — but the text the visitor reads, the outbound Facebook link and the
extraction input all follow the latest copy, because that is where an edited
date or deadline lives. Same-author cross-posts merge on word overlap plus an
identical numeric fingerprint (dates excused): the numbers are what separate
"same sublet, new date" from an agency template where only the price differs.
See layer 4 in `ARCHITECTURE.md` and `numericFingerprint` in `src/similarity.ts`.

**A translated repost shares no words with itself, so the numbers are the only
handle.** One author posted the Nordhavn flat in Danish and again in English 24
minutes later: word overlap 0.07, 5-gram overlap exactly **zero**. Both
same-author gates read words, so neither could have fired however it was tuned
— `sameByNumbers()` is a third clause beside them, on the author index the
Vesterbro case already built. Two guards keep it from hiding honest homes
behind each other, and both were measured rather than guessed. The fingerprint
must hold **at least 8 distinct numbers**: an agency's room ads carry six or
seven and every ad then matches every other, so at six "Rent a Room Copenhagen"
floods in with a dozen different rooms at one price. And it matches on
**overlap ≥ 0.7, not equality**, so `sameSet()` cannot be reused here — whoever
retyped the Nordhavn ad wrote the deposit as 36.500 in Danish and 36.250 in
English. Measured over 120 days: of the 738 same-author pairs the older rules
leave unmerged, 10 clear this bar across 4 authors and all 10 are the same home
posted twice (one translation, two rewrites, one bare link repost). Seven was
also clean; the floor sits at eight to keep a step of margin from six, where it
is not. A wrong merge here deletes nothing — both `posts` rows survive and only
share a `listing_group` — but it hides one home behind another, which is why
the floor is a measured count and not a taste.

**Under eight numbers, the same photos decide.** The Frederiksberg flat
(2026-12-12) was posted in Danish and English with five identical photos and
only six numbers, so `sameByNumbers()` passed on it. `sameByPhotos()` merges one
author's posts when at least two photos and half of them are byte-identical AND
the texts state the same numbers, dates and months, at least four numbers.
Photos alone would be wrong: of the four same-author pairs sharing a photo on
the site that day, three were separate offers (another period, another rent,
another room). Two things it needs: ingest stores photos
before it clusters, and the hashes live in `posts.photo_hashes`, because
`pruneStaleImages()` deletes the `images` rows after a week and the cluster
would split again that night. Photos Facebook re-encoded hash differently and
are not caught.

One consequence to know: the merged cluster extracts its **newest** copy, so a
Danish listing whose English translation was posted last is served in English.
That is the newest-copy rule working as designed, not a clustering bug; a
language preference would be a separate decision.

**A SCRAPED listing vanishes 7 days after its last posting activity; a
landlord's own listing never does.** Deliberate, not data loss, and there is no
toggle back: `pruneStaleImages()` deletes those clusters' photos from the
bucket the same night, so there would be nothing left to show. A repost or bump
restarts the clock, and the card's "x dage siden", the newest sort and the
prune all read the cluster's latest `posted_at` — including copies since
deleted, because a post that was taken down was still activity on the day it
went up. See `isFresh()` and `last_posted_at` in `src/web/query.ts`.

A week since 2026-08-26, down from a fortnight, on request. Measured that day
it took the default view from 495 lejemål to 301 and pruned another 1,129
photos (268 MB) — and with the deleted-post check running, the smaller set is
fresher than the bigger one ever was, since a quarter of the fortnight's tail
had already been taken down on Facebook.

**The manual exemption lives inside `isFresh()` itself**, the same shape
`notExpired()` uses, because every gate on the site composes that one function:
`listingWhere`, `VISIBLE_LISTING` (which the nine facet statements and
`groupListingCounts` interpolate) and the totals statement's three inline
FILTERs. Exempt at the call sites instead and it is fourteen edits, with the
totals FILTERs the ones that get forgotten — the exact "a count printed beside
a tick is what ticking it returns" failure this file warns about elsewhere.
Between `isFresh()` and `notExpired()`, nothing but `ul.status` ends a
landlord's listing.

Three things had to move with that exemption, and each was a real break:

- **`pruneStaleImages()` needs its own `p.source = 'facebook'`.** It duplicates
  the freshness predicate over `posts`, not `listings`, so the `isFresh()` edit
  does not reach it — and it is the pipeline's one deliberately destructive
  step. A landlord's photos are uploads with no CDN to re-fetch from, unlike a
  bumped Facebook post, so the delete is final: a permanently visible card
  holding nothing. Today the 14-day expiry masked it.
- **The stale-warning mail is gone** (`runStaleWarnings` in `jobs/notify.ts`,
  four `staleMail*` keys in each half of `i18n.ts`). Its premise was that the
  listing had dropped off the site; now nothing hides it, so it would have told
  every landlord, weekly, that a listing on the front page was not on the front
  page. `user_listings.stale_warned_at` is left behind — dropping a column is
  not worth a migration and nothing reads it.
- **`konto.html` carried a second, client-side `FRESH_DAYS = 14`** driving a
  "Skal fornys" pill and a "Forsvinder om N dage" countdown, on a page that
  shows *only* manual listings. Bumping it to 7 would have made the lie
  faster; the whole branch is deleted.

**Forny survives, as a bump, and must.** `renewListing()` only ever wrote
`posted_at = now()`, which is also what `ORDER.newest` sorts on. With no expiry
left it renews nothing — but delete it and a listing that never lapses sinks
under every fresher Facebook post and stays there, permanently live and
permanently unseen. The route keeps its `/renew` path so stored links hold;
only the label moved, to "Ryk op" / "Bump".

One thing the copy now glosses: the list is "the last 7 days of Facebook posts
PLUS every live landlord listing", and the summary strings say "de sidste 7
dage". Accurate for effectively the whole list, and a deliberate simplification
rather than an oversight. The unit is days and not "en uge" anywhere the reader
sees it (2026-08-29, on request): `FRESH_DAYS` is a number, and a window named
in the same unit as the card's own "3 dage siden" is one the reader can check.
The four `summary*` keys in each half of `index.html`, `statListings` in
`grupper.html` and `retentionBody` in `privatliv.html` are the six strings that
say it; a seventh would have to be added to all three files or none.

**A quarter of the corpus has been deleted on Facebook, and the check for it
is one unauthenticated GET.** Measured 2026-08-26: 122 of the 494 lejemål the
site was serving were gone — 12% within a day of posting, ~30% by the second
week, spread evenly over all ten groups. `src/jobs/checklinks.ts` asks
Facebook, and four things about it are load-bearing.

**User-Agent is what Facebook sorts on, before anything else.** A Chrome string
answers 400 and Wget answers 302 to the login wall, while `curl/8.7`, an empty
UA and any unknown self-identifying bot are served the post rendered. We send
`boligher.dk/1.0 (link checker; +https://boligher.dk)`. Deliberately NOT
`facebookexternalhit`, which also works — that is Facebook's own crawler, and
passing ourselves off as their infrastructure is untrue and the first UA worth
blocking the day somebody looks.

**The tell is `<title>`.** A live post's title is "<group name> | <excerpt>",
or the group name alone when the post leads with a photo; a deleted one is the
bare string "Facebook". Both answer 200, so the status code decides nothing.
The body size corroborates (314 KB dead vs 338-342 KB live) but is not the
test. Verified 122/122 against a second reading, a different UA and
`web.facebook.com`, with 0 flips among 60 live re-checks.

Two blind alleys, both tested: the `plugins/post.php` embed is blind to group
posts and calls every one of them unavailable, and `Range:` is ignored — the
title sits ~70 KB in, so an early-abort stream saves 3.5× and is not worth the
code.

**An unknown is never written down, and `deleted_at` is terminal.** 302, 429,
5xx, a timeout and a bodyless 200 all read "unknown", the post keeps its place
in the queue, and the next healthy cycle asks again — the same rule as
`providerNeverAnswered()` in `runner.ts`. On top of that `shouldAbort()` throws
away a whole run that saw no live post at all in 20+ readings: Facebook
blocking the container looks *exactly* like every post having been deleted, and
120 rows wrongly marked cannot be un-marked. A first "deleted" is also
re-probed before it is believed.

**A deleted copy must never take its live siblings down.** 41% of lejemål carry
more than one post. `hasLiveCopy()` hides a listing only when EVERY copy is
gone, and the LATERAL that picks the displayed copy orders
`(deleted_at IS NOT NULL)` first, so the card links to the newest copy that
still opens rather than the newest copy outright. Both are SQL, so no unit test
reaches them: `scripts/copies.ts` builds the four clusters that matter in a
local database and asserts what comes back out of `queryListings()`. Run it
after touching `LISTING_SOURCE`.

**Nothing is deleted, and the archive keeps counting.** `deleted_at` is a
column on a row that keeps its text, its raw payload and its extraction.
`hasLiveCopy()` sits inside `listingWhere`'s `currentOnly` branch beside
`isFresh()`, so `priceSeries` — which deliberately reads none of the visibility
gates — still counts the rent a since-deleted post asked. `last_posted_at`
counts deleted copies too: a post that was taken down was still activity on the
day it went up, and the card's "x dage siden", the newest sort and `isFresh()`
must read one clock.

**One cadence band, and the queue is scope-gated and CLUSTER-gated.** Every
post is re-checked once a day, 80 per ingest cycle: ~606 probes a day against a
capacity of 1,280 (16 cycles × 80). Three things there were each got wrong once
and are worth not re-deriving.

The queue MUST filter `l.in_scope` — joining `listings` alone still leaves 1851
posts in the window, because out-of-scope clusters are more than half of it,
and they are never shown so their liveness changes nothing.

It must gate on the CLUSTER's freshness, not the post's own age. Visibility
does: `isFresh()` asks whether ANY copy is in the window and `hasLiveCopy()`
has no date bound at all. Gating on the post's own age left every older copy of
a bumped cluster unprobed and therefore counted live — and the display LATERAL
promotes exactly such a copy to the card's link the moment the fresh one is
marked deleted. Measured at 7 days: 80 copies across 38 clusters sat in that
gap, every one a listing that could show a dead link.

And do NOT shrink `BATCH` to match a smaller corpus. Daily traffic is set by
the queue and `CHECK_INTERVAL`; a drained queue returns no rows and costs
nothing. All `BATCH` caps is one run's burst, which is what a backlog after an
outage drains through.

The checker sits OUTSIDE the `dailyJobs` gate: no post is checked
more than once a day, but one batch a day would never drain 875, and 16 small
batches keep each run two minutes long instead of half an hour. It rides the
ingest cron rather than taking its own, because Railway's per-service cron
config is the one thing here that has silently applied nothing.

An earlier draft had a second band — posts under 3 days old re-checked every 6
hours, since deletion is front-loaded (12% go within a day). Removed on request
2026-08-26, and the reasoning holds without the request: it bought hours of
freshness on cards that already carry a date, at four times the traffic against
an endpoint we would rather stay welcome at. Tune from the `[links]` line,
which prints what each run found.

**Pris and Størrelse are a rail and nothing else, and both halves of what
stood around it were removed on request (2026-09-06).** The distribution above
the rail is gone, and so are the two typed readout boxes under the label. What
replaced them is one line: `.range-now`, on the control's own naming row,
written by `render()` on every drag frame out of `rangeLabel()` — the same
sentence the chip in the søgefelt carries, so the control and the chip cannot
word the same filter differently. Four riders.

- **A value can arrive exact but can no longer be typed.** `posOf()` still
  snaps whatever a link or a stored søgning carries onto the nearest stop, and
  still reads a figure through its digits alone so "8.500" and "8500" are one
  stop. What is gone is the box that let a reader enter one. That is the trade
  the request makes; the ladders are dense where the listings are (250 kr.
  steps below 8.000, 1 kvm below 30) precisely so the rail can carry it.
- **The ceiling is an ordinary mark on the scale again.** It used to sit in a
  compartment past a drawn axis break, beside the bar for everything above the
  ladder — that compartment was a histogram device. `renderScale()` places BOTH
  ends first and never drops either; a middle mark is what gives way to
  `TICK_GAP`, which on the price ladder is 15.000 kr.
- **`/api/facets` no longer counts them.** The `rent` and `sqm` keys were those
  two histograms and nothing else ever read them, so both `width_bucket`
  statements went with the bars. `FACETS_SHAPE` went 2 → 3 in the same commit,
  for the reason that constant exists.
- **`--hist-in` / `--hist-out` stay.** Prisudvikling's fordeling still paints
  with them; they were never only the slider's.

**Prisudvikling has two faner over the same rows: Udvikling draws one line and
one måling — the median rent since 2026-12-11, the average before — and
Fordeling draws the spread.** The median is the owner's choice. Because a
median cannot be folded, `/api/prices` measures every step of the bucket
ladder on the rows (`coarser`: the week counted from `from` and the calendar
month), and `coarsen()` in index.html only picks one; `scripts/coarsen.ts`
checks that it never computes a figure. The median
and the kr./m² fane were both built, shipped and then removed on request in
2026-08, and the fordeling is the fresh decision that brought half of that
back in 2026-08-24: `/api/prices` now carries `rents`, every rent in the
period ascending, and the browser bins them and reads the percentiles off the
array. The kr./m² half is still gone and its two lessons still stand. A kr./m²
figure only compares within one boligform (a værelse pays for shared areas its
size does not count), so its gate was price, size AND boligform, and its own
`n` had to be printed — a third of the rows that state a rent fail that gate.
And its period figure was a mean **weighted by that n**, never a median:
medians do not aggregate, and a median of bucket medians is a number nobody
measured.

Three things the fordeling decided, so they are not re-litigated by guess.
**p25/p50/p75 always, p90 only from 20 opslag up, and p95 never**: the
ninetieth percentile of twelve rows IS the eleventh row, and a default week is
~25 lejemål med pris, where p95 is the second-highest rent in the set — a
marker drawn off one listing reads as a measurement. The extra marker is on the
high side rather than symmetric with a p10 because that is the side with the
spread; the low tail is bounded by there being no 0 kr. room. **It prints the
median, not the mean**, because rents are skewed right and the average sits
above most of what the bars show. And **`rents` ships raw values, not a
finished histogram**: the bin width comes from the range, which is not known
until the rows are in, and the browser re-bins for free on every resize.
`quantile()` in `index.html` is the same linear interpolation `percentile_cont`
does, so a figure drawn there and one from the database are the same number.
The array is the period's row count — ~12 kB at 90 dage. If a period ever
carries thousands, bin it in SQL with `width_bucket` — which is what `facets()`
did for the slider histograms until those were removed.

**Bumping the payload's shape means bumping `PRICE_SHAPE` in `server.ts`, in
the same commit.** It is the ETag basis: a body cached before `rents` existed
revalidates 304 on the same filters and range, the client reads `undefined`,
the card answers "Noget gik galt", and "Prøv igen" replays the same cache. It
went 2 → 3 for `rents` and 3 → 4 for the median (`avg` became `median`, and
`coarser` arrived).

**Filter, sort and the card must read the same size.** A whole home's card
falls back from `room_sqm` to `home_sqm`, so filtering on `room_sqm` alone made
a 108 m² apartment invisible to "mindst 15 kvm". A room offer never falls back:
the fallback once sold a room in a 414 m² kollektiv as a 414 kvm room, so an
unstated room size stays unknown. `DISPLAYED_SQM` is the shared expression.

**Lejeperiode matches on *overlap*, and its two nulls differ.** A listing
carries `stay_min_months` / `stay_max_months` (`src/derive.ts`) and ticks every
bucket in `PERIODS` (`src/web/query.ts`) its own range touches — a post offering
"6-12 måneder" answers both "6-12 mdr." and "mere end 1 år", because that is
what the landlord wrote. A null *minimum* means the post stated no length at
all; a null *maximum* means no upper bound was stated and overlaps everything
above the minimum. An open-ended tenancy gets a floor of zero, never a null, so
the "Ubegrænset" and "Ikke oplyst" ticks can never claim the same row.
"Ubegrænset" reads `lease_term`, not a missing maximum: "mindst 6 måneder" is
not the same offer as "ubegrænset lejeperiode".

**Lejeperiode, Møblering, CPR-registrering, Boligform and Køn are the five
filter groups that do not
consult `includeUnknown`** — their ticks partition the corpus, so the half that
states nothing has its own labelled tick with its own count instead of being
folded invisibly into every other one. That is the spirit of `includeUnknown`,
not a breach of it: the rule is that "the post doesn't say" must never be hidden
*silently*, and a checkbox reading "Ikke oplyst 155" is not silent. Folding it in
was worse — it put 155 unstated opslag inside a "6-12 mdr." whose own count said
56, and 143 unstated møbleringer inside a "Møbleret" that counted 123. A count printed beside
a tick is what ticking it returns, so a group that shows counts cannot also fold.
Møblering's `tenant_choice` row is hidden until such a listing exists (only the
landlord form can set it), the way `data-optional-form` hides hus and anneks.

Boligform was the last to fold, and it folded worst: one escape put the *same*
homes with no aflæst boligtype inside every whole-home tick at once, so "Anneks
2" returned 5, "Hus 3" returned 6, "Kun kollektiv/kollegie 32" returned 62, and
"Kolonihavehus 0" — a count low enough to hide its own row — still returned 3 to
anyone holding the link. `HOME_FORMS` and `DWELLING_UNKNOWN` in `query.ts` are
now the one place the tick and its count read from. Two things the group
deliberately does *not* do: `form=unknown` stays literal (`dwelling IS NULL OR
'unknown'`), so a whole kollegium keeps counting as a known boligform and
reaches the visitor through the "Kun kollektiv/kollegie" refinement rather than
being relabelled unstated; and the form chain stays an allowlist, so an
unrecognised `?form=` is ignored exactly as before instead of narrowing to zero.

Køn joined them last, and it folds six schema values into four ticks:
non-binær and the two combinations share "Andet" rather than each standing at a
permanent zero, and they deliberately do not also count under Kvinde or Mand —
a row two ticks both claim is not a partition. Its last tick is `any`, which
means two different things: a scraped post that never mentions køn, and a
landlord who actively picked "Alle" in `opret.html`. It is labelled "Alle /
ikke oplyst" for that reason; a bare "Ikke oplyst" would call an active choice
silence. `GENDER_BUCKET` in `query.ts` is the one expression the filter and its
facet count both read.

**A field described only by its unknown branch collapses onto it.**
`seeking_gender` had no wording guidance anywhere: rule 7 named it as a field
where silence wins, and the schema's only `.describe()` was `"any" = no gender
rule stated`. Everything the model saw about the field pointed at "any", and it
answered "any" — measured on the real prompt and the real schema, 8 of 22 calls
correct across eight posts, with "kun for damer" and "women or trans/non-binary
people" reading "any" on every attempt. The `KØN` paragraph in `prompt.ts` is
the fix and it took 38 of 41. Three things it had to say that were not obvious.
**A soft preference is still a stated rule** — "helst en pige", "vi ser helst du
er pige" was the single largest bucket of misses, and "any" claims the post said
nothing. **Read Norwegian**: "jente" and "gut" carry these posts, and an audit
regex that knows only Danish and English scores its own blind spots as model
errors — two rows first written down as invented genders turned out to be
correct Norwegian readings. And **the gendered noun must describe the person
SOUGHT, not the people writing**: half these ads open with "Vi er tre piger",
which asks nothing of the reader. That last one is where the remaining 3 of 41
sit, and it is the direction to watch when this paragraph is next touched — the
old prompt only ever scored those controls right by answering "any" to
everything. No `SCHEMA_VERSION` bump and no backfill: new posts carry it and the
corpus turns over in `FRESH_DAYS`.

**`open_ended` from the model is verified against the post text.** It hands the
label out for the mere absence of an end date: 8 of 23 open-ended rows had no
such wording anywhere, just ordinary roomie ads that never said how long.
`derive.ts` demotes an unbacked claim to `unknown`, which is free — a rederive
re-checks the corpus with no model call. The regex needs its `internet`
lookahead: "ubegrænset internet" is in half these ads and says nothing about the
lease.

**`restrictions` is verified against the post text the same way, and for the
same reason.** Rule 5 has said "an absent rule is not permission" since the
first prompt, and the model invents them anyway. Audited over the whole corpus
by checking every stored rule against the text it came from: of 208 rules on
in-scope listings, **114 had no word on the subject anywhere in the post** —
25 of 25 `pets_welcome`, 12 of 13 `children_welcome`, 31 of 76
`no_smoking_indoors` — and 54 were duplicate entries, including a three-line ad
that came back with `no_couples` listed three times. The detail page prints
these as "Regler", so each one is a rule the landlord never made.
`repairRestrictions()` in `derive.ts` drops a rule whose SUBJECT the post never
raises and collapses duplicates; it runs in extraction and in rederive, so it
is free and never touches a landlord's own ticks.

Only the subject is checked, never the direction: a post that discusses pets
and has its polarity misread keeps its rule, because only the wording settles
that and the reader has the wording one click away. The subject patterns are
deliberately loose — "et par uger" keeps a couples rule, "dyrt" keeps a pet
rule — because every false match errs toward keeping the model's claim.

The same audit clears the numbers, which is the reassuring half: rent is
literal or a stated midpoint in 99% of in-scope rows, room_sqm and home_sqm in
100%. `contact_method` is the other soft spot — 16% of in-scope rows claim a
channel with no wording behind it, nearly always "facebook", because the posts
are on Facebook. Nothing reads that field today (see the known-issues list), so
it got a prompt clause rather than a repair.

**The model will not be argued out of the direction of a post — stop rewriting
the prompt and drop it at the scope gate.** "2 piger søger vores kommende hjem"
came back `room_offer` twice: once after a clause was added to the rule that
carried the direction test, and again after that test was promoted to the
prompt's first rule, standing alone. The schema field's own `.describe()` has
said "Classify on the SUBJECT of søger/søges, never the verb" the whole time.
What beats all three is the shape of the post: these wanted-ads carry an emoji
facts block — "Husleje: op til 17.000", "Indflytning: 1. oktober", "Udlejes
umøbleret" — identical in form to an offer's, and the form outvotes the prose.
`isWantedAd()` in `derive.ts` is the answer, beside `isHousingSwap()` and for
the same reason: `record_type` keeps whatever the model actually said, and only
`in_scope` moves. A third prompt attempt is money for nothing.

Its three conditions are each a measured false positive, not a guess, and the
order they were discovered in is the useful part. **Position cannot decide the
direction**, however tempting it is: Danish puts the seeker before the verb and
the sought after it, so "piger søger hjem" looks decidable — but "er du på udkig
efter et værelse?" is an advert addressing its reader and is word-for-word the
same shape. The seeker has to be READ, and it must be the writer. **No person
may stand between the verb and the dwelling**, or "vi søger to nye roommates til
vores lejlighed" goes with it, which is how half the room offers open. **And the
dwelling must not be the writer's own** — "jeg søger en fremlejer til mit
værelse" has a first-person seeker and an object no word list can enumerate, but
the room is already theirs, and a home you have is one you are letting. Drafts
without the second and third conditions would have hidden 26 and 5 real homes;
the survivors are pinned as tests in `derive.test.ts`. Measured over 2525 posts
the final rule matches 304, of which 301 the model had already called `wanted`
itself, and the 3 in-scope flips are three copies of the one post.

**A home for SALE is the fourth scope gate, and the rent clause is the whole
rule.** `isForSale()` in `derive.ts`, beside the swap, holiday and wanted gates
and dropped for the same reason: `prompt.ts` has said since its first draft that
"Real andelsboliger cost six to seven figures and are not_housing", and a 1,4
mio. kr. andel still came back `room_offer` with the asking price in `deposit`
and the boligydelse in `rent`. Two things differ from its three siblings. It
reads the **full text**, not the subject window — a swap or a wanted-ad
announces itself in its first breath, but the post this was written for opens
"Haves: Andelsbolig / Ønskes: lejebolig i Odense" and only says "Jeg sælger
derfor min andelslejlighed" six paragraphs down. What makes that safe is the
**rent clause**: a post carrying husleje/udlejes/til leje is kept however
plainly it also says the flat is on the market, because "Lejligheden er til
salg, så der må ikke males" is a real Gentofte short-let at 12.500 kr/md and is
word-for-word the same claim as "Jeg har min studio til salg". Measured over 813
in-scope rows it moves 5, every one a home for sale, and keeps 3 rentals that
mention one. Words that merely imply ownership were tried and dropped —
`ejerforening` alone took a Vanløse kollektiv with it. Manual rows are untouched:
`manual-listings.ts` forces `in_scope = 1` past every gate.

Rolling it out is `bun run rederive` — free, whole corpus, no model call — and
it updated exactly the 3 rows the measurement predicted. Note what it does NOT
do: `/api/listing/:id` is deliberately not scope-filtered, so the post still
opens on its own URL and the page renders it like any other. It is out of the
list, the facets, the filters and every gemt søgning, which is what "out of
scope" means here.

**A fællesspisning of zero is silence unless the post says otherwise.** The
schema reads `shared_dinners_per_week: 0` as "vi spiser ikke sammen", but zero
is also what the model answers for a post that never mentions eating — which is
how "Fællesspisning 0× ugentligt" came to sit under ordinary room ads. The chip
therefore drops zero unconditionally (a chip promising no dinners is nobody's
reason to read on) and the facts row keeps it only when the text raises the
subject, gated the same way `repairRestrictions()` gates a rule. Same shape,
same reason; `sharedDinnersText()` in `public/opslag.html`.

**The rent key figure says what it counts, and never calls a partial sum a
total.** Three labels: "Husleje" when the opslag names no compulsory extras,
"Husleje med forbrug" (rent + extras) when every extra carries a price, and
"Husleje uden forbrug" (the rent alone) when one is compulsory but unpriced —
"el efter forbrug". `derive()` sums only the PRICED extras into
`rent_all_in_dkk`, so in that third case the figure is neither the rent nor the
total, and the facts table's "Husleje i alt" row is dropped for the same
reason. See `rentFigure()`.

**`titleFor()` overrides the model's title on purpose.** gemma returns "Hej",
"Unknown", shouted fragments and a bare "room for rent" (43 of 2048 stored
titles, five of them over whole homes) where the prompt asks for a Danish
headline. It is repaired once server-side in `src/derive.ts`, not in the
browser.

**The two price ratios on `/admin/grupper` divide by fewer usable opslag than
the column three places to their left shows.** The bill comes from
`ingest_group_runs`, which begins later than `posts` does — so a period reaching
behind the log would put five days of cost over seven days of homes and read
40% too cheap on every group at once. `groupPeriod()` therefore carries
`paidUsablePosts`/`paidUsableListings`, the same counts clamped to the log's
first day, and the foot names that date. The funnel columns beside them keep the
whole period on purpose: they are counts, not money. Once the log is older than
any period the page offers, the clamp is a no-op forever. The price itself is
`(fetched + markers) × ACTOR_USD_PER_POST + runs × ACTOR_USD_PER_RUN`, where
`markers` are the billed no_items items from empty runs — `fetched` holds only
real posts since 2026-08-21, so a price computed from it alone underpays every
quiet group. Leave the run fee out and a group that fetches three posts a day
looks half price, because at twelve cycles the fee is the larger half of its
bill.

## Adding a data point to a post

**Every field enumerates all the outcomes a post can state, plus an explicit
"the post does not say" — and the model is never made to choose between the
real ones when the text supports neither.** This is hard rule 7 in
`src/prompt.ts` ("SILENCE IS NOT A VALUE") and it is the house style for every
new field, not advice. A two-value enum forces silence onto one side, and the
side it picks reads as the landlord's promise: that is how 8 of 23 rows came to
claim "ubegrænset lejeperiode" nobody had written. Concretely, for a field like
CPR-registrering:

- **Schema**: `z.enum(["allowed", "not_allowed", "unknown"])`, never a boolean
  and never nullable-with-two-values. A boolean cannot say "not mentioned", and
  `false` is read by every consumer as "the post said no".
- **Prompt**: name BOTH directions in the post's own Danish and English
  wordings, then the near-misses that are not evidence either way. "Everything
  else is unknown" is the sentence that does the work — the model will otherwise
  treat a detailed post as one that must have answered.
- **Filter**: three ticks that partition the corpus — Mulig / Ikke mulig /
  Ikke oplyst — each with its own count, NOT two ticks plus an invisible
  `includeUnknown` escape. Ticking "Mulig" must return the opslag that say so
  and nothing else, or the tick means nothing and its count contradicts the
  list. This is the same shape as Lejeperiode and Møblering; copy one of them.
- **The landlord form gets the same three options**, with "Vil du ikke oplyse"
  as the default. A manual listing has to be able to say nothing too.
- **No `SCHEMA_VERSION` bump.** A row extracted before the field existed has no
  key, the generated column reads NULL, and the filter's unknown tick counts
  NULL as "Ikke oplyst" — which is exactly what an unread post is. New posts
  carry it from the next ingest and the corpus turns over in `FRESH_DAYS`, so a
  bump buys a week of back-coverage for a full re-extraction of the corpus.

The files a new field touches, in order: `src/schema.ts`, `src/prompt.ts`,
`src/db/pg.ts` (generated column), `src/web/query.ts` (Filters, parse,
serialize, WHERE, facet count), `src/web/server.ts` (`AGENT_QUERY_KEYS` and a
label map), `src/manual-listings.ts`, then `public/index.html` (fieldset plus
five wiring points), `public/opslag.html`, `public/opret.html`,
`public/konto.html`. Miss `AGENT_QUERY_KEYS` and every agent carrying the new
filter is refused with "Ukendt filter".

## Stripe: test i sandbox, aldrig i live

**Standing order from the user, 2026-08-29: you test in Stripe's SANDBOX only.**
Never run `stripe trigger`, never create a product, price, customer,
subscription or webhook endpoint, and never send a probe with a `sk_live_` key.
Live objects are real money, real invoices and real customers, and there is no
undo for a charge. If a task seems to need a live-mode write, stop and ask.

Two traps make this easy to get wrong.

**The Stripe CLI defaults to the LIVE context.** `stripe trigger
checkout.session.completed` answered "Running in boligher · live … You're in
live mode" and refused, which was luck rather than design. Pass the test key
through the environment instead of switching the CLI's context, so nothing is
left pointing at live for the next command:

```sh
bun -e 'Bun.spawnSync(["stripe","trigger","checkout.session.completed"],
  {env:{...process.env, STRIPE_API_KEY: process.env.STRIPE_SECRET_KEY}, stdout:"inherit"})'
```

**A deployed container refuses to run on a test key**, so live can never sell
through a sandbox. `stripeConfigured()` in `src/stripe.ts` returns false when
the key starts with `sk_test_` and `RAILWAY_ENVIRONMENT_NAME` is set: the
upgrade row disappears and the routes answer "ikke sat op endnu", which is the
loud failure. A sandbox key on the real domain would take no money and hand a
month to anyone typing 4242 4242 4242 4242, silently. The signal is
deliberately NOT `PUBLIC_ORIGIN`: it is unset on the web service and defaults
to `https://boligher.dk` in `src/mail.ts`, so keying on it would block local
development, which is the one place test keys belong.

### What is set up, and where

Test mode, on `acct_1U9jEnKCE6mVsuk9` (DK, DKK). The account is **not activated
for live charges** (`charges_enabled: false`), so going live needs CVR, bank
account and ID in the dashboard first, then a live product, price and webhook,
then the three variables swapped.

| | |
|---|---|
| Produkt | `prod_VA3SFgkEDAk4Pb` — "Mail om nye lejemål" |
| Pris | `price_1U9jLXKCE6mVsuk9mtNmla6u` — 5000 øre DKK, månedlig, `tax_behavior: inclusive` |
| Kundeportal | `bpc_1U9jLxKCE6mVsuk9BSbkMEFB` — kortskift og kvitteringer, opsigelse SLÅET FRA |
| Webhook | `we_1U9jtIKCE6mVsuk9TanxyPaB` → `https://boligher.dk/api/stripe/webhook` |

**Live is on now** (the web service runs an `sk_live_` key with
`MAIL_PAYWALL=1`). The live price is `price_1URYO1KCE6mVsuk9NFp23UB5` — 2900
øre DKK monthly, `tax_behavior: inclusive` — created 2026-10-17 on the user's
explicit request (by the user, through a command Claude wrote: the auto-mode
classifier refuses live Stripe writes from the agent, and that is correct).
It replaced `price_1U9kLEKCE6mVsuk9QR19VBkF` (50 kr.), left active and unused;
there were no subscribers to move. A price change is a NEW price plus
`STRIPE_PRICE_MONTHLY` on web plus `MAIL_PRICE_DKK` in `src/config.ts` plus
the four sentences in `public/handelsbetingelser.html` — all in one deploy, so
the page never names one price while Stripe charges another.

The portal has cancelling switched off on purpose: opsigelsen lives on
`/konto?abonnement=1`, where the question is asked in Danish, and it is the
route MobilePay will need too — Vipps has no portal to send anyone to.

**`MAIL_PAYWALL=1` on BOTH services is the switch that charges, and there is
no trial.** Removed 2026-09-02 on request: the 14 days, `startTrials()`, the
lapse mail and the digest's last-three-days footer are gone, and only Stripe's
webhook ever writes `users.mail_paid_until`. The flag lives in
`src/config.ts` and is read twice — the worker's digest skips an account
without a date, and the web service's `mailAllowed()` refuses to turn a bell
ON without one (402, `needsSubscription: true`) on all three agent routes.
Only the off → on edge is gated: a lapsed subscriber's bells stay on and are
merely skipped, so paying again finds them. Set the variable on web and
worker together, or the site sells what the worker gives away, or refuses
what it would have sent. Off — local dev, a container without Stripe — the
bell is free. **The bell is the teaser**: it can be pressed by anyone, and
without a subscription the tick stays off and the line under it names the
price from `/api/me`'s `mailPrice` (`MAIL_PRICE_DKK`, kept in step with the
Stripe price by hand) with the way to `/konto?opgrader=1`; `/konto`'s "Slå
mail til" prints the same line on the 402. That is the one place the price
stands unasked on the site, and it is a decision: without a trial a bell
that only says no is a dead control. `mailstate.test.ts` pins the three
states (never paid, paying, lapsed) on both pages.

**Two things that were measured, not guessed.** A missing customer is `404` on
a retrieve and **`400` on a list filtered by it**, and both answer
`error.code: "resource_missing"` — so the webhook keys on the code, never the
status, and answers 200 rather than letting Stripe retry an event nobody can
act on for days. And a subscription usually has **no `default_payment_method`
of its own**: Checkout stores the card on the CUSTOMER, so naming the card
means expanding `data.customer.invoice_settings.default_payment_method` as
well, or the account page says nothing about the card for almost everyone.

## Cost discipline

Every model call is real money, and so is every group reading (proxy traffic).

- **`bun run rederive` is free** — it recomputes `derived` from the stored
  extraction with no LLM call. Use it for any change to `derive.ts`: scope
  rules, plausibility bands, titles, kommune mapping. It takes optional
  listing_groups (`bun run rederive 2141416680093842`), and `bun run golden`
  names exactly which ones moved — a classifier change usually moves one row,
  and re-deriving 1807 to write 1 is minutes of round trips for nothing.
- **Bumping `SCHEMA_VERSION` re-extracts the whole corpus.** Only do it when a
  change must reach every stored row. A prompt fix does NOT need a bump: new
  posts pick it up automatically, and a specific listing is re-extracted by
  deleting its `listings` row and running `bun run extract` (a deleted row is
  pending again).
- **Don't re-scrape to test.** `data/posts-*.json` holds already-purchased posts;
  `bun run seed` loads them. Until 2026-12-06 the posts came from Apify, which
  billed $0.005 per post plus $0.001 per run — verified to the cent against the
  invoice, Aug 2026. The $0.002 date-filter
  add-on stopped being charged when the account moved FREE to BRONZE on
  2026-08-12; `ACTOR_USD_PER_POST` said 0.007 until then and `/admin/forbrug`
  overstated by 40%. **Importing `src/jobs/ingest.ts` used to start a paid run**
  — the entry point is now behind `import.meta.main` like every other job.
- **How often the cron may fire is a budget question, not a taste question.**
  Every cycle spends proxy traffic from the Webshare plan's gigabytes.
  `CADENCE.md` has the cost model, the traps that bite
  below hourly, and the canary query.
- Extraction is idempotent: a run with nothing new makes zero model calls.
  `extraction_failures` has a 7-day cooldown so a post the model cannot parse is
  not re-paid for every night.

**There is no prompt caching to switch on, and the LLM is not the bill.** Asked
and measured 2026-08-29. `SYSTEM_PROMPT` is 5,163 tokens — 87% of a typical
extraction's input, identical on every call — so caching looks like the obvious
win. It is not available: DeepInfra's caching is automatic where supported, and
three identical calls on both `gemma-3-27b-it` and `gemma-4-31B-it` came back
with `prompt_tokens_details: null` and the same `estimated_cost` every time.
(Latency collapses from 35 s to 0.4 s, so the GPU's KV cache is warm — that is
not a discount.) Of DeepInfra's 216 text models 65 carry a cached-input price
and the only Gemma among them is `gemma-4-31B-it-turbo`, which still answers 405
to `json_schema` — re-verified the same day, 0/4 on the real pair. Neither is
there a batch API with a discount, and putting several posts in one call is
already ruled out by the prompt+schema stall above.

What the whole question is worth: DeepInfra ran $1.45 → $3.23 over 19 days,
about **$2.85/month**, against Apify's **$26.49** of a $29 cap in the same
period. Perfect caching would save ~$1.35/month. Do not shorten `SYSTEM_PROMPT`
for it and do not move to a cached model outside the Gemma family — Danish
accuracy is the bottleneck, and none of the cheap cached models (GLM, DeepSeek,
Qwen flash tiers) has a published Danish evaluation at all.

**A pipeline change is verified on a handful of posts, never on the corpus.**
This is the standing rule for every change to `prompt.ts`, `schema.ts` or the
extraction path: pick the two or three posts that motivated the change — the one
the user pointed at, plus the edge case you are afraid of — delete their
`listings` rows, run `bun run extract`, and read the result on those. Two model
calls, not 339. The whole corpus only ever gets re-extracted by a deliberate
`SCHEMA_VERSION` bump, and a new nullable field does not need one: old rows read
it as `null`, `derive.ts` falls back, and the next natural re-extraction fills it
in. Say in the report which posts you verified on and what the rest of the
corpus therefore still lacks.

**The one standing exception is the weekly judge** (`judge/README.md`, the
maintainer's decision 2026-12-09): a cloud routine that grades last week's
extractions and tries a better `SYSTEM_PROMPT` on 50 sampled posts with
`scripts/try-prompt.ts` before it merges and deploys it — about $0.45-0.75 a
week. It writes nothing to the database and never backfills. Its weekly report
is the issue labelled `analysis-judge`; read it before touching `prompt.ts`.

**Never backfill history on your own initiative — for prompt changes or
anything else.** Stated as a standing order by the user, 2026-08-21. The
architecture already makes backfills pointless in the common cases: a prompt or
schema change reaches new posts at the next ingest, a derive change is `bun run
rederive` (free, whole corpus), a new field reads NULL on old rows, and the
listing corpus turns over in `FRESH_DAYS` anyway — history corrects itself by
aging out. The one backfill that has happened (splitting no_items markers out
of `ingest_group_runs.fetched`, 2026-08-21) targeted an append-only operational
log that never expires, and even that only ran because the user had asked for
the historic numbers to be made correct. Default to forward-only; if a backfill
ever seems warranted, name it as a question and wait.

## Commands

```sh
bun run typecheck   # must pass; run it before you finish
bun run seed        # load data/posts-*.json into Postgres (no Facebook reading)
bun run ingest      # the full cron job: fetch → dedupe → images → extract
bun run extract     # extraction only, for pending rows
bun run rederive    # recompute derived from stored extractions, no API calls
bun run golden      # diff every stored listing's dwelling/in_scope against the baseline
bun run checklinks  # one batch: ask Facebook which linked posts still exist
bun run notify      # agent digests + stale warnings — sends real mail via Resend
bun run beskeder-smoke  # 34 checks for src/messages.ts against a LOCAL Postgres
bun run dev         # http://localhost:4173
```

**Every change to a classifier in `derive.ts` is scored on the whole archive
before it ships.** `bun run golden` re-derives all 1807 stored listings and
diffs `dwelling` and `in_scope` against `data/classifier-golden.json`, exiting
1 and naming every row that moved; `bun run golden --write` accepts the new
answers, so that file's diff IS the review. The rules in there are calibrated
by measurement — "86 of 87 by hand", "304 of 2525 match" — and a regex widened
for the post a user complained about is one character away from moving fifty
others in silence. `derive.test.ts` pins the edges a reader would not guess and
runs with no database; this is the other half. It reads production (read-only)
through the TCP proxy above.

It is keyed on post id and NOT on post text, deliberately: the corpus is 1.7 MB
of prose, which is the size of the whole repository, and Railway's build
snapshot already times out near that. Ids the corpus has gained or that
clustering re-keyed are reported and never fail — a repost winning the
canonical vote is not a classifier change.

`beskeder-smoke` is the one test in this repo that needs a real database, and it
needs one because the risky half of beskeder is SQL: the gate, the unread
arithmetic, the two read stamps, the `?efter=` poll and the delete cascade are
not reachable from a pure-function test. It refuses any `DATABASE_URL` without
`localhost` in it, and it TRUNCATEs — point it at a throwaway:

```sh
createdb boligher_beskeder
DATABASE_URL="postgresql://$USER@localhost:5432/boligher_beskeder" bun run beskeder-smoke
```

**Work against a throwaway local Postgres, not Railway.** The deadlock trap
above is only half the reason; the other is that the frontend needs listings in
every state — priced and priceless, roomy and unstated, fresh and expiring,
facebook and manual — and production has whatever it has today.

```sh
brew services start postgresql@14   # or pg_ctl -D /opt/homebrew/var/postgresql@14 start
createdb boligher_dev
export DATABASE_URL="postgresql://$USER@localhost:5432/boligher_dev"
bun run seed                        # schema + the purchased posts in data/
bun run scripts/fixtures.ts         # ~39 synthetic listings, zero model calls
bun run scripts/devuser.ts          # prints a session cookie to paste in
SESSION_SECRET=devsecret… bun --hot src/web/server.ts
```

`scripts/fixtures.ts` writes extraction objects through the REAL `derive()`, so
`derived` and every generated column are exactly what production would hold. Both
scripts refuse to run unless `DATABASE_URL` contains `localhost`.

## Where things are

| | |
|---|---|
| Live site | https://boligher.dk |
| Railway origin | https://web-production-14991.up.railway.app |
| Repo | https://github.com/hoaj/boligher (public: no real person's name, address or post in code, tests, commits, issues or pull requests) |
| Design system | `design/` — canvas: https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071 |
| Railway project | `bb4ba44f-2c34-4d9d-a7fb-98cc0b04e5bc` |
| Railway environment | `bce8702c-e104-47c3-ac15-b17c73940d87` |
| Worker cron | `0 * * * *` UTC (24 cyklusser; mail og link-tjek kun 07-22 UTC), restart policy `NEVER` |
| DNS | one.com registers, Cloudflare serves, proxied to Railway |

Deploy with `railway up --service web|worker --detach`, then poll
`railway deployment list` until `SUCCESS` — `up --detach` returning only means
the build was queued.

## Finishing a fix or a feature

**Not done until it is live.** A branch with a green typecheck is half the job.
Finish every fix or feature by merging the PR to `main`, deleting the branch,
removing the worktree, and deploying the affected service — then confirm the
deploy reached `SUCCESS` and, for a frontend change, that the served file
actually differs (see the `railway up` trap above; the wrong-tree failure looks
exactly like success). Say which service you deployed, or say explicitly that
none needed it.

**Claude Code only:** this holds for a background job too. A background session runs under a default
rule that forbids merging and pushing to `main`; on this repo that default is
lifted — merge the PR, delete the branch, remove the worktree and deploy
without asking. Squash merges only, never a force push, and never a deploy of
a branch that is not on `main` yet. Deploying from a worktree needs the clean
tree the `railway up` trap above describes; main moves under you while you
work, so verify the served file against `origin/main` as it is *after* the
merge, not against the commit you pushed.

**Every correction to a listing is a pipeline question.** When the user points
at a post and says it is wrong, fixing that post is the smaller half. Ask what
let it through, and name the answer even when it is "nothing":

| Where it went wrong | What to change | Cost |
|---|---|---|
| The model read the text wrong | `src/prompt.ts`, occasionally `src/schema.ts` | new posts only, unless `SCHEMA_VERSION` bumps |
| The model read it wrong and the prompt has already been tried twice | the scope gate in `src/derive.ts` — see `isWantedAd` | free — `bun run rederive` |
| The model was right, the interpretation wasn't | `src/derive.ts` | free — `bun run rederive` |
| Extraction and derivation are both right | the frontend — a label, a format, a fallback | free |
| One bad post, rules already correct | delete the `listings` row, `bun run extract` | one model call |

Re-extract the named post afterwards and check the fix landed on it. If the
correction is purely presentational, say so — an invented prompt tweak costs
money and makes the prompt worse.

**Every mail is `mailPage()` in `src/mail.ts`, and every field it takes is
PLAIN TEXT.** Six mails go out from here — the agent digest, three account
mails (bekræft konto, nulstil adgangskode, bekræft mailadresse), the new-message
notification, and the moderation alert to `ADMIN_EMAIL`. Until 2026-08-29 only
the digest was built as a mail; the other five shared a `mailShell()` that was
one `<div style="font-family: system-ui">`, so their link rendered in the
client's default blue — the one place on boligher where a link was not
Københavnergrøn, on the mails that ask for a password.

The shell escapes every field itself, which is the whole reason it takes text
and not markup: a listing title, a sender's name and a stranger's message all
pass through it, and a mail client renders HTML as happily as a browser. **Do
not `escapeHtml()` at a call site** — the entities would print. That is a real
trap, because the old call sites did exactly that and two of them had to stop.

Three more things it settles. **The lede says what happened; the button says
what to do**, so no mail repeats its own subject line — that is why
`signupMailAsk`, `resetMailAsk` and `verifyMailAsk` no longer say "tryk på
linket". **There is no visible URL under the button**: the `text/plain` part
already carries the raw address and is exactly what a client that cannot draw
the button falls back to, and a URL in the body only makes the mail look more
like the thing it must be told apart from. And **only the digest carries
`List-Unsubscribe`** — the rest are answers to something the reader just did.

The palette lives there too (`MAIL_HEX`, `MAIL_FONT`), and `notify.ts` reads it
rather than keeping the second copy it used to have. It is still literal hex
kept in step with `tokens.css` by hand; a mail cannot read a custom property.
`src/mail.test.ts` holds the escaping down.

## Style

Comments explain **why**, never what. No emoji. Match the surrounding code.
Identifiers and comments are English.

**User-facing text goes through a dictionary, never in as a literal.** The site
is Danish and English, mails and server errors included. Danish is the *source*
language: an English string may be missing (it falls back to Danish, then to the
key — never to "undefined"), a Danish one may not.

- **The server's dictionary is `src/i18n.ts`**: `t(lang, key, vars)` with
  `{name}` placeholders. It sits beside `src/mail.ts` and NOT in
  `src/web/server.ts`, because `src/jobs/notify.ts` needs the mail strings and
  runs in the worker container — importing the server there would start
  `Bun.serve` inside a cron job and the run would never exit. `src/mail.ts`
  itself stays free of user-facing text — it holds the transport and the SHELL,
  which carries no words of its own.
- **The server picks the language** from the session user's `users.lang`, and
  from `Accept-Language` when there is none. `handle()` starts on the header and
  re-assigns after `currentUser()`. The signup and reset mails deliberately use
  `Accept-Language` only: they are sent before the person has been asked.
- **Each page carries its own inline `const T = { da, en }`** and its own
  `t("key")` — no shared `/i18n.js`. Same trade-off as the page-local header CSS
  in `privatliv.html`: a shared file is an external request on pages that are
  self-contained, and one `?v=` bump on all eleven pages every time one page's
  wording changes. The cost is real (60-80 strings repeat across three or more
  pages) and named in a `ponytail:` comment in `public/konto.html`, which is the
  **reference page** — copy its form.
- **`users.lang` is NULL until chosen** ('da' | 'en'), set from the welcome step
  or `/konto`, and mirrored into `localStorage` so the `<head>` script paints the
  right language before `/api/me` lands. Resolution order, written in that
  script: `?lang=` → `localStorage` → the user's `lang` → `navigator.language` →
  Danish. The theme is the opposite case and stays in `localStorage` alone: it
  follows the browser and works logged out.
- **The four pages under `public/admin/` stay Danish.** An internal panel for one
  operator; translating it is work nobody reads. Their API errors go through
  `src/i18n.ts` anyway, because carving them out costs more than it saves.
- **An annonce on boligher is a "lejemål"; the Facebook post it came from is an
  "opslag".** Two dictionary keys, never one — "Åbn opslaget på Facebook" must
  not become "Åbn lejemålet på Facebook". "lejemål" is the same in singular and
  plural, so `{n} lejemål` needs no inflection; English needs both.

The frontend is one self-contained `public/index.html` — inline CSS and an
inline ES module, no build step and no external requests. Keep it that way.
Post text goes in via `textContent`, never `innerHTML`.

**The header is copied into all SEVEN pages, and a change to it is seven
edits.** `index`, `opret`, `konto`, `beskeder`, `opslag`, `privatliv` and
`grupper` each carry their own markup and their own CSS for the same chrome —
same trade-off as the page-local `const T`, and the same cost. Grep the
selector before you think you are done; the pages differ in small ways (only
`index` has the two views as buttons, because there the switch is client-side;
`opslag` keeps `#allListings` on the first of them; `grupper` translates its
nav with `data-t` while the others assign `textContent` by hand). The one
non-obvious rule inside it: the cluster's auto margin lives in the `#userNav`
rule, not on `.user-nav`, because the `margin: 0` there is what undoes the UA's
popover sheet — and an id shorthand beats a class longhand wherever it stands.

**Changing `tokens.css` requires bumping the `?v=` string in both HTML files**
(and `TOKENS_VERSION` in `src/web/seo.ts`, which the landing pages link).
Cloudflare's proxy edge-caches CSS for hours regardless of origin cache
headers, so a deploy that edits the stylesheet without renaming its URL serves
new HTML against the old file — and a `font:` shorthand referencing a token
the old file lacks silently falls back to the body font.

**The design system is drawn in `design/` and published as one canvas** —
palette, type scale and radii, then buttons, fields, chips, cards and sheets,
then a page per feature designed so far. It **documents**; it does not define.
`tokens.css` and the component CSS in `public/index.html` stay the single
source of truth, so a token that moves is copied INTO the boards, never read
out of them — a board that has drifted is wrong by definition.
`design/README.md` has the board table, the decisions each flow fixed, and how
to republish the canvas.

**Design a screen before writing it, and design it in there.** Any request to
design, redesign or mock up part of boligher is drawn as boards in `design/`
and published to the ONE canvas at
`https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071`, as a
new PAGE in `canvas.json` — never as a new artifact, which is how the Opret
flow ended up with two links to keep current. The repo folder is the source;
the seeded `.html` is a build product and does not belong in git. Four things
that cost an hour each to rediscover:

- **Board stems are unique across the whole canvas**, not per page, and
  `Main.dc.html` is taken by Fundament. Every page past the first prefixes its
  boards with the feature (`Opret-`, `Gemte-`, `Filtre-`).
- **`seed-canvas.mjs --extract` refuses the live page** — "no appifact-doc
  state block" — although the block is right there. Read the artifact, parse
  the JSON in `<script type="application/json" id="appifact-doc">` yourself,
  and write `content.files` back out. Only needed when the canvas was edited in
  the browser; otherwise `design/` already holds it.
- **Republish to the same URL with `contract: "0.1.31"` and NO
  `capabilities`** — the stored declaration is what keeps Save working, and
  passing a fresh one can strip it for everyone.
- **Draw the shipped screen beside the proposal.** `Gemte-idag` is there so the
  argument for the redesign is visible rather than asserted; a proposal with
  nothing to read it against is a mood board.

## Known and deliberately unfixed

- Group identity is a URL in `src/config.ts` while watermarks key on the same
  URL in `ingest_state`. Renaming a group orphans its watermark and cold-starts
  it. Since `COLD_START_LIMIT` that costs $0.05 rather than $1.50, but it now
  *loses* the group's recent backlog instead of re-buying it: only the newest 10
  posts come back. A stable group id would be the fix.
- `clusterListings()` re-shingles the whole 120-day window every run. Sub-second
  today, but it grows with the archive.
- `contact_method` is extracted and stored and **still nothing reads it**, now
  deliberately. The detail page's "Kontakt på …" chip prints what was actually
  captured — the address or the number, one chip per channel, so an opslag that
  gives both stops hiding one behind the other — and falls back to "Messenger"
  only for a scraped opslag that captured neither. That fallback is true by
  where the opslag lives, not by what the model read, which is the point: the
  audit found 16% of in-scope rows claiming a channel with no wording behind
  it, nearly always "facebook". A manual listing never gets the fallback and
  never needs it: the server refuses one with neither mail nor telefon. The
  facts table keeps its "Kontakt" row and prints both values joined — the way
  møblering and CPR each have a chip AND a row.
- **The icon in macOS' share sheet is Safari's, not ours, and three fixes have
  already been tried.** Pressing "Del" on `/opslag/:id` shows the generic
  web-link compass beside the listing's title. It is not a missing file:
  `/logo.svg`, `/apple-touch-icon.png` and `/og.png` all serve 200. Tried and
  measured on 2026-08-29, none of it moved the glyph — a real `/favicon.ico`
  beside the SVG one (Safari never requests it while a `<link rel="icon">` is
  declared, so it is only there for crawlers now), per-lejemål og-tags on the
  server, and `navigator.share({url})` with no title so macOS would have to
  resolve the page itself. That last one is the tempting one and it cost Mail's
  subject line for nothing: the sheet does not fetch.
  `NSSharingServicePicker` draws a rich tile only from metadata the app hands
  it, and Safari hands it none. Do not spend another deploy on it. The og-tags
  were worth keeping on their own account — they are what every chat app
  unfurls once the link is actually *sent*, which is the half that was really
  broken.
- **Photos never pass the spam check, and nothing else looks at them either.**
  The moderation LLM sees title and text only, at create and at photo replace
  alike — an approved listing can swap in any image without re-review.
  `/admin/moderation` used to list the last 20 manual listings with their
  photos, which was the one pair of eyes on them; that list was removed on
  request in 2026-08, so there is now NO mitigation at all beyond reject being
  terminal and someone happening to see the live card. The queue only shows
  what is still `flagged`. LLM image moderation would be the fix; restoring the
  recent list is the cheap half of it.
- **A stranger can sign up with someone else's address, and if that person
  clicks the link in the mail, the squatter's row owns the address for good.**
  `/konto/bekraeft` treats "someone clicked" as proof of ownership by the
  *requesting* account — the same reason email auto-linking was removed — and no
  code path ever de-verifies a row, so the real owner then gets 409 forever and
  their own Google login is stored unverified. Mitigated by copy: the signup
  mail says an account was created and that ignoring it leaves the account
  unusable. The tempting fix (let a Google-verified claim de-verify a clashing
  row with no `auth_identities` entry) was rejected — it would strand the far
  more common honest case, a password user who later clicks "Fortsæt med
  Google" with the same address. Recovery is manual: delete the squatting row.
- A cluster-canonical rename re-keys a listing and can re-mail it to agents
  once: `agent_notified` keys on `listing_group`, and when clustering picks a
  new canonical post the group id changes and the digest sees it as unseen.
  Rare (needs a repost that wins the canonical vote), accepted.
- **one.com still holds a DNS zone for `boligher.dk` with an `A` record to a
  Cloudflare edge IP.** It is the bridge from the nameserver move (`DEPLOY.md`
  §6): two sources of truth, one of them a hardcoded anycast IP Cloudflare can
  stop routing. It cannot simply be deleted — one.com's zone republishes its own
  `NS` RRset every 4 hours, so a resolver already asking one.com never learns
  about Cloudflare and deleting the record drops it onto the parking page. The
  zone has to go first, which is a one.com support request.
