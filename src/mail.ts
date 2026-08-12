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
