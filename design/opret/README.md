# Opret lejemål — approved design (chat-first, LLM conversation)

The approved design for the chat-first Opret lejemål flow, kept here as the
implementation reference for `public/opret.html` and `src/samtale.ts`.

Live canvas: https://claude.ai/code/artifact/9de63150-b2b7-4c77-897f-2feceafd3a60

| File | Shows |
|---|---|
| `Flow.dc.html` | The workflow: chat opens ("Hvad skal du have udlejet?") → the model reads every answer → non-blocking tjekliste → Udgiv always possible; the two-call mechanics and the fallback rule |
| `Fallback.dc.html` | The degraded mode: model timeout/429/outage → ochre notice → the scripted question queue takes over, one message at a time |
| `Main.dc.html` | Chat start state: opening question, quick replies, paste invitation, the "Udfyld felterne selv" button |
| `Chat.dc.html` | The LLM conversation: compound answers, a mid-sentence correction applied, one follow-up with its filter reason, typing dots — plus the faithful listing preview (list card + opslag page tiles/chips) |
| `Manuel.dc.html` | The form behind the button, prefilled from the chat, with the "Vigtigt at have med" rail and "Tilbage til chatten" |
| `Tablet.dc.html` | 834px — narrow header, "Dit opslag" strip |
| `Mobil.dc.html` | 390px — chat start, "Dit opslag" bottom sheet, chat underway |

Decisions the design fixed (do not re-litigate in code): no field blocks
publishing except contact (mail or phone — the server's existing rule); missing
important values are an ochre STATE, never a red error; the chat never invents
a value — "det ved jeg ikke" is a valid answer and reads "Ikke oplyst";
switching chat ↔ form loses no state, and hand-edited form fields outrank any
later model reading; the preview renders exactly what `index.html`'s card and
`opslag.html`'s tiles/chips would show; the conversation may only be about
creating the listing (scope-locked in the reply system prompt), and a user has
at most 50 chat turns per day.

Mechanics fixed by measurement (see `src/samtale.ts`): each turn is TWO model
calls — extraction rides `draftFromText`'s proven prompt+schema path verbatim
(every bespoke prompt or schema variation stalled the provider's json_schema
decoding past 90 s), and the reply is a fast plain-text call. The scripted
question queue in `opret.html` is the fallback and must keep working with no
model at all.
