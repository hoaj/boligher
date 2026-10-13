/* Behaviour log — what a visit does, never who. The rules for what the server
   keeps are in src/events.ts; the design is the canvas page "Adfærd".

   VIEW_ID lives in this page's memory and nowhere else, so it links this
   page's own events (a search and the card tapped after it) and nothing
   across pages: no cookie, no localStorage, no sessionStorage. That is the
   promise /privatliv makes, and the reason a step on another page can only be
   counted beside this one, never joined to it.

   One shared file rather than a copy per page, the same trade cookies.js made:
   every public page loads it with a <script>, and a page that logs more than
   its view imports `track` from the SAME url — a module is evaluated once per
   url, so the view is sent once. Bump ?v= on every page when this changes. */

const VIEW_ID = crypto.randomUUID().replaceAll("-", "").slice(0, 16);

/** The page key the server accepts — the same map as pageOf() in src/events.ts. */
function pageKey(path) {
  if (path === "/" || path === "") return "forside";
  const head = path.split("/")[1] ?? "";
  if (["vaerelser", "lejligheder", "lejemaal"].includes(head)) return "lejemaal";
  return head;
}
const PAGE = pageKey(location.pathname);

/** Never throws, never waits: statistics must not cost the page anything. */
export function track(n, d) {
  try {
    const body = { n, p: PAGE, v: VIEW_ID, ...(d ? { d } : {}) };
    // Where the visit came from rides only on the view. The server keeps the
    // host, or for a step inside the site the page it came from — never the
    // address. ?fra=mail is the agent digest's own tag.
    if (n === "view") Object.assign(body, { r: document.referrer, f: new URLSearchParams(location.search).get("fra") });
    // sendBeacon outlives the navigation a tap starts, which is why an "open"
    // logged on the way out of the page still arrives.
    navigator.sendBeacon?.("/api/e", new Blob([JSON.stringify(body)], { type: "application/json" }));
  } catch {
    /* nothing to do */
  }
}

track("view");
