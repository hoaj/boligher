// The site this CLI skill wraps: AKF's public list of available homes (akf.as/boliglejemaal), read signed out.
// The list page's grid reads its homes through WordPress's admin-ajax.php, which robots.txt allows.
import { defineSite, type Auth } from "./runtime/site";

const WRITES = "Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list";

export default defineSite({
  plugin: "boligher",
  skill: "akf",
  repo: "hoaj/boligher",
  version: "0.1.2",
  generatedWith: "0.35.1",
  origin: "https://akf.as",
  auth: "none" as Auth,
  needsChrome: false,
  // Whether the plugin repo's daily drift check (.github/workflows/drift-check.yml) runs this skill's read-only `check`.
  dailyCheck: true,
  readOnlyRequests: [],
  // The list's two reads are POSTs to /wp-admin/admin-ajax.php, so POST is forbidden everywhere else
  // WordPress takes writes. The application form also posts to admin-ajax.php, told apart only by a
  // body field, which a never rule cannot name: no Operation here sends that action.
  never: [
    { method: "POST", path: "/wp-json/*", why: WRITES },
    { method: "POST", path: "/wp-admin/admin-post.php", why: WRITES },
    { method: "POST", path: "/wp-login.php", why: WRITES },
    { method: "POST", path: "/wp-comments-post.php", why: WRITES },
    { method: "POST", path: "/xmlrpc.php", why: WRITES },
    { method: "PUT", path: "/*", why: WRITES },
    { method: "PATCH", path: "/*", why: WRITES },
    { method: "DELETE", path: "/*", why: WRITES },
  ],
  accounts: async () => [],
});
