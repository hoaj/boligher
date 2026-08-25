/**
 * Cookie- og lagringsbeskeden, vist én gang.
 *
 * Den er en BESKED, ikke et samtykke, og det er med vilje. En besøgende der
 * ikke logger ind får ingen cookies overhovedet: sessionscookien sættes først
 * når nogen faktisk logger ind, og state-cookien lever ti minutter inde i selve
 * login-forløbet. Begge er nødvendige for noget brugeren selv har bedt om, og
 * det er præcis den undtagelse cookiebekendtgørelsen har. Der er ingen
 * analyse, ingen tredjeparter og ingen sporing, og CSP'en i src/web/server.ts
 * gør det umuligt at tilføje uden en serverændring.
 *
 * Derfor er der ingen "afvis"-knap. Vi kan ikke honorere den: uden
 * sessionscookien kan man ikke være logget ind, og der er intet andet at slå
 * fra. En knap der lader som om valget findes, er værre end ingen knap.
 *
 * Den ene fælles fil frem for en kopi i hver side er et bevidst brud med
 * resten af frontenden, hvor hver side bærer sin egen ordbog. Grunden er at
 * teksten her er juridisk: seks kopier er seks steder den kan komme til at
 * sige noget forskelligt om hvad vi gemmer. Én fil, ét sted at rette.
 *
 * <dialog> frem for en håndbygget overlay: platformen giver baggrundstoning,
 * Escape, fokusfælde og top-laget gratis.
 */
const STORE = "boligher-cookies";

// En browser i privat tilstand kaster på localStorage. Så vises beskeden igen
// næste gang, hvilket er den rigtige af de to fejl at lave.
const seen = (() => {
  try {
    return localStorage.getItem(STORE) === "1";
  } catch {
    return false;
  }
})();

if (!seen) {
  const T = {
    da: {
      head: "Cookies og lokal lagring",
      body:
        "Du kan bruge hele siden uden at logge ind, og så sætter vi ingen cookies. " +
        "Logger du ind, sætter vi to: én der holder dig logget ind, og én der beskytter selve login-forløbet. " +
        "Din browser husker desuden dit tema, dit sprog og de filtre du sidst brugte. " +
        "Det bliver i din browser og sendes aldrig til os. Vi sporer dig ikke, og der er ingen annoncer.",
      ok: "OK",
      more: "Læs privatlivspolitikken",
    },
    en: {
      head: "Cookies and local storage",
      body:
        "You can use the whole site without signing in, and then we set no cookies. " +
        "If you sign in we set two: one that keeps you signed in, and one that protects the sign-in itself. " +
        "Your browser also remembers your theme, your language and the filters you last used. " +
        "That stays in your browser and is never sent to us. We do not track you, and there are no ads.",
      ok: "OK",
      more: "Read the privacy policy",
    },
  };
  const t = T[document.documentElement.lang === "en" ? "en" : "da"];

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
    /* Samme toning som arket og de gemte søgninger. */
    .ck-dialog::backdrop { background: rgba(20, 24, 21, 0.42); }
    .ck-in { padding: 20px; }
    .ck-in h2 { margin: 0 0 8px; font-size: 17px; line-height: 1.3; }
    .ck-in p { margin: 0 0 16px; font-size: 14px; line-height: 1.55; color: var(--muted, #5b5f5c); }
    .ck-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .ck-row a { color: var(--accent, #2e6b4f); font-size: 14px; }
    .ck-ok {
      flex: none; min-height: 40px; padding: 0 20px;
      border: 0; border-radius: 999px;
      background: var(--accent, #2e6b4f); color: #fff;
      font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
    }
    @media (max-width: 420px) {
      .ck-row { flex-direction: column-reverse; align-items: stretch; }
      .ck-ok { width: 100%; }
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
  const row = document.createElement("div");
  row.className = "ck-row";
  const more = document.createElement("a");
  more.href = "/privatliv";
  more.textContent = t.more;
  const ok = document.createElement("button");
  ok.type = "button";
  ok.className = "ck-ok";
  ok.textContent = t.ok;
  row.append(more, ok);
  box.append(head, body, row);
  dialog.append(box);

  ok.addEventListener("click", () => dialog.close());
  // Escape lukker den også, og det tæller som set: ellers møder folk den samme
  // besked ved hvert sideskift. Derfor sidder huskningen på close og ikke på
  // knappen.
  dialog.addEventListener("close", () => {
    try {
      localStorage.setItem(STORE, "1");
    } catch {
      /* privat tilstand: beskeden kommer igen, og det er den rigtige fejl at lave */
    }
  });

  const show = () => {
    document.head.append(style);
    document.body.append(dialog);
    dialog.showModal();
    ok.focus();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", show, { once: true });
  } else {
    show();
  }
}
