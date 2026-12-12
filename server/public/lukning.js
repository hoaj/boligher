/**
 * The notice that boligher stays open, and a box for ideas on making it better
 * and better known. It replaced the notice that the site might close
 * (2026-11-29) on 2026-12-06.
 * Drawn on the canvas page "Lukning"; the messages land on /admin/adfaerd.
 *
 * One shared file with its own dictionary, for the reason cookies.js is one:
 * nine pages must not come to say different things about whether the site
 * closes. To take it down, remove the script tag from every page.
 *
 * It shows once: closing it or sending a message keeps it away for good. A new
 * KEY, so those who answered the closing notice see the answer too. A dialog
 * and not a bar on purpose: the site's future is the one thing a visitor
 * should not be able to miss.
 */
const KEY = "boligher-fortsaetter";
const MAX = 2000;

const T = {
  da: {
    title: "boligher forbliver åben",
    body: "Tak for jeres gode ideer til at hjælpe med at holde siden i gang og jeres positive feedback. Jeg har besluttet at holde siden åben, og nu går jeg i gang med at fortælle flere om den. Har du en idé til, hvad der kan gøre boligher bedre, eller hvor flere boligsøgende kan høre om den, så skriv det her.",
    label: "Din besked",
    hint: "Beskeden er anonym. Skriv kun kontaktoplysninger, hvis du vil have svar.",
    later: "Ikke nu",
    send: "Send besked",
    sending: "Sender …",
    empty: "Skriv en besked først",
    failed: "Beskeden blev ikke sendt. Prøv igen om lidt",
    busy: "Der er kommet mange beskeder lige nu. Prøv igen om en time",
    thanksTitle: "Tak for din besked",
    thanks: "Den er sendt, og jeg læser den.",
    close: "Luk vinduet",
    other: "English",
  },
  en: {
    title: "boligher stays open",
    body: "Thank you for your good ideas on helping to keep the site going and for your positive feedback. I have decided to keep the site open, and now I am starting to tell more people about it. If you have an idea for what would make boligher better, or where more people looking for a home could hear about it, write it here.",
    label: "Your message",
    hint: "The message is anonymous. Only include contact details if you want a reply.",
    later: "Not now",
    send: "Send message",
    sending: "Sending …",
    empty: "Write a message first",
    failed: "The message was not sent. Try again in a moment",
    busy: "A lot of messages have come in just now. Try again in an hour",
    thanksTitle: "Thank you for your message",
    thanks: "It has been sent, and I will read it.",
    close: "Close the window",
    other: "Dansk",
  },
};

/** Private mode throws on localStorage; the notice then returns on every page. */
function stored() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
function remember(value) {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* nothing to do */
  }
}

