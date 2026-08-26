# Opret lejemål — approved design (chat-first)

The approved design for the chat-first Opret lejemål flow, kept here as the
implementation reference for `public/opret.html`.

Live canvas: https://claude.ai/code/artifact/9de63150-b2b7-4c77-897f-2feceafd3a60

| File | Shows |
|---|---|
| `Flow.dc.html` | The workflow: chat opens ("Hvad skal du have udlejet?") → fields fill as suggestions → non-blocking tjekliste → Udgiv always possible |
| `Main.dc.html` | Chat start state: opening question, quick replies, paste invitation, the "Udfyld felterne selv" button |
| `Chat.dc.html` | Chat mid-conversation with the faithful listing preview (list card + opslag page tiles/chips) |
| `Manuel.dc.html` | The form behind the button, prefilled from the chat, with the "Vigtigt at have med" rail and "Tilbage til chatten" |
| `Tablet.dc.html` | 834px — narrow header, "Dit opslag" strip |
| `Mobil.dc.html` | 390px — chat start, "Dit opslag" bottom sheet, chat underway |

Decisions the design fixed (do not re-litigate in code): no field blocks
publishing except contact (mail or phone — the server's existing rule); missing
important values are an ochre STATE, never a red error; the chat never invents
a value — a skipped question is "Ikke oplyst"; switching chat ↔ form loses no
state; the preview renders exactly what `index.html`'s card and `opslag.html`'s
tiles/chips would show.
