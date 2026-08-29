# Design system

The visual vocabulary of boligher.dk, drawn as a Claude Design canvas. The
values are lifted verbatim from `public/tokens.css` and the component CSS in
`public/index.html` — this folder documents the design, it does not define it.
`tokens.css` stays the single source of truth; if the accent or the type scale
moves, update these boards to match, never the other way around.

Live canvas: https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071

## Boards

One canvas, split into PAGES the viewer flips between: Fundament, Opret
lejemål, Gemte søgninger, Filtre, Beskeder, Forside. One canvas because every page is drawn out of the
same tokens and the same components — Opret was a second canvas until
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
| `Gemte-idag.dc.html` | Gemte søgninger as shipped, for comparison: the form on top, the list below the fold |
| `Gemte-desktop.dc.html` | The proposal, 560x640: list first, gem in the sheet foot, one-storey rows |
| `Gemte-moerk.dc.html` | The same in the dark palette |
| `Gemte-mobil.dc.html` | 390px — the same as a bottom sheet, 44px row controls |
| `Gemte-menu.dc.html` | The row menu open on the currently applied søgning, and the already-saved foot |
| `Gemte-filtre.dc.html` | Where "Ret filtrene" lands: the Filtre modal with the søgning applied |
| `Gemte-tom.dc.html` | No saved søgninger yet |
| `Gemte-loggetud.dc.html` | Logged out |
| `Filtre-idag.dc.html` | The Filtre menu as it ships, scrolled to the bottom so the Visning row's 56-character value is readable |
| `Filtre-menu.dc.html` | The proposal: Søg on top, eleven groups under three captions, chips instead of a truncated sentence |
| `Filtre-mobil.dc.html` | 390px — the same menu as a bottom sheet |
| `Filtre-raekke.dc.html` | Specimen: the tick row's four states, the count's reserved width, the axis rule against the old hairline |
| `Filtre-fritekst.dc.html` | Søg — the free-text sheet with its suggestions and recent searches |
| `Filtre-boligform.dc.html` | Boligform — one control language instead of tiles plus checkboxes |
| `Filtre-omraade.dc.html` | Område — pinned search, kommuner collapsed to one row each, an "Område ukendt" tick |
| `Filtre-pris.dc.html` | Pris — the dual slider, the overflow bucket past a visible break |
| `Filtre-stoerrelse.dc.html` | Størrelse — the same control, told apart by axis and unit |
| `Filtre-vaerelser.dc.html` | Antal værelser |
| `Filtre-indflytning.dc.html` | Indflytning |
| `Filtre-lejeperiode.dc.html` | Lejeperiode |
| `Filtre-moeblering.dc.html` | Møblering |
| `Filtre-cpr.dc.html` | CPR-registrering |
| `Filtre-koen.dc.html` | Køn |
| `Filtre-visning.dc.html` | Visning |
| `Beskeder-indbakke.dc.html` | The inbox, desktop: thread list beside the open thread |
| `Beskeder-indgang.dc.html` | Where the thread starts — the button on a manual listing |
| `Beskeder-mobil.dc.html` | 390px — list and thread as two screens |
| `Beskeder-moerk.dc.html` | The same in the dark palette |
| `Beskeder-tilstande.dc.html` | States, the row menu and the notification mail |
| `Forside-idag.dc.html` | The front page as it ships, desktop: the segmented pair beside the account cluster |
| `Forside-desktop.dc.html` | The proposal: the two views are menu items, marked with the site's own `aria-current` underline |
| `Forside-tablet.dc.html` | 834px — the burger tier, wordmark restored, three columns, bar on the bottom edge |
| `Forside-mobil.dc.html` | 390px — today, the proposal, and the burger menu open |
| `canvas.json` | Pages, board layout and the canvas notes |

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

What the Gemte søgninger design proposes (drawn 2026-08-26, NOT built): the
list is the body and gem moves to `.sheet-foot`, where every other sheet keeps
its primary button; the foot draws the current søgning as its own labelled
block — its criteria and its match count — so what the button saves is on
screen rather than implied; the row is one storey with the mail bell as the
control itself instead of a line of text plus a menu item, which is the one
real behaviour change beside "Ret filtrene" opening the Filtre modal with the
søgning applied rather than only closing the sheet. `Gemte-idag` is the shipped
modal, kept beside the proposal so the two can be read against each other.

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


What the Forside design proposes (drawn 2026-08-29, NOT built). The segmented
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

Everything below the header is untouched — the bar, the count, the sorting and
the grid stand as they stand.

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

There used to be a second canvas holding the Opret boards alone
(`9de63150-b2b7-4c77-897f-2feceafd3a60`). It is superseded by this one and no
longer maintained.