function open() {
  let lang = document.documentElement.lang === "en" ? "en" : "da";
  let state = "form"; // "form" | "sending" | "sent"
  let errorKey = null;

  const style = document.createElement("style");
  style.textContent = `
    dialog.lk {
      padding: 0; width: min(460px, calc(100vw - 32px));
      border: 1px solid var(--line-strong); border-radius: var(--radius);
      background: var(--panel); color: var(--ink); box-shadow: var(--shadow);
    }
    dialog.lk::backdrop { background: rgba(20, 24, 20, 0.45); }
    .lk-form { display: grid; gap: 10px; margin: 0; padding: 20px; }
    .lk-head { display: flex; align-items: baseline; gap: 16px; }
    .lk h2 { flex: 1 1 auto; margin: 0; font-size: var(--fs-sheet); line-height: 1.35; font-weight: 600; outline: none; }
    .lk p { margin: 0; color: var(--muted); font-size: var(--fs-body); line-height: 1.55; }
    /* /grupper styles bare button and label; every box here is ours. */
    .lk button { align-self: auto; min-width: 0; min-height: 0; }
    .lk .lk-lang {
      flex: none; padding: 4px 0; border: 0; background: none; cursor: pointer;
      color: var(--accent); font: inherit; font-size: var(--fs-meta); text-decoration: underline;
    }
    .lk label { margin-top: 4px; color: var(--ink); font-size: var(--fs-meta); font-weight: 600; }
    .lk textarea {
      display: block; width: 100%; min-height: 108px; padding: 10px 12px; resize: vertical;
      border: 1px solid var(--line-strong); border-radius: var(--radius-sm);
      background: var(--panel); color: var(--ink); font: inherit; font-size: var(--fs-field); line-height: 1.45;
    }
    .lk .lk-hint { font-size: var(--fs-meta); color: var(--faint); }
    .lk .lk-error { font-size: var(--fs-meta); color: var(--danger); }
    .lk .lk-error:empty { display: none; }
    .lk-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 4px; }
    .lk .lk-btn {
      min-height: 44px; padding: 0 18px; cursor: pointer;
      border: 1px solid var(--line-strong); border-radius: var(--radius-pill);
      background: var(--panel); color: var(--ink); font: inherit; font-weight: 600;
    }
    .lk .lk-btn.primary { border-color: var(--accent); background: var(--accent); color: var(--panel); }
    .lk .lk-btn[aria-disabled="true"] { opacity: 0.6; cursor: default; }
    .lk [hidden] { display: none; }
  `;

  const make = (tag, props = {}) => Object.assign(document.createElement(tag), props);
  const dialog = make("dialog", { className: "lk" });
  dialog.setAttribute("aria-labelledby", "lk-title");
  dialog.setAttribute("aria-describedby", "lk-body");
  const form = make("form", { className: "lk-form", noValidate: true });
  const head = make("div", { className: "lk-head" });
  // Focus lands on the heading, not the field: a phone would raise its keyboard
  // over the sentence the visitor has not read yet.
  const title = make("h2", { id: "lk-title", tabIndex: -1, autofocus: true });
  const langButton = make("button", { type: "button", className: "lk-lang" });
  head.append(title, langButton);
  const body = make("p", { id: "lk-body" });
  const label = make("label", { htmlFor: "lk-text" });
  const field = make("textarea", { id: "lk-text", maxLength: MAX });
  field.setAttribute("aria-describedby", "lk-hint lk-error");
  const hint = make("p", { id: "lk-hint", className: "lk-hint" });
  const error = make("p", { id: "lk-error", className: "lk-error" });
  error.setAttribute("role", "alert");
  const actions = make("div", { className: "lk-actions" });
  const later = make("button", { type: "button", className: "lk-btn" });
  const send = make("button", { type: "submit", className: "lk-btn primary" });
  actions.append(later, send);
  form.append(head, body, label, field, hint, error, actions);
  dialog.append(form);

  function paint() {
    const t = T[lang];
    const sent = state === "sent";
    dialog.lang = lang;
    title.textContent = sent ? t.thanksTitle : t.title;
    body.textContent = sent ? t.thanks : t.body;
    label.textContent = t.label;
    hint.textContent = t.hint;
    error.textContent = errorKey ? t[errorKey] : "";
    field.setAttribute("aria-invalid", String(errorKey === "empty"));
    later.textContent = sent ? t.close : t.later;
    send.textContent = state === "sending" ? t.sending : t.send;
    // aria-disabled, not disabled: disabling the focused button drops focus to
    // the page, and a failed send would leave a keyboard user outside the dialog.
    for (const node of [send, later]) node.setAttribute("aria-disabled", String(state === "sending"));
    langButton.textContent = t.other;
    langButton.lang = lang === "da" ? "en" : "da";
    for (const node of [label, field, hint, send]) node.hidden = sent;
  }

  // Only the dialog's words change, with no reload: a half-written message
  // must survive it.
  langButton.addEventListener("click", () => {
    lang = lang === "da" ? "en" : "da";
    paint();
  });
  // While a message is on its way nothing closes the dialog, or a failed send
  // would go unseen. With something written only "Ikke nu" does, so a stray tap
  // or Escape cannot throw the words away.
  later.addEventListener("click", () => {
    if (state !== "sending") dialog.close();
  });
  const mayDismiss = () => state === "sent" || (state === "form" && !field.value.trim());
  // A click whose target is the dialog itself hit the backdrop.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && mayDismiss()) dialog.close();
  });
  // Both: Chrome lets a second Escape past a cancelled "cancel", and Android's
  // back gesture sends no keydown.
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !mayDismiss()) event.preventDefault();
  });
  dialog.addEventListener("cancel", (event) => {
    if (!mayDismiss()) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    // Never downgrade a sent message to a snooze. Read rather than remembered,
    // so an answer given in another tab counts too.
    if (!stored()?.sent) remember({ at: Date.now() });
    dialog.remove();
    style.remove();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = field.value.trim();
    if (state !== "form") return;
    if (!text) {
      errorKey = "empty";
      paint();
      field.focus();
      return;
    }
    state = "sending";
    errorKey = null;
    paint();
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, lang }),
        // Nothing closes the dialog meanwhile, so a hung request must end.
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        state = "sent";
        remember({ at: Date.now(), sent: true });
      } else {
        state = "form";
        errorKey = response.status === 429 ? "busy" : "failed";
      }
    } catch {
      state = "form";
      errorKey = "failed";
    }
    paint();
    if (state === "sent") title.focus();
  });

  paint();
  document.head.append(style);
  document.body.append(dialog);
  dialog.showModal();
}

// A module script is deferred, so the body is always there by now.
if (!stored()) open();
