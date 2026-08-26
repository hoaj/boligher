import { sql } from "./db/pg";
import { newId } from "./auth";
import { PUBLIC_ORIGIN, escapeHtml, sendMail } from "./mail";
import { t, type Lang } from "./i18n";
import { describe } from "./runner";

/**
 * Beskeder: one thread per (lejemål, lejer), between the lejer and the udlejer
 * who created that lejemål.
 *
 * Two things decide the shape of everything here.
 *
 * A thread can only exist where BOTH ends have an account. A manual listing has
 * a user_listings row with a user_id; a scraped Facebook post has an author
 * name and nobody to deliver to. So every entry point is gated on
 * `source = 'manual'` AND `status = 'live'` AND the landlord having ticked
 * `contact_chat` — a button that cannot keep its promise is worse than no
 * button. startConversation() is the one place that gate is written.
 *
 * And a mailbox is not Messenger. There is no realtime anything: the open
 * thread polls, the unread count rides along on /api/me, and the only push is
 * one mail — sent exactly when a message flips the thread from read to unread
 * for its recipient. That rule needs no cooldown column and no queue, because
 * it falls out of the read stamps the inbox needs anyway: five messages in a
 * row send one mail, and the next one waits until the recipient has caught up.
 */

/** Server-enforced; the composer counts down from 400 short of it. */
export const BODY_MAX = 4000;

/** New threads one account may start per day. Messages inside a thread are not capped here. */
export const NEW_THREADS_PER_DAY = 10;

/** Threads the inbox returns. Well past MANUAL_CAP × a plausible number of enquiries. */
const THREAD_LIMIT = 200;

/** Messages one thread read returns. A poll asks for ?efter= and gets almost none. */
const MESSAGE_LIMIT = 500;

/**
 * A recipient who was looking at the thread this recently is not mailed. Both
 * parties online at once is rare, but being mailed about a message you are
 * mid-reply to reads as a bug, and it costs one clause to not do it.
 */
const PRESENT_WINDOW = "2 minutes";

/** How much of the message the notification mail quotes. */
const QUOTE_MAX = 300;

export interface ConversationRow {
  id: string;
  listingId: string;
  listingTitle: string;
  thumb: string | null;
  counterpart: string;
  lastBody: string;
  lastFromMe: boolean;
  lastAt: string | null;
  unread: number;
  isOwner: boolean;
}

const iso = (value: Date | string | null): string | null =>
  value == null ? null : value instanceof Date ? value.toISOString() : new Date(value).toISOString();

/**
 * The recipient's own read stamp, as SQL. Written once because four statements
 * need it and getting the two sides the wrong way round is silent — it would
 * count the messages you sent yourself as unread.
 */
const MY_READ_AT = "CASE WHEN c.owner_id = $1 THEN c.owner_read_at ELSE c.tenant_read_at END";

/**
 * Unread across every thread, for the header badge. Counts MESSAGES, not
 * threads: "3" beside Beskeder and "3 ulæste" over the list are the same
 * number, and two of them can sit in one thread.
 */
export async function unreadCount(userId: string): Promise<number> {
  const rows = await sql.unsafe<Array<{ n: number }>>(
    `SELECT count(*)::int AS n
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id
     WHERE (c.owner_id = $1 OR c.tenant_id = $1)
       AND m.sender_id <> $1
       AND m.created_at > COALESCE(${MY_READ_AT}, '-infinity'::timestamptz)`,
    [userId],
  );
  return rows[0]?.n ?? 0;
}

interface ListRow {
  id: string;
  listing_id: string;
  listing_title: string;
  thumb: string | null;
  counterpart: string | null;
  last_body: string | null;
  last_from_me: boolean | null;
  last_message_at: Date | string;
  unread: number;
  is_owner: boolean;
}

