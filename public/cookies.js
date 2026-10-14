/**
 * Samtykke-spørgsmålet, vist til den der ikke har svaret endnu.
 *
 * Det var en BESKED indtil 2026-10-14, og kommentaren her sagde hvorfor: intet
 * blev gemt hos brugeren til statistik, så der var intet at sige nej til. Den
 * sagde også, at et analyseværktøj der gemte noget hos brugeren, ville flytte
 * hele dialogen over i samtykke med en afvis-knap der skal virke. Det er sket
 * (valg B på canvas-siden "Samtykke"): med et ja gemmer browseren to
 * tilfældige numre, se public/track.js, og derfor spørger dialogen nu.
 *
 * Fire ting holder den lovlig, og hver er et krav, ikke en smag:
 * - Nej er lige så let som ja: samme knap, samme størrelse, samme farve, side
 *   om side. En grøn ja og en grå nej er det Datatilsynet oftest påtaler.
 * - Intet gemmes før svaret. Til da kører siden som valg A.
 * - At lukke uden at svare (Escape) er et nej, ikke et ja og ikke et "spørg
 *   igen" — den der lukker, har ikke sagt ja.
 * - Svaret kan skiftes fra /privatliv, og et nej sletter numrene på stedet.
 *
 * Den ene fælles fil frem for en kopi i hver side er et bevidst brud med
 * resten af frontenden, hvor hver side bærer sin egen ordbog. Grunden er at
 * teksten her er juridisk: otte kopier er otte steder den kan komme til at
 * sige noget forskelligt om hvad vi gemmer. Én fil, ét sted at rette.
 *
 * <dialog> frem for en håndbygget overlay: platformen giver baggrundstoning,
 * Escape, fokusfælde og top-laget gratis.
 *
 * Sprogvalget bor her, fordi det er det ene sted hver førstegangsbesøgende
 * ser, på alle otte sider.
 */
// Samme url som siderne bruger, så modulet — og dermed sidens VIEW_ID — er det
// samme: et ja skal kunne give netop denne side sit besøgsnummer.
import { consent, setConsent } from "/track.js?v=t2";

