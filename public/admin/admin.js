/* Shared shell for the /admin/ pages: header + tabs, the key gate, the fetch
   helper, the icon set and the chart primitives. Pages import this module and
   stay thin. Bump the ?v= where pages import it when this changes (Cloudflare
   edge caches /admin/ assets the same way it caches CSS). */

const KEY_STORE = "boligher-admin-key";

/* Tab order is the operator's own reading order: what it cost, who is using
   it, what came in, which groups it came from, what still needs a human.
   Brugere sits second rather than in the pipeline run because it is not part
   of the pipeline — it is the other half of "is this worth running", and
   Adfærd follows it as the same question asked of visitors rather than
   accounts.
   `badge` marks the two tabs that carry a queue count — see setBadge below. */
export const PAGES = [
  { page: "forbrug", label: "Forbrug", icon: "money" },
  { page: "brugere", label: "Brugere", icon: "users" },
  { page: "adfaerd", label: "Adfærd", icon: "funnel" },
  { page: "indhentning", label: "Indhentning", icon: "download" },
  { page: "grupper", label: "Grupper", icon: "folder", badge: true },
  { page: "moderation", label: "Moderation", icon: "shield", badge: true },
];

/* One set: 24x24 box, stroke 1.9, round caps and joins, no fill, and
   stroke="currentColor" so every icon takes the theme and the colour of
   whatever it sits in. Shapes as [tag, attrs] so they are built through the
   SVG namespace rather than parsed from a string. */
