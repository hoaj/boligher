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
 * Samme dag blev dialogen en diskret bjælke i bunden, på anmodning (boardet
 * "Diskret bjælke" på canvas-siden "Samtykke"): den dækkede siden og krævede
 * et svar, før man kunne se et eneste lejemål.
 *
 * Fire ting holder den lovlig, og hver er et krav, ikke en smag:
 * - Nej er lige så let som ja: samme knap, samme størrelse, samme farve, side
 *   om side. En grøn ja og en grå nej er det Datatilsynet oftest påtaler.
 * - Intet gemmes før svaret. Til da kører siden som valg A.
 * - At lade bjælken stå er ikke et ja. Den kommer igen på næste side, til der
 *   er svaret, og intet gemmes imens.
 * - Svaret kan skiftes fra /privatliv, og et nej sletter numrene på stedet.
 *
 * Den ene fælles fil frem for en kopi i hver side er et bevidst brud med
 * resten af frontenden, hvor hver side bærer sin egen ordbog. Grunden er at
 * teksten her er juridisk: otte kopier er otte steder den kan komme til at
 * sige noget forskelligt om hvad vi gemmer. Én fil, ét sted at rette.
 *
 * Sprogvalget bor her som et lille link, fordi det er det ene sted hver
 * førstegangsbesøgende ser, på alle otte sider.
 */
// Samme url som siderne bruger, så modulet — og dermed sidens VIEW_ID — er det
// samme: et ja skal kunne give netop denne side sit besøgsnummer.
import { consent, setConsent, track } from "/track.js?v=t2";

if (consent() === null) {
  const T = {
    da: {
      text: "Vi tæller besøg for at gøre siden bedre. Må din browser huske et tilfældigt nummer, så vi kan se et besøg som ét?",
      yes: "Ja",
      no: "Nej tak",
      more: "Læs mere",
      other: "English",
      label: "Spørgsmål om at tælle dit besøg",
    },
    en: {
      text: "We count visits to make the site better. May your browser remember a random number, so we can see a visit as one?",
      yes: "Yes",
      no: "No thanks",
      more: "Read more",
      other: "Dansk",
      label: "Question about counting your visit",
    },
  };
  const lang = document.documentElement.lang === "en" ? "en" : "da";
  const t = T[lang];

  const style = document.createElement("style");
  style.textContent = `
    .ck-bar {
      position: fixed; left: 0; right: 0; bottom: var(--ck-above, 0px); z-index: 30;
      display: flex; align-items: center; gap: 8px 14px;
      padding: 10px clamp(16px, 3vw, 28px) calc(10px + env(safe-area-inset-bottom));
      background: var(--panel, #fff); color: var(--muted, #5b5f5c);
      border-top: 1px solid var(--line, #e4e6e2);
      box-shadow: 0 -3px 14px rgba(20, 24, 21, 0.07);
      font-size: 13px; line-height: 1.45;
    }
    /* Oven på en filterbjælke er det dens kant der skiller, ikke telefonens. */
    .ck-bar.ck-stacked { padding-bottom: 10px; }
    .ck-bar p { margin: 0; flex: 1 1 auto; }
    .ck-bar a { color: var(--accent, #2e6b4f); }
    .ck-bar .ck-btns { display: flex; gap: 8px; flex: none; }
    /* De to svar er ÉN knaptype — ingen af dem må være fremhævet. */
    .ck-bar .ck-btn {
      height: 32px; padding: 0 14px;
      border: 1px solid var(--accent, #2e6b4f); border-radius: 999px;
      background: var(--panel, #fff); color: var(--accent, #2e6b4f);
      font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap;
    }
    .ck-bar .ck-btn:hover { background: var(--accent-soft, #eaf0eb); }
    @media (max-width: 640px) {
      .ck-bar { flex-wrap: wrap; }
      .ck-bar p { flex-basis: 100%; }
    }
  `;

  const bar = document.createElement("section");
  bar.className = "ck-bar";
  bar.setAttribute("aria-label", t.label);
  const text = document.createElement("p");
  text.append(`${t.text} `);
  const more = document.createElement("a");
  more.href = "/privatliv";
  more.textContent = t.more;
  // Sproget i ét ord: det andet sprogs navn, skrevet på det sprog. Et tryk
  // gemmer valget der hvor head-scriptet læser det, og genindlæser.
  const other = document.createElement("a");
  other.href = "#";
  other.textContent = t.other;
  other.lang = lang === "da" ? "en" : "da";
  other.addEventListener("click", (event) => {
    event.preventDefault();
    try {
      localStorage.setItem("boligher-lang", other.lang);
    } catch {
      /* privat tilstand */
    }
    location.reload();
  });
  text.append(more, " · ", other);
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
  bar.append(text, btns);

  // Plads til bjælken under sidens sidste indhold, så den aldrig dækker det.
  // En tom blok frem for body's padding: forsiden har sin egen bundpolstring
  // til filterbjælken, og en inline-værdi ville overskrive den.
  const spacer = document.createElement("div");
  spacer.setAttribute("aria-hidden", "true");

  // På telefonen sidder forsidens filterbjælke fast i bunden. Bjælken lægger
  // sig oven på den i stedet for at dække den, og følger dens højde.
  function seat() {
    const fixedBar = [...document.querySelectorAll(".filterbar")].find(
      (node) => getComputedStyle(node).position === "fixed" && node.offsetHeight > 0,
    );
    const above = fixedBar ? fixedBar.offsetHeight : 0;
    bar.style.setProperty("--ck-above", `${above}px`);
    bar.classList.toggle("ck-stacked", above > 0);
    spacer.style.height = `${bar.offsetHeight}px`;
  }

  function answer(value) {
    setConsent(value);
    bar.remove();
    spacer.remove();
    removeEventListener("resize", seat);
  }
  no.addEventListener("click", () => answer("no"));
  yes.addEventListener("click", () => answer("yes"));

  const show = () => {
    document.head.append(style);
    document.body.append(spacer, bar);
    seat();
    // Counted against the answers on /admin/adfaerd: how often the question
    // stood and nobody answered it. No numbers ride along — there is no yes.
    track("consent_shown");
    addEventListener("resize", seat);
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", show, { once: true });
  } else {
    show();
  }
}
