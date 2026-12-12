/**
 * The toolbar bell, checked against the real page. Nothing in this repo can
 * reach it otherwise: pressBell() is five branches of DOM wiring in the inline
 * module of `public/index.html`, and the thing worth asserting is what the bar
 * looks like and what the server ends up holding — the same reason
 * `scripts/copies.ts` exists for the SQL a unit test cannot see.
 *
 * It needs a browser, which is why it is not a dependency of this repo: it
 * drives the Chrome already on the machine through playwright-core, installed
 * anywhere OUTSIDE the tree. Set it up once, against a throwaway database:
 *
 *   createdb boligher_bell
 *   export DATABASE_URL="postgresql://$USER@localhost:5432/boligher_bell"
 *   bun run seed && bun run scripts/fixtures.ts
 *   bun run scripts/devuser.ts            # prints the session cookie
 *   SESSION_SECRET=devsecret… PORT=4173 bun src/web/server.ts &
 *
 *   mkdir -p /tmp/pw && cd /tmp/pw && npm install playwright-core
 *   NODE_PATH=/tmp/pw/node_modules BELL_COOKIE=<the cookie> \
 *     node <repo>/scripts/klokke.mjs
 *
 * It creates one gemt søgning and leaves it there, so a second run wants a
 * fresh database — the first assertion says so rather than failing obscurely.
 */
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const BASE = process.env.BELL_BASE ?? "http://localhost:4173";
const COOKIE = process.env.BELL_COOKIE;
assert.ok(COOKIE, "BELL_COOKIE must hold the devuser session cookie value");

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext();
await context.addCookies([{
  name: "boligher_session", value: COOKIE, domain: "localhost", path: "/",
}]);
// The cookie banner is a <dialog> over the toolbar, and it would eat every
// press below. Consent is what a returning reader already carries.
await context.addInitScript(() => {
  try { localStorage.setItem("boligher-cookies-ck2", "1"); } catch {}
});
const page = await context.newPage();

const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

const bell = () => page.locator("#agentBell");
const agents = async () =>
  (await (await context.request.get(`${BASE}/api/agents`)).json()).agents ?? [];

assert.equal((await agents()).length, 0, "start from an account with no gemte søgninger");

await page.goto(`${BASE}/`, { waitUntil: "networkidle" });

// 1. The control is in the bar, after the two that were already there.
const ids = await page.locator(".filterbar > button, .filterbar > .fb-q").evaluateAll(
  (nodes) => nodes.map((n) => n.id || n.dataset.group),
);
assert.deepEqual(ids, ["q", "filterToggle", "agentSave", "agentBell"], `toolbar order: ${ids}`);
assert.equal(await bell().getAttribute("aria-label"), "Få mail om denne søgning");
assert.equal(await bell().getAttribute("data-on"), null, "unlit before anything is saved");
assert.equal(await bell().locator("svg").count(), 1, "syncBell replaced the inlined shape, once");

// 2. Nothing filtered is not a refusal: the press opens the Filtre menu.
await bell().click();
await page.locator("#sheet").waitFor({ state: "visible" });
assert.equal(await page.locator("#sheetTitle").textContent(), "Filtre");
assert.equal((await agents()).length, 0, "an unfiltered press must not save anything");
await page.keyboard.press("Escape");
await page.locator("#sheet").waitFor({ state: "hidden" });

// 3. Filter, then one press: saved, lit, and a receipt in the live region.
await page.goto(`${BASE}/?neighborhood=N%C3%B8rrebro`, { waitUntil: "networkidle" });
assert.equal(await bell().getAttribute("data-on"), null);
await bell().click();
await page.waitForFunction(() => document.querySelector("#agentBell")?.hasAttribute("data-on"));
assert.equal(await bell().getAttribute("aria-label"), "Stop mail om denne søgning");
assert.equal(await page.locator("#savedBadge").textContent(), "1");
assert.match(await page.locator("#summary").textContent(), /^Søgningen er gemt\. Du får mail/);

const saved = await agents();
assert.equal(saved.length, 1, "exactly one søgning stored");
assert.equal(saved[0].active, true, "stored with mail on");
assert.equal(saved[0].query, "neighborhood=N%C3%B8rrebro", `stored query: ${saved[0].query}`);

// 4. A second press is the mail switch, not a second save.
await bell().click();
await page.waitForFunction(() => !document.querySelector("#agentBell")?.hasAttribute("data-on"));
assert.equal(await bell().getAttribute("aria-label"), "Få mail om denne søgning");
let after = await agents();
assert.equal(after.length, 1, "the toggle must not create a duplicate");
assert.equal(after[0].active, false, "mail off");

// 5. And back on — the unlit bell means the same thing in both its states.
await bell().click();
await page.waitForFunction(() => document.querySelector("#agentBell")?.hasAttribute("data-on"));
after = await agents();
assert.equal(after.length, 1);
assert.equal(after[0].active, true, "mail on again");

// 6. The bell follows the filters: it is about what is on screen, not about
//    the account having a søgning somewhere.
await page.goto(`${BASE}/?neighborhood=Valby`, { waitUntil: "networkidle" });
assert.equal(await bell().getAttribute("data-on"), null, "a different søgning is not this one");
await page.goto(`${BASE}/?neighborhood=N%C3%B8rrebro`, { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector("#agentBell")?.hasAttribute("data-on"));

assert.deepEqual(errors, [], "no page errors");
await browser.close();
console.log("klokke: 6 checks passed");
