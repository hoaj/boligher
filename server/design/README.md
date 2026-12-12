# Design system

The visual vocabulary of boligher.dk, drawn as a Claude Design canvas. The
values are lifted verbatim from `public/tokens.css` and the component CSS in
`public/index.html` — this folder documents the design, it does not define it.
`tokens.css` stays the single source of truth; if the accent or the type scale
moves, update these boards to match, never the other way around.

Live canvas: https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071

## Boards

One canvas, split into PAGES the viewer flips between: Fundament, Opret
lejemål, Opret · indsæt, Gemte søgninger, Filtre, Beskeder, Forside, Agentmail,
Opslag, Mail med det samme, Abonnement, Mails, Prisudvikling, Filtre · én side,
Forretningsmodel, Søgefeltet over tastaturet, Søgefeltet bliver i baren, Baren, Tagline, Adfærd, Samtykke, Lukning.
One canvas because every page is
drawn out of the same tokens and the same components — Opret was a second canvas until
2026-08-26 and the split only meant two links to keep current, so a new design
is a new page here, never a new artifact. `canvas.json` owns the pages, the
layout and the notes; a board joins a page with its `page` key, and a board
with no `page` falls onto the first one.

Board STEMS are unique across the whole canvas, not per page, so every page
past the first carries its feature as a prefix (`Opret-`, `Gemte-`, `Filtre-`).
`Main.dc.html` is the entry file and belongs to Fundament.

