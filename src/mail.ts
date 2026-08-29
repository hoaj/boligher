/**
 * All outgoing mail goes through Resend's plain HTTP API — no SDK, because
 * this is one fetch and the project deliberately adds no dependencies for
 * that. Missing RESEND_API_KEY throws here; every caller decides for itself
 * whether a lost mail is a 502 to the user or a logged shrug.
 */

/** Absolute links in mail bodies; the web service prefers the request origin. */
export const PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN ?? "https://boligher.dk";

const MAIL_FROM = process.env.MAIL_FROM ?? "Boligher <ingen-svar@boligher.dk>";

/**
 * Every dynamic value interpolated into mail HTML goes through this — listing
 * titles and names are landlord-authored, and a mail client renders HTML as
 * happily as a browser does.
 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Mail is not the web. No stylesheet, no custom properties, no flex or grid a
 * client can be trusted with — so every colour here is the literal hex of the
 * token it stands for in public/tokens.css, and spacing is table padding rather
 * than gap. The two have to be kept in step by hand.
 *
 * This lives beside the transport rather than in a page: six mails share it,
 * and one of them is composed in the WORKER container, which must not import
 * src/web/server.ts (Bun.serve would start inside a cron job).
 */
export const MAIL_HEX = {
  ink: "#1c1e1c",
  muted: "#666b64",
  faint: "#70746e",
  line: "#e4e6e2",
  bg: "#f5f5f2",
  panel: "#ffffff",
  accent: "#2e6b4f",
  accentSoft: "#eaf0eb",
  // --warn, --warn-bg and a border a shade darker than the fill. Ochre is a
  // state and never an error here, the same rule the site follows.
  warn: "#7a5c12",
  warnBg: "#fbf3dd",
  warnLine: "#e6d5a6",
} as const;

// Single quotes inside: this string is interpolated into a double-quoted HTML
// attribute. The stack is the site's own — no webfont, and no request out of
// the inbox.
export const MAIL_FONT =
  "font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif;";

/** --serif from tokens.css, written out: a mail cannot read a custom property. */
const MAIL_SERIF = "ui-serif, 'New York', Georgia, 'Times New Roman', serif";

/** One band of the 600px column. */
const band = (padding: string, inner: string, extra = ""): string =>
  `<tr><td style="padding: ${padding};${extra}">${inner}</td></tr>`;

export interface MailPage {
  lang: string;
  /** Repeated into <title>; the subject the caller also passes to sendMail. */
  subject: string;
  /** "Hej Andreas," — only where the mail goes to someone already signed in. */
  greeting?: string;
  /** What happened. Never the subject line again: the two would say one thing twice. */
  lede: string;
  /** The second line, when the lede does not already carry the instruction. */
  note?: string;
  /** Someone else's words, lifted out of a conversation — serif, per tokens.css. */
  quote?: string;
  /** What to do. Omitted only by a mail with nowhere to send the reader. */
  cta?: { href: string; label: string };
  /** Why this arrived and how long the link lives. */
  footer?: string;
}

/**
 * The shell every boligher mail is built from. Each field is PLAIN TEXT and is
 * escaped here — no caller may hand it markup, which is what keeps a
 * landlord-authored title or a stranger's message out of the HTML.
 *
 * The agent digest composes its own listing rows and only borrows the palette;
 * everything else on the site is this function.
 */
export function mailPage({ lang, subject, greeting, lede, note, quote, cta, footer }: MailPage): string {
  const H = MAIL_HEX;
  // The mark is the wordmark alone: an inline SVG does not render in Gmail, and
  // a bitmap would be one more absolute asset to keep alive for years of
  // archived mail. The two green syllables carry the same idea in text.
  const wordmark =
    `<span style="font-size: 19px; font-weight: 600; letter-spacing: -0.025em; color: ${H.ink};">` +
    `<span style="color: ${H.accent};">bo</span>lig<span style="color: ${H.accent};">her</span></span>`;

  const body =
    (greeting ? `<div style="font-size: 15px; line-height: 1.55; color: ${H.muted};">${escapeHtml(greeting)}</div>` : "") +
    `<div style="${greeting ? "padding-top: 6px; " : ""}font-size: 17px; font-weight: 600; line-height: 1.4; color: ${H.ink};">${escapeHtml(lede)}</div>` +
    (note ? `<div style="padding-top: 8px; font-size: 15px; line-height: 1.55; color: ${H.muted};">${escapeHtml(note)}</div>` : "") +
    (quote
      ? `<div style="margin-top: 14px; padding: 2px 0 2px 16px; border-left: 2px solid ${H.accent}; ` +
        `font-family: ${MAIL_SERIF}; font-size: 17px; line-height: 1.5; color: ${H.ink};">${escapeHtml(quote)}</div>`
      : "");

  // bgcolor on the cell rather than a CSS background, and the label as a
  // display:block anchor — that is what makes the whole pill pressable in
  // Outlook's Word engine rather than just the run of text.
  const button = cta
    ? band(
        "22px 28px 26px",
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
          `<td align="center" bgcolor="${H.accent}" style="border-radius: 999px;">` +
          `<a href="${escapeHtml(cta.href)}" style="display: block; padding: 15px 22px; font-size: 15px; font-weight: 600; color: ${H.panel}; text-decoration: none;">${escapeHtml(cta.label)}</a>` +
          `</td></tr></table>`,
      )
    : "";

  const foot = footer
    ? band(
        "20px 28px 24px",
        `<div style="font-size: 12px; line-height: 1.55; color: ${H.faint};">${escapeHtml(footer)}</div>`,
        ` border-top: 1px solid ${H.line}; background: ${H.bg};`,
      )
    : "";

  return (
    `<!doctype html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    // Light only: dark-mode rewriting cannot be steered across clients, so the
    // mail states its ground and keeps real text colours on light surfaces —
    // an inverter then has nothing to make unreadable.
    `<meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin: 0; padding: 0; background: ${H.bg}; color: ${H.ink}; ${MAIL_FONT}">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background: ${H.bg};">` +
    `<tr><td align="center" style="padding: 24px 12px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" ` +
    `style="width: 600px; max-width: 100%; background: ${H.panel}; border: 1px solid ${H.line}; ${MAIL_FONT}">` +
    band("22px 28px 18px", wordmark, ` border-bottom: 1px solid ${H.line};`) +
    // A mail with neither button nor footer would otherwise end 8px under its
    // last line; nothing follows to supply the breathing room.
    band(cta || footer ? "26px 28px 8px" : "26px 28px 26px", body) +
    button +
    foot +
    `</table></td></tr></table></body></html>`
  );
}

export interface Mail {
  to: string;
  subject: string;
  html: string;
  /** Always included: a text part keeps spam scoring and text-only clients happy. */
  text: string;
  /** e.g. List-Unsubscribe for agent digests. */
  headers?: Record<string, string>;
}

export async function sendMail({ to, subject, html, text, headers }: Mail): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("Missing RESEND_API_KEY");

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html, text, headers }),
  });
  if (!response.ok) {
    throw new Error(`Resend HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
}
