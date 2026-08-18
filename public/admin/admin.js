/* Shared shell for the /admin/ pages: header + nav, the key gate, the fetch
   helper and the chart primitives. Pages import this module and stay thin.
   Bump the ?v= where pages import it when this changes (Cloudflare edge). */

const KEY_STORE = "boligher-admin-key";

export const PAGES = [
  ["forbrug", "Forbrug"],
  ["indhentning", "Scraping jobs"],
  ["grupper", "Grupper"],
  ["moderation", "Moderation"],
];

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "text") node.textContent = v;
    else if (k === "class") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) node.append(child);
  return node;
}

export const $ = (sel) => document.querySelector(sel);

export const dayFmt = new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short" });
export const timeFmt = new Intl.DateTimeFormat("da-DK", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});
export const clockFmt = new Intl.DateTimeFormat("da-DK", { hour: "2-digit", minute: "2-digit" });

/* ---------- money, shared with the forbrug meters ---------- */

const CUR_STORE = "boligher-currency";

/** DKK is the default view once a rate exists; the choice follows the user
    across the admin pages via localStorage. */
export function moneyFormatter(usdToDkk) {
  const preferred = localStorage.getItem(CUR_STORE) === "usd" ? "usd" : "dkk";
  const currency = usdToDkk ? preferred : "usd";
  const factor = currency === "dkk" ? usdToDkk : 1;
  const unit = currency === "dkk" ? "kr." : "$";
  return {
    currency,
    factor,
    unit,
    fmt: (usd) =>
      `${(Number(usd) * factor).toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}`,
  };
}

export function setCurrencyPreference(currency) {
  localStorage.setItem(CUR_STORE, currency);
}

/* ---------- page shell ---------- */

/* The mark and the name, one link, same markup as the public pages carry: a
   house whose dot is the "her" in the name, in the same green the two
   syllables take. Static markup, so innerHTML — el() cannot build SVG, whose
   className is read-only. */
function wordmark() {
  const link = el("a", { class: "wordmark", href: "/" });
  link.innerHTML =
    '<svg class="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">' +
    '<path d="M16 3.5 4.5 12.4v14.3a1.8 1.8 0 0 0 1.8 1.8h19.4a1.8 1.8 0 0 0 1.8-1.8V12.4Z"' +
    ' stroke="var(--accent)" stroke-width="2.3" stroke-linejoin="round"/>' +
    '<circle cx="16" cy="17.6" r="3.2" fill="var(--accent)"/>' +
    '</svg><span class="wm-text"><i>bo</i>lig<i>her</i></span>';
  return link;
}

/**
 * Builds the header and the key gate, resolves the admin key (a ?key= in the
 * URL is stored and scrubbed), and calls onLoad(api) once the key is present —
 * again after every gate submit. `api` fetches with the key and flips back to
 * the gate on a 403.
 */
export function adminPage({ current, onLoad }) {
  {
    const url = new URL(location.href);
    const fromUrl = url.searchParams.get("key");
    if (fromUrl) {
      localStorage.setItem(KEY_STORE, fromUrl);
      history.replaceState(null, "", url.pathname);
    }
  }
  let adminKey = localStorage.getItem(KEY_STORE) ?? "";

  // The h1 is for screen readers only: a visible title between the wordmark
  // and the nav made the tabs shift sideways on every page switch, because
  // each page name has a different width. The highlighted tab is the visible
  // page identity.
  document.body.prepend(
    el("header", { class: "site-header" }, [
      wordmark(),
      el("h1", { class: "sr-only", text: PAGES.find(([p]) => p === current)?.[1] ?? current }),
      el("nav", { class: "adminnav", "aria-label": "Admin" },
        PAGES.map(([page, label]) =>
          el("a", {
            href: `/admin/${page}`,
            text: label,
            "data-label": label,
            ...(page === current ? { "aria-current": "page" } : {}),
          }))),
    ]),
  );

  const main = $("main");
  const gate = el("section", { id: "gate", class: "panel", hidden: "" }, [
    el("h2", { text: "Adgangsnøgle" }),
    el("p", { text: "Admin-siderne kræver nøglen BOLIGHER_ADMIN_KEY fra miljøet." }),
    el("form", { id: "gate-form" }, [
      el("input", { id: "gate-key", type: "password", autocomplete: "current-password", "aria-label": "Adgangsnøgle" }),
      el("button", { class: "btn btn-primary", type: "submit", text: "Lås op" }),
    ]),
    el("span", { id: "gate-error", class: "warntext" }),
  ]);
  main.prepend(gate);
  document.body.append(el("div", { id: "tooltip", hidden: "" }));

  const board = $("#board");

  function showGate(message) {
    gate.hidden = false;
    board.hidden = true;
    $("#gate-error").textContent = message;
    $("#gate-key").focus();
  }

  const api = async (path, options = {}) => {
    const response = await fetch(path, { ...options, headers: { "x-admin-key": adminKey } });
    const body = await response.json().catch(() => ({}));
    if (response.status === 403) {
      showGate(adminKey ? body.error ?? "Adgangsnøglen er forkert" : "");
      return null;
    }
    if (!response.ok) throw new Error(body.error ?? `Serveren svarede ${response.status}`);
    return body;
  };

  async function load() {
    try {
      const done = await onLoad(api);
      if (done !== false) {
        gate.hidden = true;
        board.hidden = false;
      }
    } catch (error) {
      showGate(String(error.message ?? error));
    }
  }

  $("#gate-form").addEventListener("submit", (event) => {
    event.preventDefault();
    adminKey = $("#gate-key").value.trim();
    localStorage.setItem(KEY_STORE, adminKey);
    load();
  });

  if (adminKey) load();
  else showGate("");

  return { api, reload: load };
}

