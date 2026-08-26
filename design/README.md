# Design system

The visual vocabulary of boligher.dk, drawn as a Claude Design canvas. The
values are lifted verbatim from `public/tokens.css` and the component CSS in
`public/index.html` — this folder documents the design, it does not define it.
`tokens.css` stays the single source of truth; if the accent or the type scale
moves, update these boards to match, never the other way around.

Live canvas: https://claude.ai/code/artifact/f2d23349-cc99-450c-8075-1c0d6b19a071

## Boards

| File | Shows |
|---|---|
| `Main.dc.html` | Fundament: light + dark palette, type scale, radii, shadow, focus ring, the sans/serif rule |
| `Komponenter.dc.html` | Buttons, fields, search pill and round toolbar controls, chips/pills, segmented pair, check rows with counts, dual slider, popovers |
| `Kort.dc.html` | The listing card: photo, text-letter and skeleton variants, plus the row rules that keep card heights uniform |
| `Sheets.dc.html` | Sheet anatomy, confirm dialog, the ochre editbar, the relax-rows empty state |
| `canvas.json` | Board layout on the canvas |

## Editing

Each `.dc.html` is a self-contained artboard (inline styles, no build step —
same rule as `public/`). Edit the file, then re-seed and republish through the
`design` skill in Claude Code; the seeded output is a build product and does
not live in the repo.
