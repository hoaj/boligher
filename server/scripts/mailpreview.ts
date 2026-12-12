/**
 * The agent digest, rendered against real rows and NOT sent.
 *
 * Both of the mail's two shapes come out — one listing (the button opens the
 * opslag) and several (each row carries its own link) — because the difference
 * between them is the whole design and neither is reachable from a unit test's
 * string assertions.
 *
 *   DATABASE_URL=… bun run scripts/mailpreview.ts [outdir]
 *   DATABASE_URL=… bun run scripts/mailpreview.ts [outdir] --send you@example.com
 *
 * Read-only: it takes the newest agent and the listings its filters return, and
 * writes nothing back. --send is the only outward step and needs an address
 * spelled out; it exists because a mail client is the only honest renderer.
 */
import { displayAgentName } from "../src/agent-name";
import { sql } from "../src/db/pg";
import { buildDigest } from "../src/jobs/notify";
import { sendMail } from "../src/mail";
import { parseFilters, queryListings, type Filters } from "../src/web/query";

const args = process.argv.slice(2);
const sendIndex = args.indexOf("--send");
const to = sendIndex === -1 ? null : args[sendIndex + 1];
const outDir = args.find((a) => !a.startsWith("--") && a !== to) ?? ".";
if (sendIndex !== -1 && !to) throw new Error("--send needs an address");

const [row] = await sql<
  Array<{ id: string; name: string; query: string; unsubscribe_token: string; email: string; lang: "da" | "en" | null }>
>`
  SELECT a.id, a.name, a.query, a.unsubscribe_token, u.email, u.lang
  FROM agents a JOIN users u ON u.id = a.user_id
  ORDER BY a.created_at DESC LIMIT 1`;

// No saved søgning yet is not a reason to have no preview: an empty query is a
// legitimate agent, and it is the widest possible one.
const agent = row
  ? { ...row, name: displayAgentName(row.name, row.query) }
  : { id: "preview", name: "Værelse i Nørrebro", query: "forms=vaerelse", unsubscribe_token: "preview", email: to ?? "preview@boligher.dk", lang: "da" as const };

const filters: Filters = {
  ...parseFilters(new URL(`http://x/?${agent.query}`)),
  includeExpired: false,
  sort: "newest",
  offset: 0,
  limit: 3,
};
const { listings } = await queryListings(filters);
if (listings.length === 0) throw new Error("no listings match that agent — nothing to render");

const cases = [
  { name: "digest-en", rows: listings.slice(0, 1) },
  { name: "digest-flere", rows: listings },
];

for (const { name, rows } of cases) {
  const mail = buildDigest(agent, filters, rows as Parameters<typeof buildDigest>[2]);
  const path = `${outDir}/${name}.html`;
  await Bun.write(path, mail.html);
  await Bun.write(`${outDir}/${name}.txt`, mail.text);
  console.log(`${path}  ${rows.length} lejemål · ${mail.subject}`);
  if (to) {
    await sendMail({ ...mail, to });
    console.log(`  sent to ${to}`);
  }
}

process.exit(0);