/* ---------- chart primitives ---------- */

const SVG = "http://www.w3.org/2000/svg";

export function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** Rounded top corners only — the data end; the baseline stays square. */
export function topRoundedPath(x, y, w, h, r) {
  const rr = Math.min(r, h, w / 2);
  return (
    `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} ` +
    `H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`
  );
}

export const tooltip = {
  node: () => $("#tooltip"),
  show(event, content) {
    const t = this.node();
    t.textContent = "";
    t.append(content);
    t.hidden = false;
    this.move(event);
  },
  move(event) {
    const t = this.node();
    const pad = 14;
    const rect = t.getBoundingClientRect();
    let x = event.clientX + pad;
    if (x + rect.width > innerWidth - 8) x = event.clientX - rect.width - pad;
    const y = Math.max(8, Math.min(event.clientY - rect.height / 2, innerHeight - rect.height - 8));
    t.style.left = `${x}px`;
    t.style.top = `${y}px`;
  },
  hide() {
    this.node().hidden = true;
  },
};

/** Wire a segmented control: buttons carry data-value; onChange(value). */
export function segControl(root, onChange) {
  for (const button of root.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      for (const other of root.querySelectorAll("button")) {
        const on = other === button;
        other.classList.toggle("on", on);
        other.setAttribute("aria-pressed", String(on));
      }
      onChange(button.dataset.value);
    });
  }
}

/* ---------- period bar ---------- */

/** The preset choices, whole days ending today. */
export const PERIOD_PRESETS = [7, 14, 30, 90];

// A day on these pages is a Danish day — that is what the server buckets and
// bounds its periods by (parsePeriod), so the presets have to agree or one
// lights up on a window the answer does not cover. en-CA is YYYY-MM-DD.
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" });
export const dayKey = (date) => dayKeyFmt.format(date);
const today = () => dayKey(new Date());

/**
 * Fills a `.panel.filterbar` section with the shared period controls: the
 * preset buttons and free Fra/Til dates. onChange(from, to) fires on every
 * choice; the returned set({from, to}) syncs the controls to the period the
 * server actually answered with, so a preset only stays lit while it matches
 * the shown data exactly.
 */
export function periodBar(section, onChange) {
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Faste perioder" },
    PERIOD_PRESETS.map((days) =>
      el("button", { type: "button", "data-value": String(days), "aria-pressed": "false", text: `${days} dage` })));
  const fromInput = el("input", { type: "date" });
  const toInput = el("input", { type: "date" });
  section.append(
    el("h2", { text: "Periode" }),
    seg,
    el("label", {}, [document.createTextNode("Fra"), fromInput]),
    el("label", {}, [document.createTextNode("Til"), toInput]),
  );

  for (const button of seg.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      const to = today();
      const days = Number(button.dataset.value);
      const from = new Date(Date.parse(to) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
      onChange(from, to);
    });
  }
  const onInput = () => {
    if (fromInput.value && toInput.value) onChange(fromInput.value, toInput.value);
  };
  fromInput.addEventListener("change", onInput);
  toInput.addEventListener("change", onInput);

  return {
    set({ from, to }) {
      fromInput.value = from;
      toInput.value = to;
      const span = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      for (const button of seg.querySelectorAll("button")) {
        const on = to === today() && span === Number(button.dataset.value);
        button.classList.toggle("on", on);
        button.setAttribute("aria-pressed", String(on));
      }
    },
  };
}
