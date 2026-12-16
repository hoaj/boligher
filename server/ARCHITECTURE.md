# boligher — arkitektur

## Overblik

Opslagene læses med vores egen scraper, [facebook-groups CLI'en](https://github.com/hoaj/facebook-groups-plugin).

```
   facebook-groups CLI          RAILWAY PROJECT "boligher"
   Chrome, logget ud, via
   Webshare residential proxy
            │
            │  kun posts nyere end watermark
            ▼
   ┌────────────────────┐
   │  worker            │   cron: 0 * * * *       (hver time, døgnet rundt)
   │  jobs/ingest.ts    │   Bun, ingen HTTP-port
   │                    │
   │  1 fetch (delta)   │────────────────┐
   │  2 dedupe          │                │ download billeder
   │  3 images ─────────┼──────────────► │ mens FB-URL'en lever
   │  4 LLM extract     │                ▼
   │  5 notify (mail)   │        ┌──────────────────┐
   │  6 watermark       │        │  Bucket (S3)     │
   └─────────┬──────────┘        │  img/<sha256>    │
             │                   │  immutable       │
             │ SQL               └────────┬─────────┘
             ▼                            │
   ┌──────────────────────┐               │
   │  Postgres            │               │
   │  posts               │               │
   │  listings            │               │
   │  images              │               │
   │  ingest_state        │               │
   │  extraction_failures │               │
   │  users               │               │
   │  auth_identities     │               │
   │  sessions            │               │
   │  email_tokens        │               │
   │  agents              │               │
   │  agent_notified      │               │
   │  user_listings       │               │
   └─────────┬────────────┘               │
             │                            │
             ▼                            │
   ┌─────────────────────────┐            │
   │  web                    │◄───────────┘
   │  Bun.serve              │   /img/:hash → bucket, immutable cache
   │  GET /                  │   statisk shell + logo
   │  GET /opslag/:id        │   detaljeside, samme shell
   │  GET /opslag/:id/facebook│  302 → Facebook, kun med session
   │  GET /api/listings      │   filtrering i SQL, ETag
   │  GET /api/listing/:id   │   ét opslag, fuld tekst + billeder
   │  GET /api/facets        │   tællinger pr. område
   │  /auth/*  /api/me       │   login (Google/Facebook), konto
   │  /api/agents  /api/mine │   lejeagenter og udlejer-opslag
   │  /konto  /opret         │   kontoside og opret-formular
   └─────────┬───────────────┘
             │
      Cloudflare (proxy)
             │
        boligher.dk
```

Tre Railway-ressourcer: **worker** (cron), **web** (HTTP + domæne), **Postgres**, plus en **bucket** til billeder. Mail (lejeagent-digests, mailbekræftelser, admin-varsler) går gennem **Resend** — ét HTTP-kald fra worker og web, ingen fjerde service.

Cloudflare ligger foran, fordi Railway ruter apex-domænet via `CNAME`, og et
apex ikke må have en `CNAME`. Cloudflares CNAME-flattening svarer med `A`-records
i stedet. Se `DEPLOY.md` §6 — den beskriver også hvorfor one.com blev ved med at
svare efter navneserverskiftet.

## Hvorfor det er delt sådan

**Worker adskilt fra web.** Ingestion er langvarig (en Chrome-læsning pr. gruppe gennem proxyen + LLM pr. opslag) og kører hver time. Web skal svare på millisekunder. Delte de en proces, ville et cron-run gøre siden langsom, og en web-genstart kunne afbryde en ingestion midt i.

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

Hver læsning går tilbage til vinduets start, `min(last_post_at + 1 s, last_run_at)`, som CLI'en får som `--since` (fra CLI 0.2.0 også forbi Facebooks login-væg, højst 100 opslag). Der er intet overlap (`FLOOR_MS` = 0, se `CADENCE.md`). Svarer CLI'en `reachedSince: false`, nåede læsningen ikke tilbage, og `inWindow` i `src/jobs/ingest.ts` logger `GAP`: opslagene imellem blev aldrig set, og dem kan ingen senere læsning hente. En stille gruppe svarer `reachedSince: true` med 0 opslag.

Ved allerførste run er `last_post_at` NULL, og vinduet går 14 dage tilbage (`COLD_START`); læsningen når dog højst 100 opslag tilbage.

## Dubletkontrol — fire lag

| Lag | Nøgle | Fanger |
|---|---|---|
| 1 | `legacy_id` (primærnøgle) | Samme opslag hentet igen i overlapsvinduet |
| 2 | `content_hash` (sha256 af normaliseret tekst) | Reshares — andet post-id, samme tekst |
| 3 | 5-ords shingles + Jaccard ≥ 0.6 | Let redigerede genopslag |
| 4 | Samme `author_id` + ord-Jaccard ≥ 0.75 + ens numerisk fingeraftryk | Korte krydsopslag i flere grupper, hvor én rettet dato vælter shingle-målet |
| 5 | Samme `author_id` + mindst 8 tal i fingeraftrykket + numerisk Jaccard ≥ 0.7 | Samme bolig skrevet om fra bunden — oftest oversat til engelsk |

`legacy_id` er det numeriske Facebook-id. Verificeret: det er identisk med tallet i permalink-URL'en på alle opslag i stikprøven, og i modsætning til `id` (base64, indeholder viewer-kontekst) er det stabilt på tværs af kald.

Lag 4 findes, fordi shingles er skrøbelige på korte tekster: ét rettet ord i et opslag på 14 ord fjerner halvdelen af dets 5-grammer. Ordoverlap alene kan til gengæld ikke skelne "samme fremleje, ny dato" fra et bureaus skabelon-opslag, hvor kun prisen er skiftet ud — begge lander på ~0,85. Skillelinjen er tallene: pris, værelser og kvm identificerer boligen, så det numeriske fingeraftryk skal være ens, mens tal, der står op ad et månedsnavn (datoer), er undtaget. Lag 5 er det samme fingeraftryk uden ordkravet, fordi en oversættelse hverken deler ord eller shingles med sig selv: den danske og den engelske kopi af Nordhavn-lejligheden lander på 0,07 på ord og præcis 0,00 på 5-grammer. Størrelseskravet er det, der holder lag 5 i skak — et bureaus værelsesopslag har seks-syv tal, og så matcher hvert opslag alle de andre — og der matches på overlap frem for lighed, fordi den, der taster en annonce om, laver en tastefejl. Klyngens *nyeste* kopi er den, der vises og ekstraheres fra — et redigeret genopslag overskriver de ældre kopier, mens klyngens id (ældste opslag) bliver stående, så URL og ekstraktionsnøgle er stabile.

## Billeder — vi er nødt til at gemme dem selv

Facebooks CDN-URL'er bærer en `oe=`-parameter, som er udløbstidspunktet i hex. Målt på de faktiske data:

```
oe=6A7E9EBE → 2026-08-14  (≈ 104 timer)
oe=6A7EB7E0 → 2026-08-14  (≈ 106 timer)
```

**Under fem døgn.** Hotlinking ville give 403 på alt ældre end en uge, så billederne hentes under ingestion, mens URL'en stadig virker, og lægges i bucket'en under `img/<sha256>.<ext>`.

Indholdsadresseringen gør to ting: identiske billeder på tværs af opslag lagres én gang, og `/img/:hash` kan sættes til `Cache-Control: public, max-age=31536000, immutable`, fordi indholdet aldrig kan ændre sig for en given hash.

Grænser: maks 6 billeder pr. opslag, maks 5 MB pr. billede, og videoer gemmes kun som thumbnail.

## Konti og login

Login sker udelukkende via Google og Facebook OAuth (authorization code-flow,
håndrullet i `src/auth.ts` — fire fetches og en cookie er ikke et bibliotek
værd). Ingen adgangskoder at lække, ingen magic links at vedligeholde.

`users` og `auth_identities` er adskilt, fordi én bruger kan have begge
udbydere. Reglen, der betyder mere end resten af flowet: **en
Facebook-identitet kobles aldrig på en eksisterende konto via mailadressen.**
Facebook påstår ikke, at adressen er verificeret, så en angriber med ofrets
adresse på sin egen Facebook-profil må ikke kunne gå lige ind i ofrets
boligher-konto. Google kobler kun verificeret claim til verificeret række.

Sessioner ligger i `sessions` som sha256 af cookie-tokenet — et databaselæk
udleverer ingen brugbare sessioner. 90 dage med glidende fornyelse.

`email_tokens` driver mailbekræftelsen: en Facebook-bruger (eller en
Google-bruger uden verificeret claim) aktiverer mailfunktioner ved at klikke
et link, og selve mailen beviser, at adressen er ægte. Tokenet slettes ikke
ved brug — mailscannere prefetcher links, og scannerens GET må ikke brænde
menneskets klik. Det udløber på tid i stedet.

`users.role` (`lejer`/`udlejer`) er en UI-præference for `/konto` — aldrig
autorisation. Al adgangskontrol er ejerskab: `WHERE id = $1 AND user_id = $2`,
og et fremmed id svarer 404, ikke 403 — en 403 ville afsløre, at det findes.

**Facebook-linket er det ene på sitet, der kræver login** (2026-09-02). Alt
andet kan læses uden konto, og kontoen koster ikke noget; det eneste betalte
er mailen om nye lejemål (se Abonnement i `design/`). Adressen forlader
aldrig serveren som data: `/api/listing/:id` og `/api/listings` svarer
`link: true` og ingen `url`, fordi de er offentlige, cachede kroppe, der ikke
må variere med sessionen. `GET /opslag/:id/facebook` slår sessionen op selv og
svarer 302 til Facebook med session og 302 til `/konto?login=1&next=` uden —
begge `no-store`. `listingLink()` i `src/web/query.ts` er adressens eneste
læser og vælger samme kopi som siden (nyeste levende).

## Lejeagenter

En lejeagent er en gemt søgning med klokken tændt, og klokken kræver et
abonnement: 50 kr. om måneden fra første dag, ingen prøveperiode (fjernet
2026-09-02). `MAIL_PAYWALL` i `src/config.ts` læses af begge services —
`mailAllowed()` i `server.ts` svarer 402 på at tænde en klokke uden
`mail_paid_until > now()`, og digesten springer kontoen over. Klokken kan
trykkes på af alle; uden abonnement svarer siden med prisen og vejen til
`/konto?opgrader=1`. Søgningen mailes som ét digest pr. cyklus. `agents`
gemmer selve wire-query-strengen fra `/api/listings`, kanoniseret ved
oprettelse (parse → serialize i `src/web/query.ts`), så digestjobbet,
kontosidens filter-chips og "se match"-linket alle læser præcis den samme
parser som sitet. Visningsvalg (sortering, "vis udløbne") serialiseres
aldrig — en agents kriterier handler om boliger, ikke om hvordan nogen
engang browsede.

`agent_notified` er diffen: hvad en agent allerede har fået mail om,
ekskluderet i SQL (`NOT EXISTS`) *før* LIMIT — en nat fuld af bumps må ikke
skubbe ægte nye opslag ud af vinduet. Ved oprettelse seedes tabellen med alt,
der matcher nu, så første digest kun indeholder det, der er kommet til, efter
agenten fandtes.

Digestet er notify-steppet i worker-cronen (`src/jobs/notify.ts`), lige efter
extraction — nattens nye opslag er timer gamle, når mailen lander. Brugere
uden bekræftet mail springes over; agenten venter, den slettes ikke.
`agent_notified` skrives først efter en vellykket afsendelse: en fejlet mail
i nat betyder et nyt forsøg i morgen, aldrig et opslag stiltiende markeret
som set.

Afmelding er token-autentificeret (RFC 8058 One-Click): GET viser en side
uden sideeffekt — scannere igen — og først POST deaktiverer agenten.

## Udlejer-opslag

Udlejere kan oprette opslag direkte på sitet. De genbruger `posts` og
`listings` med `source = 'manual'` (id `m` + 16 hex, der er sin egen
`listing_group`), så hele læsevejen — filtre, facetter, detaljeside — er den
samme som for skrabede opslag. Tre værn holder ingest-pipelinen fra dem:
extraction tager kun `source = 'facebook'` (et SCHEMA_VERSION-bump må aldrig
sende udlejerens tekst til modellen og overskrive det, der faktisk blev
indtastet), clustering shingler kun Facebook-posts (en manuel post må aldrig
re-keyes ind i et FB-cluster), og rederive skipper `model = 'manual'`
(udlejerens eksplicitte boligtype må ikke klobbes af tekst-regexes).

`user_listings` holder moderationstilstanden: nye opslag indsættes `flagged`
og spam-tjekkes af LLM'en efter commit — fail-closed, så et modeltimeout
aldrig publicerer noget; det parkerer opslaget til manuel kontrol under
`/admin/moderation` og mailer admin. Ejeren kan kun skifte live ↔
deactivated; ud af `flagged` og `rejected` kommer kun admin.
Synlighedsgaten `(source = 'facebook' OR status = 'live')` sidder i
listevisningen og i alle tre facet-statements, så sidebarens tal aldrig
tæller skjulte opslag.

Manuelle opslag udløber ikke, og siden 2026-08-26 lapser de heller ikke på
friskhed: både `notExpired()` og `isFresh()` undtager dem, så `ul.status` er
hele deres levetid. Kun udlejeren selv (skjul eller slet), en admin der
skjuler efter en anmeldelse, eller en håndskrevet DELETE afslutter et godkendt
udlejer-opslag. `pruneStaleImages()` bærer den matchende `source = 'facebook'`-
gate, ellers ville billederne blive slettet en uge senere under et kort der
stadig står på forsiden. Forny-knappen — "Ryk op" i konto — er nu udelukkende
et bump i `Nyeste`-sorteringen; stale-advarslen er fjernet med den udløb den
advarede om.

`user_listings.updated_at` er en del af ETag-grundlaget (`dataVersion()`), og
Postgres rører den ikke selv — hver eneste UPDATE på tabellen sætter den i
hånden. En godkendelse skal buste cachen samme minut, ikke ved næste ingest.

## Udlejer-feeds

Heimstaden, Kereby, Lets Stay, Balder, AKF og Newsec viser deres ledige
lejemål på deres egne sider. De læses hver time med hver sin CLI, lavet med
site-cli-creator ligesom facebook-groups, men samlet i [`skills/`](../skills), og `syncFeed()` i
`src/landlord-feeds.ts` gør de gemte rækker lig med listen: nye boliger
indsættes, ændrede skrives om, og en bolig der er væk fra listen får
`deleted_at` og forsvinder fra siden. Dataene er strukturerede, så de går
uden om modellen som udlejer-opslag: `data` bygges som en komplet
`ExtractedListing` med `model = 'feed'`, og postnummeret giver området —
boliger uden for metroområdet gemmes ikke. Id'et er `<kilde>-<landlordens id>`,
og "Se boligen hos …" går gennem samme redirect-route som Facebook-linket.
Kortet viser udlejerens eget mærke i samme cirkel som Facebooks f: et bogstav
(Heimstadens H, Kerebys k, Balders B) eller symbolet fra favicon'et (Lets Stays
hus, AKF's kasse, Newsecs hjørne). En studiebolig eller ungdomsbolig er et
kollegium; en seniorbolig gemmes ikke, for boligher kan ikke vise aldersgrænsen.

## Lejekortet

`/lejekort` viser median husleje pr. m² pr. kvartal i Københavns bydele og kvarterer og Frederiksbergs otte karrédistrikter. Tallene kommer fra `/api/lejekort`, regnet i `src/lejekort.ts` på samme rækker og porte som Prisudvikling og cachet pr. dataversion. Kortet er `public/lejekort-geo.json`, som siden tegner og serveren tæller i, så et opslag lander i det kvarter, man ser det i.

En bydel læses fra området i opslaget. Et kvarter kræver en adresse: worker'en slår gade og husnummer op i OpenStreetMaps Nominatim efter digest-mailene (`src/geocode.ts`), højst 100 nye adresser pr. kørsel og ét kald i sekundet, og gemmer svaret i `geocodes`, også når adressen ikke findes. Dataforsyningens adresse-API kræver nu en nøgle. Et kvartal er med fra 100 opslag i København og Frederiksberg, og et område får et tal fra 5.

Geometrien er hentet fra Københavns Kommunes kortserver (`k101:bydel`, `k101:kvarter`, `k101:frberg_karre` på wfs-kbhkort.kk.dk) og kommunegrænserne fra OpenStreetMap, projiceret til 880×640. Den laves ikke om af koden; skal den laves om, skal både flader og `proj` i filen laves om sammen.

## Caching

| Lag | Politik |
|---|---|
| `/img/:hash` | `max-age=31536000, immutable` — indholdsadresseret |
| `/api/listings` | `ETag` af nyeste tidsstempel + rækketal for `listings`, `images`, `posts` og `user_listings`, plus dagens dato og filtrene; `304` ved match |
| `/api/facets` | `max-age=300` — tællinger må gerne være 5 min gamle |
| `/` | `max-age=60`, CSS inlinet i shellen; kun `tokens.css` hentes separat (med `?v=`-cache-bust, se `AGENTS.md`) |

Skrabede data ændrer sig én gang i døgnet; udlejer-opslag og moderation kan
ændre sig når som helst, men de indgår i samme ETag-grundlag, så alt kan
stadig caches aggressivt. LLM-kald sker kun for opslag, hvis `text_hash` eller `schema_version` er ændret — et gen-run uden nye opslag koster nul i API-forbrug.

## Omkostninger

| Post | Estimat |
|---|---|
| Webshare residential proxy | ~0,7 MB pr. gruppelæsning, ~4,4 GB/md (5 GB-planen); se `CADENCE.md` |
| LLM (gemma-4-31B-it) | ~$0.005 / opslag — kun nye |
| Railway | Hobby-plan, ~$5/md + forbrug |
| Bucket | Ubetydeligt ved dette volumen |

Ved 20 nye opslag i døgnet fra én gruppe: under $1/md i API-forbrug.
