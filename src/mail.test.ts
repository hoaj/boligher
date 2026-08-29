import { expect, test } from "bun:test";
import { mailPage } from "./mail";

/**
 * mailPage() is what every mail the site sends is built from, and its one
 * dangerous property is that it interpolates other people's words — a listing
 * title, a sender's name, a stranger's message — straight into HTML that a mail
 * client renders as happily as a browser does. Every field is escaped there
 * rather than at the six call sites, so this is where that is held down.
 */

const base = { lang: "da", subject: "Emne", lede: "Der skete noget." };

test("the shell is the same 600px column every mail wears", () => {
  const html = mailPage(base);
  expect(html).toContain('width="600"');
  expect(html).toContain('name="color-scheme" content="light"');
  // The wordmark, split so the two green syllables are literal in the source.
  expect(html).toContain(">bo</span>lig<span");
  expect(html).toContain("<title>Emne</title>");
});

test("every field is escaped, including the ones other people write", () => {
  const html = mailPage({
    ...base,
    greeting: 'Hej <b>Andreas</b>,',
    lede: 'Sofie <script>alert(1)</script> har skrevet',
    quote: 'Er den ledig? <img src=x onerror="alert(1)">',
    footer: "Du får denne mail, fordi <nogen> skrev",
    cta: { href: 'https://boligher.dk/x?a=1"onmouseover="alert(1)', label: "Svar <b>nu</b>" },
  });
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img src=x");
  expect(html).not.toContain("<b>Andreas</b>");
  expect(html).toContain("&lt;script&gt;");
  // The href lands inside a double-quoted attribute, so a bare quote in it
  // would end the attribute and open a new one.
  expect(html).not.toContain('"onmouseover=');
});

test("a quote is set in serif, because they are the sender's own words", () => {
  const html = mailPage({ ...base, quote: "Kan jeg se den på lørdag?" });
  expect(html).toContain("ui-serif");
  expect(html).toContain("Kan jeg se den på lørdag?");
});

test("the button is a bgcolor cell with a block anchor, which is what Outlook presses", () => {
  const html = mailPage({ ...base, cta: { href: "https://boligher.dk/konto", label: "Bekræft" } });
  expect(html).toContain('bgcolor="#2e6b4f"');
  expect(html).toContain("display: block");
  expect(html).toContain('href="https://boligher.dk/konto"');
});

test("a mail with nothing after the lede still gets its bottom padding", () => {
  // The internal moderation alert is the one with no footer; without this the
  // panel would end 8px under its last line.
  expect(mailPage(base)).toContain("padding: 26px 28px 26px;");
  expect(mailPage({ ...base, footer: "hvorfor" })).toContain("padding: 26px 28px 8px;");
});

test("no mail carries the old bare shell any more", () => {
  expect(mailPage({ ...base, footer: "x" })).not.toContain("font-family: system-ui, sans-serif");
});
