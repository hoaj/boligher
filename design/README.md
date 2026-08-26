# Design system

The visual vocabulary of boligher.dk, drawn as a Claude Design canvas. The
values are lifted verbatim from `public/tokens.css` and the component CSS in
`public/index.html` — this folder documents the design, it does not define it.
`tokens.css` stays the single source of truth; if the accent or the type scale
moves, update these boards to match, never the other way around.

Live canvas: https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071

## Boards

The fundament and the components sit at the top of the canvas; the Opret
lejemål flow is the block below them. One canvas, because the flow is drawn
out of the same tokens and the same components — it was a second canvas until
2026-08-26 and the split only meant two links to keep current.

| File | Shows |
|---|---|
| `Main.dc.html` | Fundament: light + dark palette, type scale, radii, shadow, focus ring, the sans/serif rule |
| `Komponenter.dc.html` | Buttons, fields, search pill and round toolbar controls, chips/pills, segmented pair, check rows with counts, dual slider, popovers |
| `Kort.dc.html` | The listing card: photo, text-letter and skeleton variants, plus the row rules that keep card heights uniform |
| `Sheets.dc.html` | Sheet anatomy, confirm dialog, the ochre editbar, the relax-rows empty state |
| `Opret-flow.dc.html` | The workflow: chat opens ("Hvad skal du have udlejet?") → fields fill as suggestions → non-blocking tjekliste → Udgiv always possible |
| `Opret-start.dc.html` | Chat start state: opening question, quick replies, paste invitation, the "Udfyld felterne selv" button |
| `Opret-chat.dc.html` | Chat mid-conversation with the faithful listing preview (list card + opslag page tiles/chips) |
| `Opret-manuel.dc.html` | The form behind the button, prefilled from the chat, with the "Vigtigt at have med" rail and "Tilbage til chatten" |
| `Opret-tablet.dc.html` | 834px — narrow header, "Dit opslag" strip |
| `Opret-mobil.dc.html` | 390px — chat start, "Dit opslag" bottom sheet, chat underway |
| `canvas.json` | Board layout and the two annotations on the canvas |

Decisions the Opret design fixed (do not re-litigate in code): no field blocks
publishing except contact (mail or phone — the server's existing rule); missing
important values are an ochre STATE, never a red error; the chat never invents
a value — a skipped question is "Ikke oplyst"; switching chat ↔ form loses no
state; the preview renders exactly what `index.html`'s card and `opslag.html`'s
tiles/chips would show. `Opret-*` is the implementation reference for
`public/opret.html`.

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