/** The inbox list, newest activity first. */
export async function listConversations(userId: string): Promise<ConversationRow[]> {
  const rows = await sql.unsafe<ListRow[]>(
    `SELECT
       c.id,
       c.listing_group AS listing_id,
       COALESCE(l.derived->>'title', '') AS listing_title,
       img.thumb,
       u.name AS counterpart,
       lm.body AS last_body,
       (lm.sender_id = $1) AS last_from_me,
       c.last_message_at,
       COALESCE(un.n, 0) AS unread,
       (c.owner_id = $1) AS is_owner
     FROM conversations c
     -- The other party, whichever side of the thread the reader is on.
     JOIN users u ON u.id = CASE WHEN c.owner_id = $1 THEN c.tenant_id ELSE c.owner_id END
     LEFT JOIN listings l ON l.listing_group = c.listing_group
     LEFT JOIN LATERAL (
       SELECT COALESCE(im.thumb_hash, im.hash) AS thumb
       FROM images im WHERE im.legacy_id = c.listing_group
       ORDER BY im.position, im.hash LIMIT 1
     ) img ON true
     LEFT JOIN LATERAL (
       SELECT m.body, m.sender_id FROM messages m
       WHERE m.conversation_id = c.id
       ORDER BY m.created_at DESC, m.id DESC LIMIT 1
     ) lm ON true
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS n FROM messages m
       WHERE m.conversation_id = c.id AND m.sender_id <> $1
         AND m.created_at > COALESCE(${MY_READ_AT}, '-infinity'::timestamptz)
     ) un ON true
     WHERE c.owner_id = $1 OR c.tenant_id = $1
     ORDER BY c.last_message_at DESC
     LIMIT ${THREAD_LIMIT}`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    listingId: r.listing_id,
    listingTitle: r.listing_title,
    thumb: r.thumb,
    // A row with no name falls back to the role, never to the mail address:
    // an address is not ours to hand to the other party.
    counterpart: r.counterpart?.trim() || "",
    lastBody: r.last_body ?? "",
    lastFromMe: r.last_from_me ?? false,
    lastAt: iso(r.last_message_at),
    unread: r.unread,
    isOwner: r.is_owner,
  }));
}

export interface ThreadMessage {
  id: string;
  fromMe: boolean;
  body: string;
  at: string | null;
}

export interface Thread {
  id: string;
  listingId: string;
  listingTitle: string;
  counterpart: string;
  isOwner: boolean;
  messages: ThreadMessage[];
}

/**
 * One thread, and the read stamp moves to now() as a side effect — if you are
 * looking at it, you have read it. The poll goes through here too with `after`
 * set, which is what keeps the stamp current while the tab is open.
 *
 * Access is in the WHERE, never a check after the row is in hand.
 */
export async function readThread(id: string, userId: string, after: string | null): Promise<Thread | null> {
  const head = await sql.unsafe<
    Array<{ id: string; listing_id: string; listing_title: string; counterpart: string | null; is_owner: boolean }>
  >(
    `SELECT c.id, c.listing_group AS listing_id,
            COALESCE(l.derived->>'title', '') AS listing_title,
            u.name AS counterpart,
            (c.owner_id = $1) AS is_owner
     FROM conversations c
     JOIN users u ON u.id = CASE WHEN c.owner_id = $1 THEN c.tenant_id ELSE c.owner_id END
     LEFT JOIN listings l ON l.listing_group = c.listing_group
     WHERE c.id = $2 AND (c.owner_id = $1 OR c.tenant_id = $1)`,
    [userId, id],
  );
  const row = head[0];
  if (!row) return null;

  const messages = await sql.unsafe<Array<{ id: string; sender_id: string; body: string; created_at: Date | string }>>(
    `SELECT id, sender_id, body, created_at FROM messages
     WHERE conversation_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2::timestamptz)
     ORDER BY created_at, id
     LIMIT ${MESSAGE_LIMIT}`,
    [id, after],
  );

  // After the read, so a message that landed mid-request is not marked read
  // without having been sent to the client.
  await sql.unsafe(
    `UPDATE conversations
     SET owner_read_at  = CASE WHEN owner_id  = $1 THEN now() ELSE owner_read_at  END,
         tenant_read_at = CASE WHEN tenant_id = $1 THEN now() ELSE tenant_read_at END
     WHERE id = $2 AND (owner_id = $1 OR tenant_id = $1)`,
    [userId, id],
  );

  return {
    id: row.id,
    listingId: row.listing_id,
    listingTitle: row.listing_title,
    counterpart: row.counterpart?.trim() || "",
    isOwner: row.is_owner,
    messages: messages.map((m) => ({
      id: m.id,
      fromMe: m.sender_id === userId,
      body: m.body,
      at: iso(m.created_at),
    })),
  };
}

export type SendResult =
  | { kind: "sent"; message: ThreadMessage }
  | { kind: "not_found" }
  | { kind: "empty" }
  | { kind: "too_long" };

interface SendRow {
  owner_id: string;
  tenant_id: string;
  recipient_id: string;
  listing_group: string;
  /** Messages the recipient has not read yet, BEFORE this one is inserted. */
  recipient_unread: number;
  /** The recipient is looking at the thread right now — see PRESENT_WINDOW. */
  recipient_present: boolean;
}

/**
 * Append to a thread the sender is part of. Returns without mailing when the
 * recipient already had unread messages here: this message did not flip
 * anything, and they have already been told once.
 */