const ICONS = {
  money: [
    ["circle", { cx: 12, cy: 12, r: 8.5 }],
    ["path", { d: "M14.5 9.2a3 3 0 0 0-2.6-1.2c-1.5 0-2.6.9-2.6 2s1 1.7 2.6 2 2.6.9 2.6 2-1.1 2-2.6 2a3 3 0 0 1-2.6-1.2" }],
    ["path", { d: "M12 6.4v11.2" }],
  ],
  users: [
    ["circle", { cx: 12, cy: 8, r: 3.6 }],
    ["path", { d: "M5 19.5c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5" }],
  ],
  download: [
    ["path", { d: "M12 3v12" }],
    ["path", { d: "m7 10 5 5 5-5" }],
    ["path", { d: "M4 21h16" }],
  ],
  folder: [
    ["path", { d: "M4 19V6.5A1.5 1.5 0 0 1 5.5 5H10l1.6 2H19a1 1 0 0 1 1 1v11" }],
    ["path", { d: "M4 19h16" }],
  ],
  shield: [
    ["path", { d: "M12 3.5 4.5 7.5v5c0 4.6 3.2 7.4 7.5 8.5 4.3-1.1 7.5-3.9 7.5-8.5v-5Z" }],
    ["path", { d: "M9.5 12.2 11.3 14l3.4-3.6" }],
  ],
  funnel: [["path", { d: "M4 5h16l-6 7.5V18l-4 2v-7.5Z" }]],
  refresh: [
    ["path", { d: "M20.5 12a8.5 8.5 0 1 1-2.5-6" }],
    ["path", { d: "M20.5 4v5h-5" }],
  ],
  external: [
    ["path", { d: "M11 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5" }],
    ["path", { d: "M14 4h6v6" }],
    ["path", { d: "m10.5 13.5 9-9" }],
  ],
  warning: [
    ["path", { d: "M10.3 4.3 2.5 18a1.6 1.6 0 0 0 1.4 2.4h16.2A1.6 1.6 0 0 0 21.5 18L13.7 4.3a1.6 1.6 0 0 0-2.8 0Z" }],
    ["path", { d: "M12 10v4" }],
    ["path", { d: "M12 17.2h.01" }],
  ],
  image: [
    ["rect", { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ["circle", { cx: 8.5, cy: 9.5, r: 1.8 }],
    ["path", { d: "m4 17 5-5 4.5 4.5L17 13l3 3" }],
  ],
};

/** An icon never carries meaning alone: every caller pairs it with a label, or
    gives the element around it an aria-label. */
export function icon(name) {
  const svg = svgEl("svg", {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.9",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
  });
  for (const [tag, attrs] of ICONS[name] ?? []) svg.append(svgEl(tag, attrs));
  return svg;
}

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

export const int = (n) => Number(n ?? 0).toLocaleString("da-DK");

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

/* The house from the public pages plus the panel's own name. Only the mark is
   the link, and it goes to forsiden the way it does on every public page. The
   name stays plain text: an anchor whose accessible name reads "Admin" and
   lands on the public front page is a mislabelled link, and the tabs beside it
   are all the navigation this chrome owes. The aria-label carries the name
   because the svg inside is aria-hidden, so without it the anchor would ship
   with no accessible name at all.
   Static markup, so innerHTML — el() cannot build SVG, whose className is
   read-only. */
function wordmark() {
  const brand = el("div", { class: "wordmark" });
  brand.innerHTML =
    '<a class="wm-home" href="/" aria-label="boligher forside">' +
    '<svg class="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">' +
    '<path d="M16 3.5 4.5 12.4v14.3a1.8 1.8 0 0 0 1.8 1.8h19.4a1.8 1.8 0 0 0 1.8-1.8V12.4Z"' +
    ' stroke="var(--accent)" stroke-width="2.3" stroke-linejoin="round"/>' +
    '<circle cx="16" cy="17.6" r="3.2" fill="var(--accent)"/>' +
    '</svg></a><span class="wm-text">Admin</span>';
  return brand;
}

/* Pages that own a queue count set their own badge from data they already
   hold, so it stays true the moment an approve or a reject lands. The rest are
   filled once from the two count endpoints — a tab is worth nothing as a
   reminder if it only counts on the page you are already standing on. */
const ownedBadges = new Set();

export function setBadge(page, count) {
  ownedBadges.add(page);
  paintBadge(page, count);
}

function paintBadge(page, count) {
  const node = document.querySelector(`.adminnav [data-badge="${page}"]`);
  if (node) node.textContent = count > 0 ? String(count) : "";
}

async function fillBadges(api) {
  if (!ownedBadges.has("moderation")) {
    const data = await api("/api/admin/moderation").catch(() => null);
    if (data && !ownedBadges.has("moderation")) paintBadge("moderation", data.pending.length);
  }
  if (!ownedBadges.has("grupper")) {
    const data = await api("/api/admin/forslag").catch(() => null);
    if (data && !ownedBadges.has("grupper")) {
      paintBadge("grupper", data.suggestions.filter((row) => row.status === "new").length);
    }
  }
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

  // Each page carries its own visible <h1> in its page head, which is why the
  // header holds none: a title between the mark and the tabs made the tabs
  // shift sideways on every page switch, each page name having its own width.
  document.body.prepend(
    el("header", { class: "site-header" }, [
      wordmark(),
      el("nav", { class: "adminnav", "aria-label": "Admin" },
        PAGES.map(({ page, label, icon: name, badge }) => {
          const tab = el("a", {
            href: `/admin/${page}`,
            ...(page === current ? { "aria-current": "page" } : {}),
          }, [icon(name), el("span", { class: "lbl", "data-label": label, text: label })]);
          if (badge) tab.append(el("span", { class: "tabbadge", "data-badge": page }));
          return tab;
        })),
      el("span", { class: "hdrnote", text: "Kun dansk · én operatør" }),
    ]),
  );

  const main = $("main");
  const gate = el("section", { id: "gate", class: "panel", hidden: "" }, [
    // h1, not h2: while the gate is up it is the whole page, and the page's own
    // heading sits inside the board it is hiding.
    el("div", { class: "panel-head" }, [el("h1", { text: "Adgangsnøgle" })]),
    el("div", { class: "panel-body" }, [
      el("p", { text: "Admin-siderne kræver nøglen BOLIGHER_ADMIN_KEY fra miljøet." }),
      el("form", { id: "gate-form" }, [
        el("input", { id: "gate-key", type: "password", autocomplete: "current-password", "aria-label": "Adgangsnøgle" }),
        el("button", { class: "btn btn-primary", type: "submit", text: "Lås op" }),
      ]),
      el("span", { id: "gate-error", class: "warntext" }),
    ]),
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
        fillBadges(api);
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

/** The preset choices, whole days ending today. 1 is "I dag". */
export const PERIOD_PRESETS = [1, 7, 14, 30, 90];

// A day on these pages is a Danish day — that is what the server buckets and
// bounds its periods by (parsePeriod), so the presets have to agree or one
// lights up on a window the answer does not cover. en-CA is YYYY-MM-DD.
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" });
export const dayKey = (date) => dayKeyFmt.format(date);
const today = () => dayKey(new Date());

/**
 * Fills a `.picks` row with the shared period controls: the preset pills and
 * two free dates. onChange(from, to) fires on every choice; the returned
 * set({from, to}) syncs the controls to the period the server actually
 * answered with, so a preset only stays lit while it matches the shown data.
 */
export function periodBar(section, onChange) {
  const seg = el("div", { class: "seg", role: "group", "aria-label": "Faste perioder" },
    PERIOD_PRESETS.map((days) =>
      el("button", { type: "button", "data-value": String(days), "aria-pressed": "false", text: days === 1 ? "I dag" : `${days} dage` })));
  const fromInput = el("input", { type: "date", "aria-label": "Fra dato" });
  const toInput = el("input", { type: "date", "aria-label": "Til dato" });
  section.append(seg, fromInput, el("span", { class: "dash", "aria-hidden": "true", text: "–" }), toInput);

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
