// The site this CLI skill wraps: Lets Stay's public list of available homes, read signed out.
import { defineSite, type Auth } from "./runtime/site";

const WRITES = "Signing in, applying for a home, booking a viewing, saving a favourite or a search agent, sending a contact form or changing anything on letsstay.dk: the skill only reads the public list";

export default defineSite({
  plugin: "boligher",
  skill: "letsstay",
  repo: "hoaj/boligher",
  version: "0.1.2",
  generatedWith: "0.35.1",
  origin: "https://letsstay.dk",
  auth: "none" as Auth,
  needsChrome: false,
  // Whether the plugin repo's daily drift check (.github/workflows/drift-check.yml) runs this skill's read-only `check`.
  dailyCheck: true,
  readOnlyRequests: [],
  never: [
    { method: "POST", path: "/*", why: WRITES },
    { method: "PUT", path: "/*", why: WRITES },
    { method: "PATCH", path: "/*", why: WRITES },
    { method: "DELETE", path: "/*", why: WRITES },
  ],
  accounts: async () => [],
});
