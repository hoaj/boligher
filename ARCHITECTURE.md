# boligher — arkitektur

## Overblik

```
   Apify                        RAILWAY PROJECT "boligher"
   facebook-groups-scraper
   (betalt, ~$2.60/1000 posts)
            │
            │  kun posts nyere end watermark
            ▼
   ┌────────────────────┐
   │  worker            │   cron: 0 5 * * *  (07:00 CET)
   │  jobs/ingest.ts    │   Bun, ingen HTTP-port
   │                    │
   │  1 fetch (delta)   │────────────────┐
   │  2 dedupe          │                │ download billeder
   │  3 images ─────────┼──────────────► │ mens FB-URL'en lever
   │  4 LLM extract     │                ▼
   │  5 watermark       │        ┌──────────────────┐
   └─────────┬──────────┘        │  Bucket (S3)     │
             │                   │  img/<sha256>    │
             │ SQL               │  immutable       │
             ▼                   └────────┬─────────┘
   ┌──────────────────────┐               │
   │  Postgres            │               │
   │  posts               │               │
   │  listings            │               │
   │  images              │               │
   │  ingest_state        │               │
   │  extraction_failures │               │
   └─────────┬────────────┘               │
             │                            │
             ▼                            │
   ┌─────────────────────────┐            │
   │  web                    │◄───────────┘
   │  Bun.serve              │   /img/:hash → bucket, immutable cache
   │  GET /                  │   statisk shell + logo
   │  GET /opslag/:id        │   detaljeside, samme shell
   │  GET /api/listings      │   filtrering i SQL, ETag
   │  GET /api/listing/:id   │   ét opslag, fuld tekst + billeder
   │  GET /api/facets        │   tællinger pr. område
   └─────────┬───────────────┘
             │
      Cloudflare (proxy)
             │
        boligher.dk
```

Tre Railway-ressourcer: **worker** (cron), **web** (HTTP + domæne), **Postgres**, plus en **bucket** til billeder.

Cloudflare ligger foran, fordi Railway ruter apex-domænet via `CNAME`, og et
apex ikke må have en `CNAME`. Cloudflares CNAME-flattening svarer med `A`-records
i stedet. Se `DEPLOY.md` §6 — den beskriver også hvorfor one.com blev ved med at
svare efter navneserverskiftet.

## Hvorfor det er delt sådan

**Worker adskilt fra web.** Ingestion er langvarig (Apify-kald + LLM pr. opslag) og kører én gang i døgnet. Web skal svare på millisekunder. Delte de en proces, ville et cron-run gøre siden langsom, og en web-genstart kunne afbryde en ingestion midt i.

**Postgres frem for SQLite.** Railway-containere har flygtig disk — en SQLite-fil ville forsvinde ved hver deploy. Postgres er også det, der gør det muligt for worker og web at være to processer mod samme data.

## Inkrementel hentning

`ingest_state` holder ét vandmærke pr. gruppe:

```sql
CREATE TABLE ingest_state (
  group_url        text PRIMARY KEY,
  last_post_at     timestamptz,   -- nyeste post.time vi har set
  last_run_at      timestamptz,
  last_run_status  text,
  posts_seen       int
);
```

Hvert run sender `onlyPostsNewerThan = last_post_at - 6 timer` til Apify. Overlappet på 6 timer er med vilje: Facebooks feed-rækkefølge er ikke strengt kronologisk, og et opslag kan dukke op lidt forsinket. Dubletter koster ingenting, fordi de afvises på primærnøglen — et *manglende* opslag koster et døgn.

Ved allerførste run er `last_post_at` NULL, og vi henter `onlyPostsNewerThan = "14 days"`.

## Dubletkontrol — fire lag

| Lag | Nøgle | Fanger |
|---|---|---|
| 1 | `legacy_id` (primærnøgle) | Samme opslag hentet igen i overlapsvinduet |
| 2 | `content_hash` (sha256 af normaliseret tekst) | Reshares — andet post-id, samme tekst |
| 3 | 5-ords shingles + Jaccard ≥ 0.6 | Let redigerede genopslag |
| 4 | Samme `author_id` + ord-Jaccard ≥ 0.75 + ens numerisk fingeraftryk | Korte krydsopslag i flere grupper, hvor én rettet dato vælter shingle-målet |

`legacy_id` er det numeriske Facebook-id. Verificeret: det er identisk med tallet i permalink-URL'en på alle opslag i stikprøven, og i modsætning til `id` (base64, indeholder viewer-kontekst) er det stabilt på tværs af kald.

Lag 4 findes, fordi shingles er skrøbelige på korte tekster: ét rettet ord i et opslag på 14 ord fjerner halvdelen af dets 5-grammer. Ordoverlap alene kan til gengæld ikke skelne "samme fremleje, ny dato" fra et bureaus skabelon-opslag, hvor kun prisen er skiftet ud — begge lander på ~0,85. Skillelinjen er tallene: pris, værelser og kvm identificerer boligen, så det numeriske fingeraftryk skal være ens, mens tal, der står op ad et månedsnavn (datoer), er undtaget. Klyngens *nyeste* kopi er den, der vises og ekstraheres fra — et redigeret genopslag overskriver de ældre kopier, mens klyngens id (ældste opslag) bliver stående, så URL og ekstraktionsnøgle er stabile.

## Billeder — vi er nødt til at gemme dem selv

Facebooks CDN-URL'er bærer en `oe=`-parameter, som er udløbstidspunktet i hex. Målt på de faktiske data:

```
oe=6A7E9EBE → 2026-08-14  (≈ 104 timer)
oe=6A7EB7E0 → 2026-08-14  (≈ 106 timer)
```

**Under fem døgn.** Hotlinking ville give 403 på alt ældre end en uge, så billederne hentes under ingestion, mens URL'en stadig virker, og lægges i bucket'en under `img/<sha256>.<ext>`.

Indholdsadresseringen gør to ting: identiske billeder på tværs af opslag lagres én gang, og `/img/:hash` kan sættes til `Cache-Control: public, max-age=31536000, immutable`, fordi indholdet aldrig kan ændre sig for en given hash.

Grænser: maks 6 billeder pr. opslag, maks 5 MB pr. billede, og videoer gemmes kun som thumbnail.

## Caching

| Lag | Politik |
|---|---|
| `/img/:hash` | `max-age=31536000, immutable` — indholdsadresseret |
| `/api/listings` | `ETag` af nyeste tidsstempel + rækketal for `listings`, `images` og `posts`, plus filtrene; `304` ved match |
| `/api/facets` | `max-age=300` — tællinger må gerne være 5 min gamle |
| `/` | `max-age=60`, CSS inlinet i shellen; kun `tokens.css` hentes separat (med `?v=`-cache-bust, se `CLAUDE.md`) |

Data ændrer sig én gang i døgnet, så alt kan caches aggressivt. LLM-kald sker kun for opslag, hvis `text_hash` eller `schema_version` er ændret — et gen-run uden nye opslag koster nul i API-forbrug.

## Omkostninger

| Post | Estimat |
|---|---|
| Apify | ~$2.60 / 1000 posts |
| LLM (gemma-4-31B-it) | ~$0.005 / opslag — kun nye |
| Railway | Hobby-plan, ~$5/md + forbrug |
| Bucket | Ubetydeligt ved dette volumen |

Ved 20 nye opslag i døgnet fra én gruppe: under $1/md i API-forbrug.
