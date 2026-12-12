// The site this CLI skill wraps: Heimstaden's public list of available homes, read signed out.
import { defineSite, type Auth } from "./runtime/site";

const WRITES = "Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on heimstaden.dk: the skill only reads the public list";

export default defineSite({
  plugin: "boligher",
  skill: "heimstaden",
  repo: "hoaj/boligher",
  version: "0.1.1",
  generatedWith: "0.35.1",
  origin: "https://www.heimstaden.dk",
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
