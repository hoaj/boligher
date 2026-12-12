/**
 * End-to-end check for src/messages.ts against a real Postgres — the SQL is the
 * risky half of beskeder and no pure-function test can reach it.
 *
 * Refuses to run outside localhost, like scripts/fixtures.ts.
 *
 *   createdb boligher_beskeder
 *   DATABASE_URL=postgresql://$USER@localhost:5432/boligher_beskeder \
 *     bun run scripts/beskeder-smoke.ts
 */
import { migrate, sql } from "../src/db/pg";
import { newId } from "../src/auth";
import {
  listConversations,
  listingThreadCounts,
  readThread,
  sendMessage,
  startConversation,
  unreadCount,
} from "../src/messages";

if (!(process.env.DATABASE_URL ?? "").includes("localhost")) {
  throw new Error("Refusing to run against anything but a localhost database");
}
// No RESEND_API_KEY here, so notify() throws inside its own try/catch and logs.
// That is the point: a dead mail provider must never lose a stored message.

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) {
    console.log(`  ok   ${label}`);
  } else {
    failures++;
    console.log(`  FAIL ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

await migrate();

// A clean slate every run: this database is a throwaway.
await sql`TRUNCATE conversations, messages, user_listings, listings, posts, users CASCADE`;

const owner = newId("u");
const tenant = newId("u");
const stranger = newId("u");
await sql`INSERT INTO users (id, name, email, email_verified) VALUES
  (${owner}, 'Ida Udlejer', 'ida@example.invalid', false),
  (${tenant}, 'Lars Lejer', 'lars@example.invalid', false),
  (${stranger}, 'Uvedkommende', null, false)`;

async function makeListing(id: string, title: string, status: string, chat: boolean) {
  await sql`
    INSERT INTO posts (legacy_id, url, author_name, posted_at, text, content_hash, listing_group, source, raw)
    VALUES (${id}, '', 'Ida Udlejer', now(), ${title}, ${`post:${id}`}, ${id}, 'manual', '{}'::jsonb)`;
  await sql`
    INSERT INTO listings (listing_group, model, schema_version, text_hash, source, data, derived)
    VALUES (${id}, 'manual', 1, ${`h:${id}`}, 'manual', '{}'::jsonb, ${{ title }}::jsonb)`;
  await sql`
    INSERT INTO user_listings (listing_group, user_id, status, contact_chat)
    VALUES (${id}, ${owner}, ${status}, ${chat})`;
}

const open1 = newId("m");
const closedChat = newId("m");
const notLive = newId("m");
await makeListing(open1, "2-værelses på Amagerbrogade", "live", true);
await makeListing(closedChat, "Værelse uden beskeder", "live", false);
await makeListing(notLive, "Endnu ikke godkendt", "flagged", true);

console.log("\ngaten:");
check("a live listing with contact_chat accepts a first message",
  (await startConversation(open1, tenant, "Hej, er den ledig?", "http://localhost")).kind === "started");
check("contact_chat = false is refused",
  (await startConversation(closedChat, tenant, "Hej", "http://localhost")).kind === "closed");
check("a listing that is not live is refused",
  (await startConversation(notLive, tenant, "Hej", "http://localhost")).kind === "closed");
check("the owner cannot write to their own listing",
  (await startConversation(open1, owner, "Hej", "http://localhost")).kind === "own");
check("an empty body is refused before any write",
  (await startConversation(open1, stranger, "   ", "http://localhost")).kind === "empty");
check("an unknown listing is refused",
  (await startConversation("m-does-not-exist", tenant, "Hej", "http://localhost")).kind === "closed");

const [conv] = await sql<Array<{ id: string }>>`SELECT id FROM conversations`;
const threadId = conv!.id;

console.log("\nén tråd pr. (lejemål, lejer):");
await startConversation(open1, tenant, "Og hvad med depositum?", "http://localhost");
const [threadRow] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM conversations`;
const threadCount = threadRow?.n ?? 0;
check("writing again lands in the same thread, not a second one", threadCount === 1, { threadCount });

console.log("\nulæst:");
check("the owner has both messages unread", (await unreadCount(owner)) === 2, await unreadCount(owner));
check("the sender has none unread", (await unreadCount(tenant)) === 0, await unreadCount(tenant));
check("a stranger sees nothing", (await unreadCount(stranger)) === 0);

const ownerList = await listConversations(owner);
check("the owner's inbox has one thread", ownerList.length === 1, ownerList.length);
check("it counts 2 unread", ownerList[0]?.unread === 2, ownerList[0]?.unread);
check("it names the counterpart", ownerList[0]?.counterpart === "Lars Lejer", ownerList[0]?.counterpart);
check("it names the lejemål", ownerList[0]?.listingTitle === "2-værelses på Amagerbrogade", ownerList[0]?.listingTitle);
check("the last message is not from the owner", ownerList[0]?.lastFromMe === false);
check("the owner is flagged as owner", ownerList[0]?.isOwner === true);
check("the tenant sees the same thread from the other side",
  (await listConversations(tenant))[0]?.isOwner === false);
check("a stranger's inbox is empty", (await listConversations(stranger)).length === 0);

console.log("\nadgang:");
check("a stranger cannot read the thread", (await readThread(threadId, stranger, null)) === null);
check("an unknown id reads as missing", (await readThread("c-nope", owner, null)) === null);

console.log("\nlæsning flytter stemplet:");
const read = await readThread(threadId, owner, null);
check("the owner reads two messages", read?.messages.length === 2, read?.messages.length);
check("neither is from the owner", read?.messages.every((m) => !m.fromMe) === true);
check("unread drops to zero after reading", (await unreadCount(owner)) === 0, await unreadCount(owner));
check("the list agrees", (await listConversations(owner))[0]?.unread === 0);

console.log("\nsvar:");
const reply = await sendMessage(threadId, owner, "Ja, den er ledig fra 1. oktober.", "http://localhost");
check("the owner can reply", reply.kind === "sent");
check("the reply is unread for the tenant", (await unreadCount(tenant)) === 1, await unreadCount(tenant));
check("and read for the owner who sent it", (await unreadCount(owner)) === 0);
check("a stranger cannot write into the thread",
  (await sendMessage(threadId, stranger, "Hej", "http://localhost")).kind === "not_found");
check("an over-long body is refused",
  (await sendMessage(threadId, owner, "x".repeat(4001), "http://localhost")).kind === "too_long");

console.log("\npoll (?efter=):");
const since = reply.kind === "sent" ? reply.message.at! : new Date().toISOString();
const nothingNew = await readThread(threadId, tenant, since);
check("a poll with nothing new returns no messages", nothingNew?.messages.length === 0, nothingNew?.messages.length);
await sendMessage(threadId, owner, "Sig til, hvis du vil se den.", "http://localhost");
const somethingNew = await readThread(threadId, tenant, since);
check("a poll after a new message returns exactly it", somethingNew?.messages.length === 1, somethingNew?.messages.length);

console.log("\nsortering og optælling pr. lejemål:");
const second = newId("m");
await makeListing(second, "Værelse i kollektiv", "live", true);
await startConversation(second, tenant, "Er værelset stadig ledigt?", "http://localhost");
const sorted = await listConversations(owner);
check("the newest activity sorts first", sorted[0]?.listingId === second, sorted[0]?.listingId);
const counts = await listingThreadCounts(owner);
check("one thread per lejemål is counted", counts[open1] === 1 && counts[second] === 1, counts);

console.log("\nsletning:");
await sql`DELETE FROM posts WHERE legacy_id = ${second}`;
const [leftRow] = await sql<Array<{ n: number }>>`SELECT count(*)::int AS n FROM conversations`;
const left = leftRow?.n ?? 0;
check("deleting the lejemål cascades its thread away", left === 1, { left });
const [orphanRow] = await sql<Array<{ n: number }>>`
  SELECT count(*)::int AS n FROM messages m
  LEFT JOIN conversations c ON c.id = m.conversation_id WHERE c.id IS NULL`;
const orphans = orphanRow?.n ?? 0;
check("and leaves no orphaned messages", orphans === 0, { orphans });

console.log(failures === 0 ? "\nalle checks passerede" : `\n${failures} check(s) fejlede`);
process.exit(failures === 0 ? 0 : 1);