if (consent() === null) {
  const T = {
    da: {
      head: "Må vi tælle dit besøg?",
      body:
        "Vi vil gerne se, hvordan siden bliver brugt: hvilke filtre der hjælper, og hvor folk giver op. " +
        "Siger du ja, husker din browser et tilfældigt nummer, så vi kan se, at en søgning, et lejemål " +
        "og et tryk videre til Facebook hørte til det samme besøg. Nummeret siger ikke, hvem du er, " +
        "og bruges aldrig til annoncer.",
      body2: "Siger du nej, virker alt på siden præcis som før, og vi tæller kun, uden at kunne kæde noget sammen.",
      yes: "Ja, det må I",
      no: "Nej tak",
      more: "Læs mere",
      langs: "Sprog",
    },
    en: {
      head: "May we count your visit?",
      body:
        "We would like to see how the site is used: which filters help, and where people give up. " +
        "If you say yes, your browser remembers a random number, so we can see that a search, a listing " +
        "and a tap through to Facebook belonged to the same visit. The number does not say who you are, " +
        "and it is never used for advertising.",
      body2: "If you say no, everything on the site works exactly as before, and we only count, without linking anything together.",
      yes: "Yes, go ahead",
      no: "No thanks",
      more: "Read more",
      langs: "Language",
    },
  };
  const lang = document.documentElement.lang === "en" ? "en" : "da";
  const t = T[lang];

  const style = document.createElement("style");
  style.textContent = `
    .ck-dialog {
      width: min(440px, calc(100vw - 32px));
      padding: 0;
      border: 1px solid var(--line-strong, #d7d3cc);
      border-radius: var(--radius, 14px);
      background: var(--panel, #fff);
      color: var(--ink, #1b1c1f);
      box-shadow: 0 10px 32px rgba(20, 24, 21, 0.18);
    }
    .ck-dialog::backdrop { background: rgba(20, 24, 21, 0.42); }
    .ck-in { padding: 20px; }
    .ck-in h2 { margin: 0 0 8px; font-size: 17px; line-height: 1.3; }
    .ck-lang { display: flex; gap: 6px; margin: 0 0 14px; }
    .ck-lang button {
      height: 34px; padding: 0 12px;
      border: 1px solid var(--line, #e4e6e2); border-radius: 999px;
      background: var(--panel, #fff); color: var(--muted, #666b64);
      font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
    }
    .ck-lang button:hover { border-color: var(--line-strong, #878d85); color: var(--ink, #1b1c1f); }
    .ck-lang button[aria-pressed="true"] {
      border-color: var(--accent, #2e6b4f);
      background: var(--accent-soft, #eaf0eb);
      color: var(--accent, #2e6b4f);
    }
    .ck-in p { margin: 0 0 14px; font-size: 14px; line-height: 1.55; color: var(--muted, #5b5f5c); }
    .ck-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 2px; }
    .ck-row a { color: var(--accent, #2e6b4f); font-size: 14px; }
    .ck-btns { display: flex; gap: 8px; }
    /* De to svar er ÉN knaptype. Ingen af dem må være fremhævet frem for den
       anden — se kommentaren øverst. */
    .ck-btn {
      flex: none; min-height: 40px; padding: 0 18px;
      border: 1px solid var(--accent, #2e6b4f); border-radius: 999px;
      background: var(--panel, #fff); color: var(--accent, #2e6b4f);
      font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
    }
    .ck-btn:hover { background: var(--accent-soft, #eaf0eb); }
    @media (max-width: 420px) {
      .ck-row { flex-direction: column-reverse; align-items: stretch; }
      .ck-btns { flex-direction: column; }
      .ck-btn { width: 100%; }
      .ck-row a { text-align: center; }
    }
  `;

  const dialog = document.createElement("dialog");
  dialog.className = "ck-dialog";
  dialog.setAttribute("aria-labelledby", "ckHead");

  const box = document.createElement("div");
  box.className = "ck-in";
  const head = document.createElement("h2");
  head.id = "ckHead";
  head.textContent = t.head;
  const body = document.createElement("p");
  body.textContent = t.body;
  const body2 = document.createElement("p");
  body2.textContent = t.body2;
  const row = document.createElement("div");
  row.className = "ck-row";
  const more = document.createElement("a");
  more.href = "/privatliv";
  more.textContent = t.more;
  const btns = document.createElement("div");
  btns.className = "ck-btns";
  const no = document.createElement("button");
  no.type = "button";
  no.className = "ck-btn";
  no.textContent = t.no;
  const yes = document.createElement("button");
  yes.type = "button";
  yes.className = "ck-btn";
  yes.textContent = t.yes;
  btns.append(no, yes);
  row.append(more, btns);

  // Øverst, før en overskrift den besøgende måske ikke kan læse. Et tryk
  // gemmer valget der hvor head-scriptet læser det, og genindlæser; spørgsmålet
  // er ikke besvaret endnu, så det kommer igen på det valgte sprog.
  const langs = document.createElement("div");
  langs.className = "ck-lang";
  langs.setAttribute("role", "group");
  langs.setAttribute("aria-label", t.langs);
  for (const [value, name] of [["da", "Dansk"], ["en", "English"]]) {
    const pick = document.createElement("button");
    pick.type = "button";
    pick.textContent = name;
    pick.setAttribute("aria-pressed", String(value === lang));
    pick.addEventListener("click", () => {
      try {
        localStorage.setItem("boligher-lang", value);
      } catch {
        /* privat tilstand */
      }
      if (value !== lang) location.reload();
    });
    langs.append(pick);
  }
  box.append(langs, head, body, body2, row);
  dialog.append(box);

  let answer = null;
  no.addEventListener("click", () => { answer = "no"; dialog.close(); });
  yes.addEventListener("click", () => { answer = "yes"; dialog.close(); });
  // Escape lukker den også, og uden et ja er det et nej: den der lukker, har
  // ikke sagt ja. Sprogknapperne genindlæser før close, så de svarer ikke.
  dialog.addEventListener("close", () => setConsent(answer ?? "no"));

  const show = () => {
    document.head.append(style);
    document.body.append(dialog);
    dialog.showModal();
    // Fokus på det første svar i læserækkefølgen, ikke på ja: et forvalgt ja
    // er et skubbet ja.
    no.focus();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", show, { once: true });
  } else {
    show();
  }
}