export async function sendMessage(
  conversationId: string,
  senderId: string,
  rawBody: string,
  origin: string,
): Promise<SendResult> {
  const body = rawBody.replace(/\r\n/g, "\n").trim();
  if (!body) return { kind: "empty" };
  if (body.length > BODY_MAX) return { kind: "too_long" };

  const rows = await sql.unsafe<SendRow[]>(
    `SELECT c.owner_id, c.tenant_id, c.listing_group,
            CASE WHEN c.owner_id = $1 THEN c.tenant_id ELSE c.owner_id END AS recipient_id,
            COALESCE(un.n, 0) AS recipient_unread,
            (COALESCE(CASE WHEN c.owner_id = $1 THEN c.tenant_read_at ELSE c.owner_read_at END, '-infinity'::timestamptz)
               > now() - interval '${PRESENT_WINDOW}') AS recipient_present
     FROM conversations c
     LEFT JOIN LATERAL (
       SELECT count(*)::int AS n FROM messages m
       WHERE m.conversation_id = c.id AND m.sender_id = $1
         AND m.created_at > COALESCE(
           CASE WHEN c.owner_id = $1 THEN c.tenant_read_at ELSE c.owner_read_at END,
           '-infinity'::timestamptz)
     ) un ON true
     WHERE c.id = $2 AND (c.owner_id = $1 OR c.tenant_id = $1)`,
    [senderId, conversationId],
  );
  const row = rows[0];
  if (!row) return { kind: "not_found" };

  const message = await insert(conversationId, senderId, body);

  // Fire and forget, after the write: a dead mail provider must never lose a
  // message that is already in the database.
  if (row.recipient_unread === 0 && !row.recipient_present) {
    void notify(row.recipient_id, senderId, row.listing_group, conversationId, body, origin);
  }
  return { kind: "sent", message };
}

async function insert(conversationId: string, senderId: string, body: string): Promise<ThreadMessage> {
  const id = newId("b");
  let createdAt: Date | string | null = null;
  await sql.begin(async (tx) => {
    // RETURNING, not a JS timestamp: the browser hands this value straight back
    // as ?efter=, where it is compared against created_at in the DATABASE's
    // clock. A JS stamp a millisecond either side of the row's own re-fetches
    // the message just sent, or skips the next one — measured, not theoretical.
    const [row] = await tx<Array<{ created_at: Date | string }>>`
      INSERT INTO messages (id, conversation_id, sender_id, body)
      VALUES (${id}, ${conversationId}, ${senderId}, ${body})
      RETURNING created_at`;
    createdAt = row?.created_at ?? null;
    // Sorting the inbox reads this; it is not derived from messages on purpose.
    // The sender's own stamp moves too — you have read what you just wrote.
    await tx`
      UPDATE conversations
      SET last_message_at = now(),
          owner_read_at  = CASE WHEN owner_id  = ${senderId} THEN now() ELSE owner_read_at  END,
          tenant_read_at = CASE WHEN tenant_id = ${senderId} THEN now() ELSE tenant_read_at END
      WHERE id = ${conversationId}`;
  });
  return { id, fromMe: true, body, at: iso(createdAt) };
}

export type StartResult =
  | { kind: "started"; id: string }
  | { kind: "closed" }
  | { kind: "own" }
  | { kind: "cap" }
  | { kind: "empty" }
  | { kind: "too_long" };

interface TargetRow {
  owner_id: string;
  status: string;
  contact_chat: boolean;
  existing: string | null;
}

/**
 * Open a thread about a lejemål, or find the one that already exists — the
 * unique index on (listing_group, tenant_id) is what makes "write again" land
 * in the same thread rather than starting a second one.
 *
 * This is the ONE gate. Everything upstream (the button on /opslag, the link in
 * a mail) may be stale or forged; nothing downstream re-checks.
 */
