// The site this CLI skill wraps: Newsec's public list of rental homes, read signed out.
import { defineSite, type Auth } from "./runtime/site";

const WRITES = "Applying for a home, booking a viewing, joining a waiting list, sending a form or changing anything on bolig.newsec.dk: the skill only reads the public list";

export default defineSite({
  plugin: "boligher",
  skill: "newsec",
  repo: "hoaj/boligher",
  version: "0.1.0",
  generatedWith: "0.35.1",
  origin: "https://bolig.newsec.dk",
  auth: "none" as Auth,
  needsChrome: false,
  // Whether the plugin repo's daily drift check (.github/workflows/drift-check.yml) runs this skill's read-only `check`.
  dailyCheck: true,
  readOnlyRequests: [],
  // The list itself is a POST that only reads, so POST cannot be forbidden as a whole: these are the
  // site's own writes its pages send (the invoice access forms and the FAQ votes), plus every other method.
  never: [
    { method: "POST", path: "/api/invoices/*", why: "Asking for invoice access or sending an invoice token: the skill only reads the public list" },
    { method: "POST", path: "/api/faq/*", why: "Voting on a help answer: the skill only reads the public list" },
    { method: "PUT", path: "/*", why: WRITES },
    { method: "PATCH", path: "/*", why: WRITES },
    { method: "DELETE", path: "/*", why: WRITES },
  ],
  accounts: async () => [],
});
