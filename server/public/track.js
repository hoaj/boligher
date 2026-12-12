/* Behaviour log — what a visit does. The rules for what the server keeps are
   in src/events.ts; the design is the canvas pages "Adfærd" and "Samtykke".

   Two modes, and the visitor picks (option B, decided 2026-10-14):

   - No answer yet, or "nej": nothing is stored on the device. VIEW_ID lives
     in this page's memory only, so it links this page's own events and
     nothing across pages — the old option A, unchanged.
   - "ja": two random numbers in localStorage. A VISITOR number for twelve
     months, so unique visitors can be counted, and a VISIT number that rolls
     over after thirty minutes without activity, so a search, a listing and a
     Facebook press can be read as one visit. Neither names anyone.

   This file owns the consent state; cookies.js asks the question and
   /privatliv changes the answer, both through setConsent(). Every public page
   loads it, and a page that logs more imports `track` from the SAME ?v= url —
   a module is evaluated once per url, so the view is sent once. Bump ?v= on
   every page (and in cookies.js) when this changes. */

const VIEW_ID = crypto.randomUUID().replaceAll("-", "").slice(0, 16);

const CONSENT_KEY = "boligher-consent";
const VISITOR_KEY = "boligher-visitor";
const VISIT_KEY = "boligher-visit";
const VISITOR_DAYS = 365;
const VISIT_IDLE_MS = 30 * 60_000;

const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 24);

// Private mode throws on localStorage; that reads as "no answer", which keeps
// the page in option A — the right one of the two mistakes.
function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* nothing to do */
  }
}

/** "yes", "no", or null for a visitor who has not answered. */
export function consent() {
  const stored = read(CONSENT_KEY);
  return stored?.v === "yes" || stored?.v === "no" ? stored.v : null;
}

/** The two numbers, only under a yes; created or rolled over as needed. */
function ids() {
  if (consent() !== "yes") return null;
  const now = Date.now();
  let visitor = read(VISITOR_KEY);
  if (!visitor?.id || now > visitor.exp) {
    visitor = { id: newId(), exp: now + VISITOR_DAYS * 86_400_000 };
    write(VISITOR_KEY, visitor);
  }
  let visit = read(VISIT_KEY);
  if (!visit?.id || now - visit.last > VISIT_IDLE_MS) visit = { id: newId(), last: now };
  visit.last = now;
  write(VISIT_KEY, visit);
  return { u: visitor.id, s: visit.id };
}

/** The visit number for a link the server logs itself (the Facebook press). */
export function visitParam() {
  const current = ids();
  return current ? `?b=${current.s}` : "";
}

const PAGE = (() => {
  const path = location.pathname;
  if (path === "/" || path === "") return "forside";
  const head = path.split("/")[1] ?? "";
  if (["vaerelser", "lejligheder", "lejemaal"].includes(head)) return "lejemaal";
  return head;
})();

/** Never throws, never waits: statistics must not cost the page anything. */
export function track(n, d) {
  try {
    const body = { n, p: PAGE, v: VIEW_ID, ...(d ? { d } : {}), ...(ids() ?? {}) };
    if (n === "view") Object.assign(body, { r: document.referrer, f: new URLSearchParams(location.search).get("fra") });
    navigator.sendBeacon?.("/api/e", new Blob([JSON.stringify(body)], { type: "application/json" }));
  } catch {
    /* nothing to do */
  }
}

/**
 * Record the visitor's answer. A yes is sent with this page's VIEW_ID, so the
 * server can give the rows this page already logged — before anyone had said
 * yes — their visit number; the first page of a first visit is the one that
 * matters most for a funnel. A no forgets both numbers on the spot.
 */
export function setConsent(answer) {
  write(CONSENT_KEY, { v: answer, at: new Date().toISOString().slice(0, 10) });
  if (answer !== "yes") {
    write(VISITOR_KEY, null);
    write(VISIT_KEY, null);
  }
  track("consent", { ans: answer });
  // /privatliv shows the answer; the question can be answered on that very page.
  dispatchEvent(new CustomEvent("boligher-consent"));
}

track("view");