export async function startConversation(
  listingId: string,
  tenantId: string,
  rawBody: string,
  origin: string,
): Promise<StartResult> {
  const body = rawBody.replace(/\r\n/g, "\n").trim();
  if (!body) return { kind: "empty" };
  if (body.length > BODY_MAX) return { kind: "too_long" };

  const rows = await sql.unsafe<TargetRow[]>(
    `SELECT ul.user_id AS owner_id, ul.status, ul.contact_chat,
            (SELECT c.id FROM conversations c
              WHERE c.listing_group = ul.listing_group AND c.tenant_id = $2) AS existing
     FROM user_listings ul
     JOIN posts p ON p.legacy_id = ul.listing_group AND p.source = 'manual'
     WHERE ul.listing_group = $1`,
    [listingId, tenantId],
  );
  const target = rows[0];
  // No manual listing, not published, or the landlord never opted in — all the
  // same answer, because they are all "you cannot write here".
  if (!target || target.status !== "live" || !target.contact_chat) return { kind: "closed" };
  if (target.owner_id === tenantId) return { kind: "own" };

  if (target.existing) {
    const sent = await sendMessage(target.existing, tenantId, body, origin);
    return sent.kind === "sent" ? { kind: "started", id: target.existing } : { kind: "closed" };
  }

  // The brake is on NEW threads only: a conversation already open is one the
  // landlord can see and end, while a fresh thread is unsolicited mail.
  const [today] = await sql<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM conversations
    WHERE tenant_id = ${tenantId} AND created_at > now() - interval '1 day'`;
  if ((today?.n ?? 0) >= NEW_THREADS_PER_DAY) return { kind: "cap" };

  const id = newId("c");
  try {
    await sql`
      INSERT INTO conversations (id, listing_group, owner_id, tenant_id)
      VALUES (${id}, ${listingId}, ${target.owner_id}, ${tenantId})`;
  } catch {
    // Two tabs pressing Send at once: the unique index caught the second, and
    // the thread it wanted now exists. Fall through and write into it.
    const [existing] = await sql<Array<{ id: string }>>`
      SELECT id FROM conversations WHERE listing_group = ${listingId} AND tenant_id = ${tenantId}`;
    if (!existing) return { kind: "closed" };
    const sent = await sendMessage(existing.id, tenantId, body, origin);
    return sent.kind === "sent" ? { kind: "started", id: existing.id } : { kind: "closed" };
  }

  await insert(id, tenantId, body);
  void notify(target.owner_id, tenantId, listingId, id, body, origin);
  return { kind: "started", id };
}

/** Threads per lejemål — the "3 beskeder" chip beside it under /konto?lejemaal=1. */
export async function listingThreadCounts(userId: string): Promise<Record<string, number>> {
  const rows = await sql<Array<{ listing_group: string; n: number }>>`
    SELECT listing_group, count(*)::int AS n
    FROM conversations WHERE owner_id = ${userId}
    GROUP BY listing_group`;
  const out: Record<string, number> = {};
  for (const r of rows) out[r.listing_group] = r.n;
  return out;
}

const mailShell = (body: string) =>
  `<div style="font-family: system-ui, sans-serif; line-height: 1.5">${body}</div>`;

/**
 * "Someone wrote to you." Sent only on the read → unread flip, and only to an
 * address the account has actually confirmed: an unverified row gets the badge
 * in the header and nothing else, which is what /konto already explains.
 */
async function notify(
  recipientId: string,
  senderId: string,
  listingId: string,
  conversationId: string,
  body: string,
  origin: string,
): Promise<void> {
  try {
    const [row] = await sql<Array<{ email: string; lang: Lang | null; sender: string | null; title: string | null }>>`
      SELECT r.email, r.lang,
             s.name AS sender,
             (SELECT l.derived->>'title' FROM listings l WHERE l.listing_group = ${listingId}) AS title
      FROM users r, users s
      WHERE r.id = ${recipientId} AND s.id = ${senderId}
        AND r.email IS NOT NULL AND r.email_verified`;
    if (!row?.email) return;

    const lang: Lang = row.lang ?? "da";
    const title = row.title?.trim() || t(lang, "msgMailNoTitle");
    const sender = row.sender?.trim() || t(lang, "msgMailSomeone");
    const link = `${origin || PUBLIC_ORIGIN}/beskeder?samtale=${encodeURIComponent(conversationId)}`;
    const quote = body.length > QUOTE_MAX ? `${body.slice(0, QUOTE_MAX)}…` : body;

    await sendMail({
      to: row.email,
      subject: t(lang, "msgMailSubject", { title }),
      html: mailShell(
        `<p>${escapeHtml(t(lang, "msgMailIntro", { name: sender, title }))}</p>` +
          `<blockquote style="margin: 0 0 16px; padding: 8px 14px; border-left: 2px solid #e4e6e2; color: #666b64; font-style: italic">` +
          `${escapeHtml(quote)}</blockquote>` +
          `<p><a href="${escapeHtml(link)}">${escapeHtml(t(lang, "msgMailCta"))}</a></p>` +
          `<p style="color: #70746e; font-size: 13px">${escapeHtml(t(lang, "msgMailFooter"))}</p>`,
      ),
      text:
        `${t(lang, "msgMailIntro", { name: sender, title })}\n\n` +
        `${quote}\n\n` +
        `${t(lang, "msgMailCta")}: ${link}\n\n` +
        `${t(lang, "msgMailFooter")}\n`,
    });
  } catch (error) {
    // A lost notification must never fail a message that is already stored.
    console.error(`[beskeder] notify: ${describe(error)}`);
  }
}