| File | Shows |
|---|---|
| `Main.dc.html` | Fundament: light + dark palette, type scale, radii, shadow, focus ring, the sans/serif rule |
| `Komponenter.dc.html` | Buttons, fields, search pill and round toolbar controls, chips/pills, segmented pair, check rows with counts, dual slider, popovers |
| `Kort.dc.html` | The listing card: photo, text-letter and skeleton variants, plus the row rules that keep card heights uniform |
| `Sheets.dc.html` | Sheet anatomy, confirm dialog, the ochre editbar, the relax-rows empty state |
| `Opret-flow.dc.html` | The workflow: chat opens ("Hvad skal du have udlejet?") → the model reads every answer → non-blocking tjekliste → Udgiv always possible; the two-call mechanics and the fallback rule |
| `Opret-fallback.dc.html` | The degraded mode: model timeout/429/outage → ochre notice → the scripted question queue takes over, one message at a time |
| `Opret-start.dc.html` | Chat start state: opening question, quick replies, paste invitation, the "Udfyld felterne selv" button |
| `Opret-chat.dc.html` | The LLM conversation: compound answers, a mid-sentence correction applied, one follow-up with its filter reason, typing dots — plus the faithful listing preview (list card + opslag page tiles/chips) |
| `Opret-manuel.dc.html` | The form behind the button, prefilled from the chat, with the "Vigtigt at have med" rail and "Tilbage til chatten" |
| `Opret-tablet.dc.html` | 834px — narrow header, "Dit opslag" strip |
| `Opret-mobil.dc.html` | 390px — chat start, "Dit opslag" bottom sheet, chat underway |
| `Opret-tekstcut.dc.html` | 390px — the instruction text as shipped, the cut that was built, and the tighter alternative that was not |
| `Knap-idag.dc.html` | Gemte søgninger as it shipped, with the three things the row did not say pinned |
| `Knap-liste.dc.html` | The list redrawn: funnel, bell, and a pencil that looks like a button |
| `Knap-raekke.dc.html` | Specimen: the row in all seven states, and the six marks with nothing but their own names |
| `Knap-agent.dc.html` | One søgning with the lejeagent on — the medallion instead of the sentence |
| `Knap-laast.dc.html` | The same with it locked: the price pill where the tick cannot go |
| `Knap-plade.dc.html` | The lejeagent row, shipped beside proposed, all three states |
| `Knap-mobil.dc.html` | 390px — the list and the locked form as bottom sheets |
| `Gemte-idag.dc.html` | Gemte søgninger as shipped, for comparison: the form on top, the list below the fold |
| `Gemte-desktop.dc.html` | The proposal, 560x640: list first, gem in the sheet foot, one-storey rows |
| `Gemte-moerk.dc.html` | The same in the dark palette |
| `Gemte-mobil.dc.html` | 390px — the same as a bottom sheet, 44px row controls |
| `Gemte-menu.dc.html` | The row menu open on the currently applied søgning, and the already-saved foot |
| `Gemte-filtre.dc.html` | Where "Ret filtrene" lands: the Filtre modal with the søgning applied |
| `Gemte-tom.dc.html` | No saved søgninger yet |
| `Gemte-ingenfiltre.dc.html` | Nothing filtered yet: the foot's button opens Filtre instead of standing dead |
| `Gemte-omdoeb.dc.html` | Omdøb in the row itself, with the row's three states and what replaces the two `alert`s |
| `Gemte-omdoebmobil.dc.html` | 390px — the same field with the keyboard up, and why the sheet does not ride off the screen |
| `Gemte-loggetud.dc.html` | Logged out |
| `Gemte-klokke.dc.html` | The bell in the toolbar: the row before and after, its five states, and where the receipt is printed |
| `Gemte-klokkemobil.dc.html` | 390px — four controls in the fixed bottom bar, and the width arithmetic that keeps them on one row |
| `Klokke-idag.dc.html` | The count: one idea living in six places, and why subtraction is the way out |
| `Klokke-bar.dc.html` | The bar in three steps: bookmark alone, the bell arriving with the filters, the bell gone once mail is on |
| `Klokke-liste.dc.html` | Gemte søgninger under the bookmark: one radio per søgning, chevron into its own view |
| `Klokke-gem.dc.html` | The bell's form: what you are saving, the drafted name, the mail tick, Gem søgningen |
| `Klokke-gemt.dc.html` | The same form on a søgning that exists, ending in Opdater søgningen |
| `Klokke-mobil.dc.html` | 390px — the bar with the strip, the picker, and the save form |
| `Klokke-flow.dc.html` | Both routes: bookmark → list → one søgning, and klokken → save, with the trip out to Filtre |
| `Filtre-idag.dc.html` | The Filtre menu as it ships, scrolled to the bottom so the Visning row's 56-character value is readable |
| `Filtre-menu.dc.html` | The proposal: Søg on top, eleven groups under three captions, chips instead of a truncated sentence |
| `Filtre-mobil.dc.html` | 390px — the same menu as a bottom sheet |
| `Filtre-raekke.dc.html` | Specimen: the tick row's four states, the count's reserved width, the axis rule against the old hairline |
| `Filtre-fritekst.dc.html` | Søg — the free-text sheet with its suggestions and recent searches |
| `Filtre-boligform.dc.html` | Boligform — one control language instead of tiles plus checkboxes |
| `Filtre-omraade.dc.html` | Område — pinned search, kommuner collapsed to one row each, an "Område ukendt" tick |
| `Filtre-pris.dc.html` | Pris — the dual slider alone: its name, what it is set to, the rail, its scale and the step legend |
| `Filtre-stoerrelse.dc.html` | Størrelse — the same control, told apart by axis and unit |
| `Filtre-vaerelser.dc.html` | Antal værelser |
| `Filtre-indflytning.dc.html` | Indflytning |
| `Filtre-lejeperiode.dc.html` | Lejeperiode |
| `Filtre-moeblering.dc.html` | Møblering |
| `Filtre-cpr.dc.html` | CPR-registrering |
| `Filtre-koen.dc.html` | Køn |
| `Filtre-visning.dc.html` | Visning |
| `Filterside-hele.dc.html` | Filtre as ONE page, unrolled to its full height: Boligform first, fritekst last |
| `Filterside-top.dc.html` | The same 560x640 box as it opens: head without a back button, Boligform in two columns, and Område's field with its forslag open on "nord" |
| `Filterside-pris.dc.html` | Scrolled so Pris' head sits at the top of the body, focus on its first control |
| `Filterside-afsnit.dc.html` | Specimen: the section head with and without a value, and the height ledger per group |
| `Filterside-mobil.dc.html` | 390px — the bottom sheet as it opens, and scrolled to Lejeperiode with the ticks in one column |
| `Beskeder-indbakke.dc.html` | The inbox, desktop: thread list beside the open thread |
| `Beskeder-indgang.dc.html` | Where the thread starts — the button on a manual listing |
| `Beskeder-mobil.dc.html` | 390px — list and thread as two screens |
| `Beskeder-moerk.dc.html` | The same in the dark palette |
| `Beskeder-tilstande.dc.html` | States, the row menu and the notification mail |
| `Forside-idag.dc.html` | The front page as it ships, desktop: the segmented pair beside the account cluster |
| `Forside-desktop.dc.html` | The proposal: the two views are menu items, marked with the site's own `aria-current` underline |
| `Forside-tablet.dc.html` | 834px — the burger tier, wordmark restored, three columns, bar on the bottom edge |
| `Forside-mobil.dc.html` | 390px — today, the proposal, and the burger menu open |
| `Forside-taelling.dc.html` | The count moves up into the toolbar on desktop and turns sticky on the phone: today, the proposal, the row as the page's receipt line, the 861px squeeze, and why Prisudvikling keeps its own row |
| `Indsaet-flow.dc.html` | The proposal's workflow: one paste field over the form that already exists, plus what it deletes, what it costs and the two open decisions |
| `Indsaet-start.dc.html` | The page as it opens: the paste field, the "eller"-rule, the form beginning under it |
| `Indsaet-udfyldt.dc.html` | After the read — every fieldset prefilled, one "Læst af AI" strip instead of a chip per fieldset, photos the only ochre field, the preview populated |
| `Indsaet-tilstande.dc.html` | Four states: reading (10-20 s), could not read, too short/too long, too many attempts |
| `Indsaet-mobil.dc.html` | 390px — the page opening, reading, and read |
| `Mail-idag.dc.html` | The agent digest as it is sent: the inbox row, the 600px column, the palette as literal hex, the measurements |
| `Mail-raekke.dc.html` | The listing row's five cases — full, no photo, no price, asap, a title that wraps — and where its three lines come from |
| `Mail-tilstande.dc.html` | One listing, more than twenty, a search with no criteria, English |
| `Mail-mobil.dc.html` | 390px — what a 188px text column does to the row |
| `Mail-forslag.dc.html` | The proposal: a hidden preheader, so the inbox snippet carries the top listing instead of repeating the subject |
| `Mail-knap.dc.html` | Where the mail sends people: the button on the front page before, the opslag after — one listing keeps the button, several give every row its own link |
| `Mail-vej.dc.html` | The path from inbox to Facebook, two steps shorter, plus the row's new action line and the text part's half of it |
| `Straks-idag.dc.html` | The panel as it stood the day the mail became immediate, with the two things that stopped being true marked |
| `Straks-panel.dc.html` | The same panel corrected: the bell's state, and a badge that counts the last day |
| `Straks-konto.dc.html` | The other surface — the foot line on each gemt kort under `/konto`, in all three states it actually has |
| `Straks-ord.dc.html` | Three wordings for the on-state, each in situ with its case and its cost |
| `Mail-forslag.dc.html` | The preheader, before and after: the inbox snippet carries the top listing instead of repeating the subject |
| `Opslag-idag.dc.html` | The detail page as it ships, from the title down: the report line between the button and the post, the "Læst af AI · tjek altid mod opslaget" heading over the facts |
| `Opslag-forslag.dc.html` | The proposal: the report line under the post text, the facts headed "Detaljer" |
| `Abo-flow.dc.html` | The model: four states in one column, where the price may appear and where it may not, the two payment rails, what it costs us |
| `Abo-konto.dc.html` | The account page with the upgrade row in place, and the row's three states |
| `Abo-opgrader.dc.html` | `/konto?opgrader=1` — the offer, the price, card/Apple Pay against MobilePay, and where our page stops and Stripe's begins |
| `Abo-status.dc.html` | `/konto?abonnement=1` — active, cancelled, past due, a MobilePay period, and the cancel dialog |
| `Abo-gemte.dc.html` | Where the pause becomes visible: the saved-search foot on the account, the strip in the front page's modal |
| `Abo-tablet.dc.html` | 834px — the account, the upgrade page, and the one thing that changes shape: the saved searches as a full-width bottom sheet |
| `Abo-mobil.dc.html` | 390px — the row, the upgrade page, the paused sheet, and the upgrade page in the dark palette |
| `Abo-tilbage.dc.html` | The purchase carries the search through Stripe and saves it with mail on afterwards; an ended subscription reads Udløbet with Tegn abonnement igen |
| `Brugere-idag.dc.html` | The admin shell as it ships: four tabs, none of which counts accounts, and the classes the new page reuses unchanged |
| `Brugere-oversigt.dc.html` | The proposal at the real scale — six accounts — where the table IS the overview and the chart is nearly empty on purpose |
| `Brugere-vokset.dc.html` | The same page at 340 accounts: what growth adds (search, paging, the login breakdown) and what deliberately stays put |
| `Mails-oversigt.dc.html` | Every mail boligher sends — six of them, all through `mailPage()`: trigger, recipient, subject, and which of them had a design |
| `Mails-idag.dc.html` | The five plain ones as they go out today — one bare `<div>`, a client-blue link, no mark, no width |
| `Mails-skal.dc.html` | The shell all six share, with its measures and the rules that keep it renderable |
| `Mails-konto.dc.html` | Bekræft konto, nulstil adgangskode, bekræft mailadresse — one shape, three ledes |
| `Mails-besked.dc.html` | The new-message mail with its serif quote, and the internal moderation alert |
| `Priser-udvikling.dc.html` | Prisudvikling as it ships, desktop: the count line with its ink qualifier, the curve, the period bar in the card's foot — with the copy before and after in the rail |
| `Priser-fordeling.dc.html` | The other fane over the same rows: the histogram, the four percentile rules, and the one sentence left under it |
| `Priser-mobil.dc.html` | 390px — both faner, and the three things the phone exposed: the dead sort, the daily series merged onto weeks, the axis carrying the number alone |
| `Priser-tilstande.dc.html` | The four cases with no curve to draw, and the fifth that belongs on `Sheets` |
| `Brugere-abonnement.dc.html` | The proposal: who pays, who lapsed, and the MRR that follows |
| `Model-trin.dc.html` | The three tiers — gæst, konto, mail — what each unlocks, where "koster ikke noget" may be said about the account, and what stays as Abonnement drew it |
| `Model-link.dc.html` | The mechanics: four requests, the address only in the last one, the redirect's two answers, and the four decisions behind it |
| `Model-opslag.dc.html` | The detail page's one button in its two states — logged out asks, logged in opens — side by side |
| `Model-login.dc.html` | `/konto?login=1&next=/opslag/:id`: the lede chosen by `next`, and the way there and back in four steps |
| `Model-mobil.dc.html` | 390px — the button logged out, the login page, the button logged in |
| `Model-klokke.dc.html` | The bell as the teaser: the save form with the tick that stays off and the price under it, the same line on `/konto`, and the three account states |
| `Bar-idag.dc.html` | The filter bar as it ships, both widths, drawn from screenshots: the green that means state, and the field that says nothing while three filters are on |
| `Bar-forslag.dc.html` | The proposal: neutral controls, ink counters, one chip per filter in the field, and the two lists of where green may and may not stand |
| `Bar-felt.dc.html` | The field as a chip field: five states, the chip's anatomy and measures, what happens past the field's width, and a table of every chip's label and undo |
| `Bar-mobil.dc.html` | 390px before and after, with the arithmetic the icon-only bell buys: 120px of field becomes 208 |
| `Bar-fast.dc.html` | The bar keeps its width in every state (and the desktop søgefelt keeps ONE 440px cap with or without chips — it was 320/560, so Enter on a typed word made it jump) (the bell stays, as "gemt", after a save; the bookmark is always there), "Ret filtre" gets its way back, and Pris stands before Størrelse |
| `Tastatur-idag.dc.html` | 390px — the front page with the søgefelt focused and its foot under the keyboard, and where the `--kb` arithmetic went stale |
| `Tastatur-forslag.dc.html` | The same phone with the bar seated on the keyboard's edge: the two listeners that fix it, and what deliberately stays |
| `Soeg-idag.dc.html` | Desktop with the Filtre modal open as it ships: the søgefelt gone from the bar, standing as the modal's last section |
| `Soeg-forslag.dc.html` | The same with the field kept in the bar and the modal ending at Visning — desktop only; the phone's sheet keeps the field inside |
| `Tagline-placering.dc.html` | The header today beside three places for the site's one sentence: A beside the name behind a hairline (built), B under it, C above the list |
| `Tagline-bredder.dc.html` | Where the line stands and where it goes: shown from 960px, the measured one-row floor, and the phone where the name is already `.sr-only` |
| `Tagline-ord.dc.html` | The wording in place, two alternatives and why they lost, and the English half |
| `Adfaerd-rejse.dc.html` | The three funnels — lejer, gem søgning og mail, udlejer — one event per step, linked where the steps share a page load and counted apart where they do not; the open choice A/B |
| `Adfaerd-haendelser.dc.html` | The twelve events, where and when each fires, what it may carry, and what is never logged |
| `Adfaerd-admin.dc.html` | The proposed admin tab Adfærd at 30 days: the funnel, per day, filters in use, empty lists, sources, card position |
| `Adfaerd-lande.dc.html` | Two panels added 2026-10-19: the consent bar (shown, ja, nej, unanswered — in page views, not people) and countries (Cloudflare's country code only, never the IP) |
| `Samtykke-spoergsmaal.dc.html` | The cookie notice becomes a consent question: today beside the proposal, desktop and 390px, and what the question must do |
| `Samtykke-model.dc.html` | What is stored on the device, only after a yes: the choice, a 12-month visitor number, a 30-minute visit number |
| `Samtykke-admin.dc.html` | The admin tab with a true per-visit funnel, unique visitors and the share that said yes |
| `Samtykke-diskret.dc.html` | The question as a small bar at the bottom instead of a dialog, desktop and 390px above the filter bar |
| `Lukning-dialog.dc.html` | The notice that the site may close, with the message box: Danish desktop, English 390px dark |
| `canvas.json` | Pages, board layout and the canvas notes |

**Admin · brugere** (drawn and BUILT 2026-08-29). The page was designed
against the real number, which was SIX accounts. That is the whole design
decision and the reason to read the boards before changing it: at six, the
table is the overview — you take it in at a glance — and a chart over six dots
claims a trend that does not exist. The chart is drawn nearly empty on purpose,
as a promise that the page holds when there are more, and `Brugere-vokset` is
that promise drawn out at 340.

Four figures, and only the fourth is interesting: accounts, verified mail,
active in 7 days, and HAS DONE SOMETHING — saved a search, posted a listing or
sent a message. An account that only signed up has not used the site yet; it
was 1 of 6. The four are all-time while the period bar bounds the daily series
alone, because "how many users are there" is not a period question.

Three things wait for growth and are named on the boards so they are not built
early: a search field, paging on the table, and a login-method panel (at six
accounts you read that off the Login column). The page counts and shows; it
never changes an account. Deletion stays a manual act on the user's own
request, which is what the privacy policy promises.

What the Opret · indsæt design fixed (drawn and BUILT 2026-08-29): the chat
came out and the landlord's own ad text goes in. One field above the form that
already exists — paste, and the fields below fill in; do not paste, and you fill
them in yourself. There is no mode, no toggle, and no scripted question queue,
because the form IS the fallback and it has never needed a model.

The observation it rests on: the landlord has usually written the ad already —
it was going into a Facebook group. The chat asked them to say all of it a
second time, one sentence per turn. It is also the cheaper shape: ONE model call
per listing against two per turn, and `draftFromText` is called VERBATIM, the
proven prompt+schema pair the scraper uses — the same reason `samtale.ts` rides
it rather than a bespoke schema.

Five things the boards fix, each of them a rule this repo already holds:

- **One promise, one place** (the `Opret-tekstcut` rule). After a paste every
  field is model-filled, so a per-fieldset "udfyldt af AI" chip on fourteen
  fieldsets is noise. It is said ONCE, in a strip above the form, with the list
  of what was read.
- **The pasted text becomes the beskrivelse whether or not the read succeeds**,
  so a failed read costs the landlord nothing and a provider outage is never
  lost work.
- **Photos are the one thing a text can never give.** That fieldset is the only
  ochre one on the page — a state, not an error, which is how ochre is used
  everywhere else here.
- **A hand-edited field outranks a landing extraction.** Already the rule in
  `opret.html` ("any field write that does not come from the pending extraction
  must invalidate it"); the design just makes it visible by leaving the form
  live during the 10-20 s read.
- **Under 80 characters there is no call at all**, and the 10/hour and 200/hour
  brakes on `/api/mine/udkast` get their own state instead of a silent failure.

**Mindre tekst på hele siden** (BUILT 2026-08-29, same rule as
`Opret-tekstcut`). The form carried 477 words of label and help text; it now
carries 282, and the page is 381 px shorter. Seven help paragraphs went
entirely, and each one for the same reason: the label, the control or the
neighbouring field already said it.

- "(valgfrit)" appeared **thirteen times**. The lede says "Intet er et krav"
  once and the tjekliste counts it again, so the marker distinguished nothing.
  All thirteen are gone, and so is the conditional one beside Boligens
  størrelse.
- A three-sentence note under Størrelse explained that the fields are the
  filters. That is the tjekliste's whole job, per field, with a count.
- A paragraph under CPR explained that "Vil du ikke oplyse" is a real answer,
  next to a radio labelled "Vil du ikke oplyse". No other group has one.
- The contact story was told three times: in the rail, above the checkbox and
  below it. The fieldset keeps one line, and it carries the only fact the
  reader cannot see: mail and telefon are public, beskeder is not.
- "Beskriv boligen" under a field called Beskrivelse; "Det beløb, lejeren
  betaler hver måned" under "Månedlig husleje (kr.)".

Two layout changes came with it, both from the same audit. Depositum's four
stacked rows are two pairs (`.row2`), halving that fieldset's height — måneder
and kroner are one question asked two ways. And `.count` gained
`margin-left: auto`, because beskrivelsens hint was its only flex partner and
the counter fell to the left edge without it.

What was NOT cut, and why: `areaHint` ("boligher dækker Storkøbenhavn"),
`streetHint` ("viser kvarteret, ikke din adresse"), `coverHint` ("det første
billede er det, folk ser"), the photo limits, and the checklist's why-lines.
Each states something the reader cannot work out from the control, and each is
one sentence.

Both open decisions were settled by building it. The chat is gone entirely:
`src/samtale.ts`, `/api/mine/samtale`, the 50-turn daily lid and the scripted
question queue are deleted, and so are the two mode-switch buttons. **Only the
button reads.** Pasting, typing and editing the field cost nothing but a
character count; a landlord who pastes to look at their own text, or pastes the
wrong thing first, has not asked for a reading yet. An auto-start on paste was
built and then removed on request — the model call is the landlord's to
spend.

Two things the build changed in the drawing, both worth keeping straight.
Kontakt is no longer "the one thing the listing cannot do without": beskeder
ships ticked, so there is always a way to reach the landlord, and mail and
telephone are the additions that also appear on the listing. And the "Ret
teksten" button on `Indsaet-udfyldt` was never built — the paste field stays
open with the text still in it, so there is nothing to go back to.

`Opret-*` stays on its own page as the screen this replaced.

Decisions the Opret design fixed (do not re-litigate in code): no field blocks
publishing except contact (mail or phone — the server's existing rule); missing
important values are an ochre STATE, never a red error; the chat never invents
a value — "det ved jeg ikke" is a valid answer and reads "Ikke oplyst";
switching chat ↔ form loses no state, and hand-edited form fields outrank any
later model reading; the preview renders exactly what `index.html`'s card and
`opslag.html`'s tiles/chips would show; the conversation may only be about
creating the listing (scope-locked in the reply system prompt), and a user has
at most 50 chat turns per day. `Opret-*` is the implementation reference for
`public/opret.html` and `src/samtale.ts`.

**Mindre tekst på telefonen** (drawn and BUILT 2026-08-26, `Opret-tekstcut`).
The chat mode opened with 119 words of instruction above and below the panel,
and every promise in them was made two or three times — "intet gemmes før
Udgiv" in the lede and again in the note, the paste offer in a dashed bubble
and again in the field's placeholder, the way to the form on the button and
again in the note. One rule fixed it: **each promise is made once, in the one
place it belongs**. `createLede` keeps the Udgiv promise alone, the paste
bubble keeps the offer alone, and `chatNote` is deleted with its `<p>` and its
CSS rule — its four claims were either already on screen (the button, the
"Spring over" chip) or something the chat demonstrates in its first reply. The
alternative that also drops the paste bubble was rejected on a measurement, not
a taste: the placeholder truncates at 261px inside the pill, right where the
offer is ("… eller sæt din ann…"), so the fastest route for a landlord holding
a finished ad would disappear. The bubble costs 74px and stays.

Opret mechanics fixed by measurement (see `src/samtale.ts`): each turn is TWO
model calls — extraction rides `draftFromText`'s proven prompt+schema path
verbatim (every bespoke prompt or schema variation stalled the provider's
json_schema decoding past 90 s), and the reply is a fast plain-text call. The
scripted question queue in `opret.html` is the fallback and must keep working
with no model at all.

What the Gemte søgninger design fixed (drawn 2026-08-26, BUILT the same day):
the list is the body and gem moved to `.sheet-foot`, where every other sheet
keeps its primary button; the foot draws the current søgning as its own
labelled block — its criteria and its match count — so what the button saves is
on screen rather than implied; the row is one storey with the mail bell as the
control itself instead of a line of text plus a menu item, and "Ret filtrene"
opens the Filtre modal with the søgning applied rather than only closing the
sheet. `Gemte-idag` is the modal as it was before, kept beside it so the two can
be read against each other.

Five things moved after it shipped, 2026-08-29, and the first is the one worth
not re-deriving:

- **The row is a NAME and the chips it does not already say.** The old
  generator joined all eleven filter groups with ", ", so the name was a line
  no row could print unellipsised and the chips beneath repeated it word for
  word. `src/agent-name.ts` now writes "Værelse i Nørrebro" — what, and where.
  Uniqueness is what let it shrink: `AGENT_CAP` is 5, so a name never has to be
  unique in the world, only among one person's five, and the collision rule
  adds the first criterion the twin does not have ("…, maks. 8.000 kr.") before
  falling back to a number. The extras are spelled as their chips on purpose —
  the row drops any chip its name already contains, one substring test, so a
  name somebody typed matches nothing and that row keeps its criteria in full.
  "i {sted}" and never "på": `titleInHood` already spells it that way, and the
  alternative is a table of every område's idiom that goes wrong silently.
  Nothing is backfilled — a row still carrying the long name is re-derived at
  read time, not rewritten.
- **"N nye" is gone**, from the row, from /konto's pill and total, and from the
  server: it was `?counts=1`, one extra listings scan per saved søgning every
  time either surface opened.
- One rider on the name: the applied row is tinted `--accent-soft`, which is
  the chips' own fill, so on that row alone they take the panel's ground or the
  pills dissolve into the tint.
- **Omdøb happens in the row, and no native dialog is left on the site**
  (`Gemte-omdoeb`, drawn and built 2026-08-29). `window.prompt` put the field at
  the top of the screen under "boligher.dk says", in the browser's own font,
  with nothing on it to say which søgning was being renamed — and Safari offers
  to silence it for the rest of the tab. The name is edited where it stands: the
  field is the name's own box, same 15px/600 so nothing jumps, with the criteria
  still under it. Enter saves, Escape reverts, a click outside saves. On the
  phone it is the same field and the keyboard raises itself; the sheet already
  handles that with `inset: auto 0 var(--kb)` and a height that subtracts the
  same value, written for Område's søgefelt. The keyboard-hint line is desktop
  only — Enter and Esc are not keys on a touch keyboard, and the line would cost
  the row that has to stay visible above it. The two remaining `window.alert`
  calls went with it: a refused rename shows at the field, a failed *Dupliker*
  under the list.
- **Nothing filtered is not a refusal.** The Gem button used to disable itself
  and say why — a dead end whose one remedy was a press away. It is that press
  now: "Vælg filtre", the same `openSheet(ALL)` the row menu's "Ret filtrene"
  makes. The line under it stayed, reworded from a refusal to a reason.
- **The empty state lost its lede.** "Blokken nedenfor er den søgning du står
  med lige nu" explained a block that carries its own caption two inches below
  it. The caption itself is "Din nuværende søgning" — "Din søgning nu" read as
  a time, not as a which.
- **The bell is a fourth control in the toolbar** (`Gemte-klokke`, drawn and
  built 2026-08-29). The bookmark opens the list; the bell answers one question
  — do I get mail about what is on screen — and saves the søgning first when it
  is not saved yet. Four things it decides. It is a *switch*, so "saved with
  mail off" and "not saved yet" draw the same unlit bell on purpose: both mean
  no mail about this, and one press fixes both. Its refusals are not new ones —
  nothing filtered opens the Filtre menu and logged out is the login detour with
  `opretagent=1`, exactly what the modal's own Gem button already does. The
  receipt is `#summary`, the aria-live line a failed delete already writes into,
  with the bookmark's counter stepping up beside it. And it draws
  `#iconMailOn`/`#iconMailOff`, the same two shapes as the bell in the row, so
  the control is learned once.

What the Filtre design proposes (drawn 2026-08-26, NOT built). Seven decisions, and they
hold on every one of the sixteen boards:

1. **The tick row is a real control** — 44px, the whole row hovers and the whole row carries
   its checked state. Today `.check` declares nothing but `cursor: pointer`, measures 39.7px
   against the file's own 44px floor, and puts the focus ring on a 16px box at the far left
   of a 245px row.
2. **The count belongs to its label**, not pinned to the far right with a hand's width of
   nothing between them, and it reserves its width with an en dash so nothing reflows when
   `/api/facets` lands.
3. **An axis break is a 1px `--line-strong` rule**, spelled identically in all six groups
   that have one. The shipped `--line` hairline sits at roughly 1.1:1 against the panel and
   says nothing; in Boligform the group's own CSS deletes it outright.
4. **Two columns declare their row rhythm.** `row-gap` is never declared today, so ticks
   pack at 0 under a break carrying 18px of air.
5. **Back names where it goes.** Today it is a circle identical to the ✕ at the other end,
   both `--bg` on `--panel` — the two most important controls in the modal drawn as the
   faintest things in it.
6. **The foot only shows what does something.** A virgin sheet today offers an underlined
   "Nulstil" that clears nothing beside a filled button that only closes.
7. **A group must be recognisable with its title covered.** Pris and Størrelse are pixel
   twins today.

**Filtre · én side** (drawn and BUILT 2026-09-01) is the same modal with the
trips taken out: every group on one scrolling page, Boligform first and
fritekst last, instead of a menu whose eleven rows each open a page of their
own. The five `Filterside-*` boards are generated from one section source, so
the unrolled page, the two modal views and the phone cannot drift apart. Seven
decisions, each with the alternative it beat:

1. **The rail is GONE, and with it the last of the captions.** It had three
   stops — Boligen · Lejeaftalen · Listen, the menu's own captions, marked the
   way the site header marks `aria-current` — and it was removed on request
   (2026-09-06) along with `syncRail()` and the three strings. The argument
   that put it there was that twelve group names do not fit one row at 390px,
   so three would stand for them; the argument that took it away is that a page
   you can already scroll does not also need to be navigated, and a row of
   chrome under the head is what the reader meets before a single filter. The
   in-page captions had already gone when the rail arrived, so nothing came
   back in their place: the modal is head, then groups.
2. **Søg is last.** Søg opened the page in the first draft; moved to the bottom
   on request (2026-09-01), with Boligform at the top — a word the list is
   filtered on belongs after the filters. In `ALL_SECTIONS` that is `q` moving
   from first to last.
3. **There is no per-group entry any more, and none was needed.** The pill
   rail was already gone when this was drawn — the toolbar's button, the bell
   on an empty search and "Ret filtrene" were the only ways in, and all three
   opened the menu. They open the top of the page now (`openSheet()` takes no
   key), and the rail is the index. The first draft of these notes assumed a
   pill per group; it was wrong about the code, not about the design.
4. **Ryd sits in the group's head, and only when the group holds a value** —
   the foot's rule (decision 6 above) applied per group, so Område can be
   cleared without a trip to the foot that would take the rest with it. The
   head's icon turns accent at the same time. Søg gets no extra ×: Ryd is the
   one word that clears, everywhere.
5. **Nothing scrolls inside the page.** Område's search and "Område ukendt" were
   pinned inside their own sheet; a scroll inside a scroll is the one thing
   worse than a long page. The field heads the section, kommuner fold to one
   row each, and København stands open because it holds ticks.
6. **The chips per row go.** They summarised a closed group; the group is open
   now and its ticks are the value. The foot keeps `Ryd 8` and `Vis 84
   lejemål`, live.
7. **The price is the length, and it is named**: 2.581px, just under six
   screens in the 560x640 box, ledgered per group on `Filterside-afsnit`. An
   accordion that folds groups without a value was considered and rejected —
   it is the menu again, vertical. The box keeps its size (560x640, 780px on
   the phone); only the body scrolls.

Three corrections on request, drawn and BUILT 2026-09-02, each of them a
thing the first build got wrong:

- **One line, and only between groups.** The first build drew the axis break
  inside a group heavier than the boundary between groups (the Filtre
  design's decision 3, written for a group standing alone in its sheet); the
  second inverted it to a hairline; the third, on request, removed it: "Ikke
  oplyst i opslaget" is an option like the others and stands in the grid with
  them, as do "Kun kollektiv/kollegie" and "Alle / ikke oplyst". `.check.split`
  and `.check.full` are gone from the markup and the CSS — every tick is one
  cell, an odd count leaves the last cell empty. `.sheet-sec`'s
  `--line-strong` is the only line on the page.
- **Område is a field, not a list.** Twenty kommuner and their folds were a
  sixth of the page by themselves. The page shows the søgefelt, the forslag
  it opens while a word is typed (the bar's own `.suggest-row`, matched the
  same way — name, postnummer, kommune — so the two lists cannot disagree),
  and the chosen områder as chips with a ×. `#hoods` stays in the DOM,
  `display: none` inside the sheet, because its checkboxes ARE the state every
  reader queries: a forslag row ticks one, a chip's × unticks one. The
  "Område ukendt" tick is off the page on request — `display: none` unless it
  is checked, so a stored søgning or an old link carrying
  `neighborhood=unknown` still shows the tick to drop. `filterHoods()` went with the
  list; `renderHoodList()` and `renderHoodChips()` replaced it, and the chips
  re-settle on the renderChips() beat like the heads do.
- **The width is used, and nothing travels sideways.** Antal værelser, CPR and
  Køn are two columns at every width — every label is short — and Boligform,
  Lejeperiode and Møblering join them above 861px, where "Delvist møbleret"
  and "Mere end 1 år" have the room. The sideways travel the user saw could not be reproduced in
  Chromium at 1280, 390, 375 or 360 — no element measured wider than the body
  in any state — so it is guarded rather than fixed: `.sheet-body` is
  `overflow-x: hidden` with `touch-action: pan-y`, which is what the design
  asks for regardless of what caused it.

- **Boligform's rows carry no glyph** (2026-09-02, on request). The group's
  icon stands in its head, and a row is a tick like every other group's: 44px
  and 14px, not the 52px/15px the pictures needed. The `.form-icon` svgs stay
  in the markup, `display: none` inside the sheet, because the bar's forslag
  clone them for their boligform rows.
- **The Område field is the bar's combobox** (2026-09-02, on request): the
  list opens with its first row highlighted, the arrows walk the rows and pass
  back through the field, Enter takes the highlighted row, and a run of
  digits suggests by postnummer from the first digit — "22" is Nørrebro, "14"
  Christianshavn 1400–1473, four digits resolve exactly through
  `hoodForPostnr()`. `hoodsForDigits()` reads `POSTNR` and `POSTNR_BANDS`, one
  row per område.

Still drawn only: Indflytning's three date shortcuts (1. sep. / 1. okt. /
1. nov.) on `Filterside-hele` — the shipped fieldset is one date field.

What it deleted in `index.html`: `openAll()`, `menuRow()` and its chips,
`ALL_SECTIONS` and `.sheet-cap` (the three words became the rail, and the rail
went too — see decision 1), and the
group-level back arrow — `#sheetBack` and `sheetBackTo` survive for one gemt
søgning's way back to the picker, which is a real level. The per-group move
became the whole move: `openSheet()` moves all twelve `[data-group]` nodes into
`#sheetBody` as `.sheet-sec` wrappers, one comment marker each, and
`stashSheet()` sends them home. What it added: `pageSection()` with its head
and Ryd, `syncPage()` on the renderChips() beat, and `firstControl()` — the one
bug the build found was focus: the first control on the page is a head's hidden
Ryd, and focus() on a display:none node is a no-op, so focus fell to `<body>`
and Escape reached nothing. Strings: `sectionClear` and `sectionClearAria`
were added; `capHome`, `capLease` and `capList` were the rail's and went with
it; Område's own
redesign (the "Vis 6 områder mere" fold) was not part of this and is still
drawn only. Gemte søgninger and the bell's form share `#sheetBody` and still
do: they are whole pages, not sections.

**Søg is new in the modal.** Fritekst is deliberately absent from `ALL_ORDER` because `#q`
is a field in the filter bar — but on a phone the modal is the only way into the groups, so
a searched term can neither be seen nor cleared from it, and a gemt søgning carrying `q=`
shows the reader nothing. It is now the first row.

**Strings the design invents, which need a dictionary key before any of it is built**: the
menu's three captions (Boligen, Lejeaftalen, Listen); the step legend under the two sliders
(250 kr. / 500 kr. / 1.000 kr., 1 kvm / 5 kvm / 10 kvm); and `Område ukendt` as a FILTER
label — the string exists as `areaUnknown` but only as a card string with one caller, and as
a tick it also needs a wire value that `parseFilters`, `serializeFilters` and
`AGENT_QUERY_KEYS` do not carry. Visning's `Ryd 1` likewise assumes its two inputs gain a
`name`, or `sheetClearCount()` will not see them.

**Three boards scroll on purpose.** The menu has always overrun its own body — eleven rows
never fit 502px — and with Søg and the captions it is 661px, about one row worse than today.
That is the price of a list that can be skimmed instead of read, and the fold is placed to
bisect a row so "more below" is visible. Område could never fit at any size: 908px at twenty
kommuner, 1591px at thirty-six, which is why the kommuner collapse to one row each.


What the Forside design fixed (drawn and BUILT 2026-08-29). The segmented
pair goes, and Lejemål and Prisudvikling become two ordinary items in the menu
the rest of the navigation already lives in — the views first, then the
hairline, then Opret lejemål, Beskeder and Konto. Same order at every width;
below 861px the cluster is the burger's popover, so the two become menu rows.

Four things hold it up, and none of them is new vocabulary:

- **The marking already exists.** `.site-header [aria-current="page"]` — ink
  plus a 2px accent underline — is in `konto.html`, `opret.html`,
  `beskeder.html` and `opslag.html`, where it marks the page you are on. The
  front page takes the same rule to mark the view you are in, so all seven
  pages get ONE marking rule instead of a pill that means something on exactly
  one of them. The pill only ever existed because the pair went icon-only in a
  shared track; as words in a menu the underline is available again.
- **In the popover the mark is a check, not the underline.** An inset underline
  across a 44px row reads as a divider, and `--accent-soft` already belongs to
  hover — a state and a hover that look alike cannot be read with a finger on
  the screen.
- **It is a deletion.** Out go `.view-nav`, `.view-nav::before` with
  `--pill-w`/`--pill-x`, `syncViewPill()` and the `[data-pill]` transition, the
  three-column `.site-header` grid below 861px — and with that grid, the
  `.wm-text` sr-only rule, so the name comes back on the phone. Seven pages
  carry `.view-nav` today (index, opret, konto, beskeder, opslag, privatliv,
  grupper), so the same deletion happens seven times. No new string:
  `navListings` and `navPrices` are already in both halves of the dictionary.
- **The cost is named.** Prisudvikling goes from one click on every screen to
  two behind a burger on a phone. Accepted: the curve is sought out, not
  toggled — and the way back from it is unchanged, because the mark in the top
  left is the link to forsiden on every page. The breakpoint stays at 861px:
  the three clusters measure 558px on the board, so the row would fit from about
  630px with the track gone — but 32px rows are not a thumb's control.

One thing below the header moves, and the first version of this board got it
wrong: **the order sits at the right end of its row at every width.** The board
first showed it dropping to the left under the count on tablet and phone. It
does not — `.summary` is `flex: 1 1 auto` and grows, so it has already pushed
`.sort-group` to the right edge at 834px and at 390px. The one width where it
fell left is **under 375px**, where `.summary` takes `flex-basis: 100%` and
claims a line of its own. So the change is a single move: the auto margin goes
from `.filterbar .sort-group` onto `.sort-group` itself. The answer is the same
in both seats — the order holds the right end of whatever row it is on — so it
is one rule instead of one per seat. In the bar it gathers the slack ahead of
it; in `.listhead` above 374px it resolves to nothing, because the count beside
it has already taken the free space; below 374px it is what keeps the order on
the same edge one line down. The three phones on `Forside-mobil` are therefore
identical below the header: the header is the whole difference.

The Agentmail page is mostly the OTHER kind (drawn 2026-08-29). Four of its
five boards document what `sendDigest()` in `src/jobs/notify.ts` already sends
— this mail had never been drawn, so nobody could look at it without provoking
one — and only the fifth proposes anything. Two things it is worth having on a
board rather than in a comment. The mail's palette is **literal hex, not
tokens**: a mail has no stylesheet and no custom properties, so `HEX` in
`notify.ts` is a hand-kept copy of `tokens.css` and the two only stay in step
because someone remembers. And the promise in the footer — *vi sender, så snart
der er noget nyt — og kun så* — is a description of the code rather than a claim
beside it: `runNotify()` runs on every one of the sixteen cycles, right after
extraction, and `agent_notified` is excluded inside the query, so a cycle with
nothing new for a søgning sends that søgning nothing. Its cost is named on the
board: a broad søgning can get several mails in a day, and there is no cap.

**The preheader** (`Mail-forslag`, drawn and BUILT 2026-08-29). A mail client
builds its inbox snippet from the first text in the body, and that was the
wordmark and then the heading — which repeats the subject line word for word,
so on a phone the whole snippet was spent before anything new was said. A
hidden `<div>` ahead of everything else, carrying the top listing's title and
rent plus the existing `digestMore` string, spends it on the one thing the
subject cannot say. It needed **no new dictionary key** — title, rent and "…og
N mere" are already composed for the text part of the same mail — and it
changes nothing about what the mail shows once opened. Two riders that are
easy to get wrong. The invisible padding after the line is load-bearing:
without it the client keeps reading and pulls the wordmark and the heading in
behind it, which is the repetition the line exists to replace. And the **text
part deliberately does not carry it** — there it would be a duplicated first
line with no snippet to fill. The one failure mode left is a client that
ignores `display: none` and shows the line twice; Gmail, Apple Mail and
Outlook's Word engine do not, and it is what to look at in the first real mail
that lands. Deliberately still untouched: the criteria line, which runs to four
lines on a phone at five criteria and is a separate decision.

**Knappen fører ind i opslaget** (`Mail-knap`, `Mail-vej`, drawn and BUILT
2026-09-06, on request). The green button said "Se alle 3 på boligher" and
opened the FRONT PAGE with the agent's filters re-applied — a list the reader
then had to search a second time for the lejemål the mail had just picked out,
and not even the same list: it holds the whole søgning, newest first, rather
than what is new. One rule replaced it: **every press in the mail lands on an
opslag.** Three things follow, and the third is the one to hold on to.

- **The button stands where there is ONE place to go.** One listing keeps it,
  now pointing at `/opslag/:id` and labelled "Se lejemålet" — «på boligher»
  went, because the mail is from boligher and those words named the sender
  instead of the action. Several listings get no button at all: a button cannot
  point at three opslag, and aggregating them into a list is the thing that was
  wrong.
- **Then the row is the action.** Each row draws its own "Se lejemålet →" under
  the meta line, and the photo joins the same link, because an image in a mail
  gets pressed. The line appears exactly when the button does not — two presses
  to the same page under each other is one too many.
- **One search address survives, as a footnote.** Past twenty rows "…og N mere"
  still opens the søgning, because no single opslag stands for "the other N",
  and the text part now carries that URL since the closing CTA line that used
  to hold it is gone. It is 13 px under the last row and it is unreachable in
  practice: sixteen cycles a day means twenty new matches inside one hour.

`scripts/mailpreview.ts` renders both shapes against real rows without sending
anything (`--send` is opt-in and needs an address), which is how the two boards
were checked against what actually goes out.

**Mail med det samme** (drawn 2026-08-29, after the digest moved out of the
`dailyJobs` gate). The mail went from once a night to every ingest cycle, and
two things on Gemte søgninger did not survive it.

- **The bell's state said "Daglig mail".** The icon carries no visible text, so
  that string IS the row's state to a screen reader, and it promised a cadence
  that no longer exists. It becomes **"Mail med det samme"** / "Mail right
  away"; the off state stays "Ingen mail". `Straks-ord` draws the two rejected
  alternatives beside it: "Mail straks" is parallel with "Ingen mail" but reads
  like an office memo, and a bare "Mail" is shortest but drops the promise the
  change just bought. The ⋯-menu keeps "Slå mail til" / "Slå mail fra" — that is
  the ACTION, and the foot is the STATE.
- **The "N nye" badge became dead UI, was rebuilt, and then removed the same
  day on request.** It counted matches an agent had not been mailed about, and
  the digest now marks everything sent within the hour — one basis, three wrong
  answers: nothing for a søgning that mails, a hardcoded nothing for one that
  does not (`agent_notified` never advances, so it would climb forever), and an
  unbounded count for a søgning whose account is not `email_verified`. It was
  rebuilt on the listing's own age (posted within 24 hours) and then dropped
  altogether: the row, /konto's pill and total, `?counts=1` and `recentOnly` are
  all gone, so a saved søgning costs no extra listings scan at all. `Straks-idag`
  is the only board here that still draws it, and draws it as the before.
What the Opslag design changes (drawn and built 2026-08-29). Two moves on the
detail page; nothing else on it is touched.

**"Er der noget galt med lejemålet?" moves under Opslaget.** It sat directly
under the green button, on the argument that a reader who has just found the
lejemål gone is looking at the way out. That reader is looking at the *post*:
the line now follows the post text, which is what they compared against when
they decided something was wrong — and the button is left standing alone as the
page's one outward door. The `<details>`, its two reasons and its textarea are
unchanged.

Since 2026-12-12 the line is a link, **"Meld fejl på lejemål"**, to a GitHub
issue template with the listing's address filled in. The form is gone; the place
is the same.

**"Læst af AI · tjek altid mod opslaget" goes away.** The facts table keeps its
place and is headed **Detaljer**, which is what it is already called on a
listing the landlord wrote themselves — one heading for one table instead of two
that depend on the source. The caveat is not lost with it: the provenance
paragraph at the foot already carries it in full ("Modellen kan tage fejl.
Tallene ovenfor er modellens læsning af teksten, ikke udlejerens ord."), so the
page was saying it twice. Same rule as the Opret · indsæt text cut — every
promise is made in one place. `sectionAiRead` and `sectionAiCheck` go with it,
in both halves of the page's dictionary.

The boards start under the photo carousel, which does not change, and their
facts table is abridged — a real opslag rarely fills all 25 rows. The order is
the same on a phone, so no mobile board was drawn.

The Abonnement design (drawn 2026-08-29) is **built on the card rail** and
deployed the same day; MobilePay through Vipps is the half that is still only
drawn. Mail about new listings is the one thing on boligher that costs money:
29 kr. a month (50 kr. until 2026-10-17), from the first day. **There is no trial** — there was one,
14 days from the first saved search with mail on, and it was removed on
request on 2026-09-02 together with its lapse mail and the digest's
last-three-days footer. The whole model is **one column** —
`users.mail_paid_until` — which only Stripe's webhook writes, and which the
digest and the web service's `mailAllowed()` both ask. No `is_trialing`, no
`plan`, no status enum that can drift from what Stripe thinks. One more
column carries the rest: `stripe_customer_id`, so the portal can find the
customer again; `mail_lapse_mailed_at` is left behind and read by nothing.

**The bell is the teaser.** Without a trial, a bell that only says no is a
dead control, so it can be pressed by anyone: the save form's tick stays off
and the line under it names the price with the way to `/konto?opgrader=1`;
"Slå mail til" on `/konto` prints the same line when the server answers 402.
Only the off → on edge is gated — a lapsed subscriber's bells stay on and are
skipped, so paying again finds them. `Model-klokke` draws it.

**Discretion is a placement rule, and two honesty rules keep it from becoming a
lie.** The price appears in the upgrade page, Stripe's own checkout, the
subscription page, the terms, the privacy page — and, since 2026-09-02, under
a bell the account cannot turn on. Nowhere else: not on the front page, not on
the saved searches while the mail works, and never to an account that pays.
The two rules: the word *gratis* and the word *altid* are never used about
the mail, and **no card is ever taken up front**, so nothing can be charged
automatically and nobody can be surprised by a debit. `agents.active` keeps
meaning the reader's own bell — a pause must never switch bells off, or paying
would not switch them back on.

**One price, two providers.** 29 kr. a month, and nothing else to choose.
Card, Apple Pay and Google Pay are a Stripe subscription (`mode: subscription`;
both wallets are cards and appear in Checkout on their own). MobilePay is an
agreement through Vipps MobilePay's own `Recurring API`, approved once in the
MobilePay app and charged monthly after that. **Stripe's MobilePay cannot do
this** — it is single-use, and their documentation answers "Recurring payments:
No" — which is why the second provider exists at all. The 1/3/12-month picker
an earlier draft carried was only a way around that limitation, and it went out
with the limitation.

Two providers change nothing in the model: both write `mail_paid_until`, and
what has to be known sits in two nullable id columns, `stripe_customer_id` and
`vipps_agreement_id`. Which one is set answers "where is this cancelled" — no
provider enum to drift. The price is deliberately identical on both rails; a
different fee would be a reason to prefer one button, and that has no place on
a page with one product. Build order is Stripe first: the card rail can be live
while the Vipps agreement is still being approved, and the upgrade page simply
gains its second button on the day it lands. MobilePay's fixed 35 kr. monthly
fee for Danish businesses follows MobilePay rather than the provider, so it is
in the sum either way.

**No mail of its own.** The subscription sends nothing by itself: the lapse
mail and the last-three-days footer went with the trial, Stripe writes to the
customer about cards and receipts, and a lapsed account sees the pause on the
site — the strip over the saved searches, the card's foot, the row on the
account. `Abo-mail` and `Abo-udloeb`, which drew the two mails and the trial
date at the bell, were deleted with them.

**One page that does not exist yet has to, before the first krone:**
handelsbetingelser — price including VAT, the interval, that it runs until
cancelled, how to cancel, and the withdrawal right with the usual line about the
service starting immediately. One page in the same shape as `privatliv.html`.
Privacy also gains a paragraph naming Stripe as a processor. Cancelling is one
click with one dialog and no retention offer on the way out; that is both the
legal floor and what makes it fair to be quiet about the price on the way in.
**Mails** (drawn 2026-08-29). boligher sends six mails and exactly one of them
was designed. The agent digest is a real mail — 600px column, wordmark, accent
button, footer band, colours as literal hex copied from `tokens.css`. The other
five share one `mailShell()`: a `<div>` with `font-family: system-ui` and a few
`<p>`, so the link renders in the client's default blue, the one place on
boligher where a link is not Københavnergrøn.

The digest's shell moves into `src/mail.ts` and all six go through it. Three
decisions the boards fix:

- **The lede says what happened; the button says what to do.** That is why none
  of them repeats its own subject line, and why `signupMailAsk`, `resetMailAsk`
  and `verifyMailAsk` are reworded — all three say "tryk på linket", and there
  is no link to press any more. No new dictionary keys, both languages.
- **No visible URL under the button.** The `text/plain` part already carries the
  raw address and is exactly what a client that cannot draw the button falls
  back to. A URL printed in the body would only make the mail look more like the
  thing it has to be told apart from.
- **The message mail's quote is serif**, per `tokens.css`'s own rule ("our
  surface is sans, their words are serif"), with the rule in accent and the
  words in `--ink`. Today it is grey behind a hairline, which puts the one thing
  the reader does not already know *behind* the sentence introducing it.

The moderation alert to `ADMIN_EMAIL` gets the shell too — one call, and "every
mail goes through the shell" is a rule with no exception to remember — but keeps
its Danish literals rather than moving into the dictionary, the same call the
four admin pages make. None of the five carries `List-Unsubscribe`: only the
digest is something you asked to keep receiving.

**What shipped, and where it differs from the boards.** The columns, the
digest gate, the bell gate, the checkout, the webhook, the portal, cancelling
and undoing it, the upgrade page, the subscription page, the row on the
account, the paused strip on the front page and `/handelsbetingelser` are all
live. One deliberate departure: the upgrade page carries **no count of what
was missed** during a pause — that number is a listings scan per saved search,
which is exactly the scan #214 deleted.

Two switches guard it, and neither is drawn on the boards because both are
about deployment rather than about the screen. `MAIL_PAYWALL` on BOTH
services is what charges: the worker's digest skips an account without a paid
date and the web service refuses to turn a bell on without one; off, the bell
is free, which is what local development wants. And a deployed container
refuses to run on a `sk_test_` key at all, so the live site can never sell
through a sandbox. Both are written up in `AGENTS.md`.

**Three widths, and only one of them is a real difference.** The account's
`main` is a 560px column centred at every width, so the upgrade page is the
same column on a desktop and on an 834px tablet, with more air around it. The
site's own 861px breakpoint is what actually changes: below it the header is
the burger tier, and the saved-searches sheet stops being a 560px modal and
becomes a full-width bottom sheet. That is why the ochre pause strip is one
line, tested at 834px where it has the most room to sprawl. Mail has no tablet
layout at all, being one 600px column on every screen. Nothing here needs new
CSS; `Abo-tablet` exists to show that the existing rules hold.

**The copy is deliberately short.** The upgrade page carries three ticks of
two or three words each, a price, and a date. Everything that used to explain
itself in a sentence ("Mail inden for en time, ikke næste morgen — vi henter
nye opslag seksten gange i døgnet") became the claim alone. The one place that
keeps its full sentence is the small print under the button, because the
withdrawal right and the Stripe hand-off are the two things a reader is
entitled to see before paying.

**Prisudvikling** (drawn 2026-08-29, documenting what shipped the same day).
The page had no board at all until now, and the boards were drawn out of the
copy pass rather than before it — so they document, they do not propose.

The rule the pass applied: **each figure is printed once, in the one place it
belongs.** The card's caption carried "· dine filtre" while the line directly
above it counted the basis, and the fordeling's paragraph wrote out the median
and the middle half in words when both already stand as figures in the head and
as rules over the bars. What is left says the basis once, above the card:
"**Baseret på dine aktuelle filtre:** 96 lejemål med pris i perioden."

**The qualifier is the half set in ink**, because it is what the line is for —
these figures are the reader's own filters, not the market. It takes
`.summary strong`, a rule the stylesheet already carried for the list's own
count, so the bold cost no new CSS. `noteBasisPeriod` was split in two
(`basisPrefix` plus the count) so the bold half can be its own `<strong>`;
`paintSummary()` composes the two nodes rather than reaching for `innerHTML`.

Three things deliberately kept. `noteThin` stays because it is about the
POINTS rather than the period, and it only appears under five per point.
The empty states keep their full wording — they are the only thing on screen
when they show. And `distAria` keeps the whole distribution sentence, so a
screen reader still gets what the eye reads off the figure.

The states board draws four cases and names the fifth: when the filters match
nothing at all, the card draws the GRID's own empty state word for word, which
is on `Sheets`. The one difference is that the curve is handed
`activeFilters()` rather than the default suggestions — the usual last
suggestion is "slå Vis udløbne lejemål til", and the price series has no expiry
gate to relax, so that tick would fire no request and change nothing.

**Prisudvikling on a phone** (measured and BUILT 2026-08-29, `Priser-mobil`).
Drawn after looking at the real page at 390px rather than at the board, which
is the only reason any of it was found. Three things, and the first two were
wrong at every width — the phone just made them impossible to miss.

**A control that orders nothing was standing in the count line.** `filterParams()`
deletes `sort` before it asks `/api/prices`, so the curve has never been
sortable — but below 861px `.sort-group` lives in `.listhead`, and 110px of it
wrapped the two sentences beside it into a ragged block around a dead control.
`body.view-priser .sort-group { display: none }`. Hidden, not removed: the
select keeps its value, `currentParams()` keeps writing it, and the reader's
order is still there when they switch back to Lejemål.

**The bucket now follows the width, not only the data.** The server picks
day/week/month from the DATA's span — a year would be 365 points — and cannot
know how wide the curve will be drawn. On a 1144px desktop plot "30 dage" is
thirty daily means 36px apart; on a 236px phone plot the same thirty sit 8px
apart, under the gap the markers need, and it draws as a seismograph. `coarsen()`
walks the same ladder the server walks until the points have room. Snapping to
that ladder rather than merging into groups of two or three is what keeps the
label honest: "ugen fra 25. aug." is a bucket the reader already has a name for.

Nothing is smoothed and nothing is dropped — every row still counts, in a wider
bucket — and the merged average is **weighted by each point's own n**, so it is
the true mean of those rows and not a mean of means. `scripts/coarsen.ts` lifts
the two functions straight out of `index.html` and holds that rule, along with
the one thing that bit during the build: **the change badge must read the
payload's buckets, not the drawn ones.** First-against-last over weekly points
said −8,8 % where the daily ones said +7,9 % — the same link, the same rows,
opposite signs on two screens. The curve may be redrawn coarser; what the badge
measures may not.

**Under 520px the axis carries the number without its unit.** 68px of gutter is
6% of a desktop plot and a fifth of the 318px card a 390px phone gives, spent
repeating a unit the figure above states in 30px type. It buys 20px back for the
curve — and the same rule fixed a real defect on the fordeling, where a median
near the low end printed "2.000 kr." and "7.000 kr." straight through each
other. The median is placed first there now and the ends give way to it, the
same order the percentile labels above the bars already used.

**The boards were audited against the code on 2026-08-29, and eight were wrong.**
Worth knowing what kind of wrong, because the same drift will happen again. Two
boards contradicted each other about the same component — one drew a paused foot
on the saved-search card and wrote the rule out as a decision, the other said
there were three states and no fourth; the code sided with the second, so the
first is marked as a proposal until it is built. `Abo-status` drew the exact
wording that had been replaced an hour earlier ("Fornyes" for "Næste betaling"),
four long month names the site never writes, and eight string keys that do not
exist. `Mails-oversigt` — the register of what gets sent — counted six mails and
four call sites when there were seven and five, and left out the one that asks
for money. And `Komponenter` still drew the filled "N nye" counter that #214
deleted.

The lesson is the one already in this file, sharpened: a board that names a
string must name a key that exists, and a board that draws a screen must draw
the states the code has. When a board wants to argue for something not built, it
says so on the board — `Brugere-abonnement` does.

**Forretningsmodel** (drawn and BUILT 2026-09-02). Three tiers, and each
sits on the one before: a gæst reads everything, a konto — which costs
nothing — opens the post on Facebook, and mail about new listings is the one
thing that costs money, 14 days and then 50 kr./md. exactly as the Abonnement
page drew it. The new part is the link behind the login; nothing on the
Abonnement page moved, and `Abo-flow`'s lede now points here.

Four decisions, and the second is the one worth not re-deriving:

- **The link is the value, the account is the price.** A reader has already
  had everything boligher can give — the post read through, the numbers
  pulled out, the duplicates merged — and the next step is writing to the
  landlord, which happens on Facebook. The account is asked for at that step
  and nowhere earlier. Title, key figures, chips, text and photos stay public,
  because that is what a shared link has to open.
- **The address never leaves the server as data.** `shape()` in
  `src/web/query.ts` emits `link: true` and no `url` — `/api/listing/:id` is
  a public, cached body that must not vary by session, so a `url` field there
  would be a copy-and-paste around the login. `/opslag/:id/facebook` looks
  the session up itself and answers 302: to Facebook with one, to
  `/konto?login=1&next=/opslag/:id` without. Copying the button's href buys
  what the button gives. It is a redirect and not a session-only JSON field
  because Cloudflare sits in front and caches bodies; a redirect is one
  request, `no-store` both ways, and `target=_blank` keeps working.
- **"Koster ikke noget" is said about the ACCOUNT in four places and no
  more**: the line under the button (`ctaLoginLede`), the login page's lede
  when `next` is an opslag (`loginPostLede`), the terms' lead and the privacy
  page's short answer. The discretion rules about the mail are untouched —
  never "gratis", never "altid", the price in the same six places — and none
  of the new lines mentions the mail at all. The word is *konto*, not profil,
  because that is the word in the header and on `/konto`.
- **One button, two states, one line.** The same `.cta a` pill: logged out it
  reads "Log ind for at åbne opslaget" with the login glyph and goes to login
  in the same tab; logged in it reads "Åbn opslaget på Facebook" and opens the
  redirect in a new tab, as before. `me` is fetched beside the listing rather
  than after it, so the label is right on first paint. The header's unread
  badge on `/opslag` gets its number out of the same call; it had been an
  empty node.
- **No trial, and the bell is the teaser** (the same evening, `Model-klokke`).
  The third tier is 50 kr. a month from the first day. The bell can still be
  pressed by anyone: without a subscription the tick in the save form stays
  off and the line under it says "Mail om nye lejemål koster 50 kr. om
  måneden" with "Se abonnement", and "Slå mail til" on `/konto` prints the
  same line when the server answers 402. The figure is `/api/me`'s
  `mailPrice`, not a string's. The price therefore stands unasked in one place
  on the site, and it is a decision: a bell that only says no is a dead
  control. A lapsed subscriber sees the pause, not the teaser — they know the
  price and need the way back.

**Baren** (drawn 2026-09-06, on request). Green stops meaning "there is
something here" and goes back to meaning "you are touching this". The gear no
longer lights when filters are set, and neither counter is accent any more —
they are ink on white, because a number is a number. What replaces the green is
the thing it was standing in for: **the søgefelt now holds one chip per filter
value**, each with its own ✕, exactly as an open gemt søgning's name already
stood there.

Five decisions, and the last two are the ones that would be re-derived wrongly:

- **The chips are neutral, and so is the saved-søgning chip.** Eight accent
  chips in a white field is an accent bar; the point was to take the colour
  down, not move it. With everything grey, ochre — "Ændret" on an open
  søgning — is the one state colour left in the row, which is what it should
  always have been.
- **The saved-søgning chip REPLACES the filter chips.** A gemt søgning IS those
  filters under a name. Drawing both is the same sentence twice in a box that
  has no room for it.
- **Free text stays in the box and never becomes a chip.** You have to be able
  to edit a word you are in the middle of, and `setQ()` writes it into the box.
  The box shows what you typed; the chips show what you ticked.
- **Backspace on an empty box takes the last chip** (added 2026-09-06, on
  request). It presses that chip's own ✕ rather than repeating what the ✕
  does, so a chip has one way out. Only on an empty box: with free text in it
  the key edits the word, emptying the word drops the fritekst filter, and
  only the press after that reaches a chip. On a gemt søgning it leaves the
  søgning, which does not delete it.
- **The field carries one ✕ of its own, and it clears everything** (added
  2026-09-06, on request). It stands only when clearing would otherwise take
  more than one press: from two chips up, or when a word has been typed. One
  chip already has its own ✕, and so does a gemt søgning's. The browser's
  native search ✕ is switched off — it sits in the same spot, is unstyled
  blue, and clears only the text. `position: sticky; right: 0` keeps ours at
  the field's edge while the chips scroll under it, which on a 208px phone
  field is the ordinary case.
- **The counter stays beside the chips, and that is not the same fact twice.**
  The chips can scroll out of a 208px field; the number cannot. It is the
  total, they are the names — which is also why the field scrolls rather than
  cutting to a "+2" chip that has to be pressed before it says anything.
- **The bell gives up its two words below 861px, not below 460.** The bar
  changes character at 861 — sticky under the header becomes fixed to the
  bottom edge, every control rises to 44px — and the words belong to that same
  decision. It buys the field 88px: 120 becomes 208, which is what the chips
  need. It also retires
  `.filterbar:has(.open-chip) .fb-pill { display: none }`, a rule that only
  existed because the name and the two words could not share one row. The
  `aria-label` stays, so the control keeps its name for a screen reader.

`Bar-idag` is drawn from screenshots of the running site rather than from the
CSS, which is how the 132px the pill was taking got measured in the first place.

## Gemte søgninger, i tegn (2026-09-06)

Three questions the list did not answer and two the single-søgning form
answered only in prose — all five moved onto marks, on request, with no words
added. The boards are the `Knap-*` set.

- **A press on a row lays the filters, and the row now says so.** The funnel is
  the toolbar's own; on the applied søgning it becomes the bookmark. The plate
  around the row is the other half of it: nothing on the old row had an edge, so
  nothing on it looked pressable.
- **The bell carries no plate and never will.** It is a state, the pencil beside
  it is a control, and the whole redraw turns on a reader being able to tell
  those apart at a glance. Its third state is a padlock on the off bell, not a
  glyph of its own.
- **The price is the control the locked account gets.** A tick that springs back
  is a worse lie than a sentence; the pill is the figure, the padlock and the
  way to pay in one target, and the sentence it replaced rides its aria-label.
- **Ochre, never red.** Locked is "stands still and has a way on" — the colour
  the pause strip above the list already spends. Nothing is wrong.

What was NOT done, and why: the bell in the list stays read-only. Making it a
switch there would open the paywall teaser from a surface with no room to draw
it, and the ask named the pencil as the thing to press.

## Skyderen er kun en skyder (2026-09-06)

Pris and Størrelse lost the distribution above the rail and the two typed
readout boxes under the label, on request. What is left is the control itself:
its name, what it is currently set to, the rail, its scale and the step legend.

- **The chosen range moved onto the naming line.** With the boxes gone the rail
  would otherwise be the only thing on screen saying what is filtered, and a
  thumb has no figure on it. It is written by `rangeLabel()`, the same sentence
  the chip in the søgefelt carries, so the two cannot word it differently. At
  390px the name ellipsises before the figure does.
- **The ceiling came back onto the scale.** It used to live in a compartment of
  its own past an axis break, beside the bar for everything above the ladder;
  that compartment was a histogram device. `renderScale()` now places BOTH ends
  first and never drops either — what gives way to TICK_GAP is a middle mark,
  which on the price ladder is 15.000 kr.
- **The typed path is gone with the boxes.** A value can still arrive exact from
  a link or a stored søgning, and `posOf()` still snaps it to the nearest stop;
  what a reader cannot do any more is type one. That is the trade the request
  makes, and the ladder is dense where the listings are precisely so the rail
  can carry it.
- **`/api/facets` stopped counting them.** `rent` and `sqm` were the two slider
  histograms and nothing else read them, so both statements went — the payload
  is eight counts now, not ten, and `FACETS_SHAPE` went 2 → 3.

## Tællingen ved hvert filter, og kortets bredde (2026-09-06)

Two changes with no board of their own, written down here because both make a
board somewhere else wrong if they are forgotten.

- **A count beside a tick follows the filters, and is blind to its own group.**
  `facets(f)` counts each group with that group's own filters dropped —
  `RELAX_GROUPS` is what says which ones those are. Blind to itself, or ticking
  Nørrebro takes every other område to 0 and the second one can never be
  reached. `Filtre-*` and `Filterside-*` draw numbers beside their ticks; those
  are the corpus-wide case, which is what the page opens on.
- **The card grid's floor is 360px above 1200px, not 240.** Half again as wide
  where there is room for it, which is three columns across the 1200-1460px
  band instead of four or five. `Forside-idag` and `Forside-desktop` moved with
  it. `Forside-taelling` did not: its cards sit inside an inset frame and are
  scenery under the toolbar it is actually about.

## Tagline (2026-10-11)

One sentence beside the wordmark on all eight public pages: "Lejemål fra
Facebook-opslag samlet ét sted", in English "Rentals from Facebook posts, all
in one place". It uses the site's two words the way the rest of it does —
lejemål for what we show, opslag for where it came from — and it says "ét",
not "alle": it is ten groups, and the site never claims all or always about
itself.

Placement A won because it costs no height. The header is sticky, so option B's
extra 15px is 15px less list on every page all the way down. The line is
dropped below 960px rather than wrapped; that figure is measured, not chosen —
every header held one row down to 900-920px with the line forced on. The rule
lives in `tokens.css` beside `.nav-count`, so changing it is a `?v=` bump on
every page that loads the file.

## Editing

Each `.dc.html` is a self-contained artboard (inline styles, no build step —
same rule as `public/`). Edit the file, then re-seed and republish through the
`design` skill in Claude Code; the seeded output is a build product and does
not live in the repo.

Without that skill installed, the canvas can still be republished by hand,
because the published page carries its own source: read the artifact, take the
JSON in the `<script id="appifact-doc">` block, replace its `content.files`
record with this folder (one entry per `.dc.html`, entry file `Main.dc.html`,
plus `canvas.json`), and publish the page back to the same URL. Strip the
injected first line — the `<base href>` and frame runtime the viewer adds — or
the republished page carries a stale build id.

**Escape every `<` in that JSON as `\u003c`, and check the result parses.**
The state lives in a `<script type="application/json">`, so one literal `<`
ends the block at the first `</script>` a board's own markup carries — and
every board opens with `<script src="./support.js"></script>`. A plain
`JSON.stringify` / `json.dumps` does not escape it; the original publisher
does, which is why the published block holds 30.987 `\u003c` and not one raw
`<`. Getting this wrong publishes a page that still LOOKS right in a raw read
— the bytes are all there — and is empty in the browser, because the parser
stopped at board one. It happened on 2026-09-06 and the canvas was broken for
about half an hour. The check is one line: re-read the artifact and pull the
block out with the same naive `(.*?)</script>` regex a parser would use. If
that parses and yields 114 boards, the page is fine.

There used to be a second canvas holding the Opret boards alone
(`9de63150-b2b7-4c77-897f-2feceafd3a60`). It is superseded by this one and no
longer maintained.
