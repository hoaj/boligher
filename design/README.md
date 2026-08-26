# Design system

The visual vocabulary of boligher.dk, drawn as a Claude Design canvas. The
values are lifted verbatim from `public/tokens.css` and the component CSS in
`public/index.html` — this folder documents the design, it does not define it.
`tokens.css` stays the single source of truth; if the accent or the type scale
moves, update these boards to match, never the other way around.

Live canvas: https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071

## Boards

One canvas, split into PAGES the viewer flips between: Fundament, Opret
lejemål, Gemte søgninger. One canvas because every page is drawn out of the
same tokens and the same components — Opret was a second canvas until
2026-08-26 and the split only meant two links to keep current, so a new design
is a new page here, never a new artifact. `canvas.json` owns the pages, the
layout and the notes; a board joins a page with its `page` key, and a board
with no `page` falls onto the first one.

Board STEMS are unique across the whole canvas, not per page, so every page
past the first carries its feature as a prefix (`Opret-`, `Gemte-`).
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
| `Gemte-idag.dc.html` | Gemte søgninger as shipped, for comparison: the form on top, the list below the fold |
| `Gemte-desktop.dc.html` | The proposal, 560x640: list first, gem in the sheet foot, one-storey rows |
| `Gemte-moerk.dc.html` | The same in the dark palette |
| `Gemte-mobil.dc.html` | 390px — the same as a bottom sheet, 44px row controls |
| `Gemte-menu.dc.html` | The row menu open on the currently applied søgning, and the already-saved foot |
| `Gemte-filtre.dc.html` | Where "Ret filtrene" lands: the Filtre modal with the søgning applied |
| `Gemte-tom.dc.html` | No saved søgninger yet |
| `Gemte-loggetud.dc.html` | Logged out |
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
