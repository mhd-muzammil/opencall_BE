import type { ClientBase } from "pg";
import { readTickets, RULES_VERSION, summarize } from "./wiproMessage.js";

/**
 * What the WhatsApp reader (worker/wiproWhatsappWorker.ts) keeps in the database: the messages
 * of the Wipro groups, the calls in them, and how the reader itself is doing.
 *
 * The connection is handed in, one for everything. config/database.ts asks for the API's own
 * settings, which the reader does not have.
 */

export interface GroupMessage {
  /** WhatsApp's id of it, by which a reply names the message it answers. */
  id: string;
  group: string;
  sender: string;
  /** WhatsApp's name for it: "chat" is text, others are "image", "document", "ptt"… */
  kind: string;
  /** What is written, or written below the picture. */
  text: string;
  /** The message it answers. */
  quotedId: string | null;
  quotedText: string;
  /** Epoch seconds. */
  sentAt: number;
}

interface StoredMessage {
  id: string;
  body: string;
  quotedId: string | null;
  quotedBody: string;
  ticketIds: string[];
}

const STORED = `id, body, quoted_id AS "quotedId", quoted_body AS "quotedBody", ticket_ids AS "ticketIds"`;

/**
 * Keeps messages, those already kept included, and brings the calls in line with them.
 * Returns how many were new or had changed.
 */
export async function saveMessages(
  db: ClientBase,
  messages: readonly GroupMessage[],
): Promise<number> {
  return inTransaction(db, async () => {
    const changed: StoredMessage[] = [];
    // The oldest first: a reply belongs to the calls of the message it answers.
    for (const message of [...messages].sort((a, b) => a.sentAt - b.sentAt)) {
      const { rows } = await db.query<StoredMessage>(
        `INSERT INTO wipro_messages AS kept
           (id, group_name, sender, kind, body, quoted_id, quoted_body, sent_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8))
         ON CONFLICT (id) DO UPDATE
           SET sender = COALESCE(NULLIF(EXCLUDED.sender, ''), kept.sender),
               kind = EXCLUDED.kind,
               body = COALESCE(NULLIF(EXCLUDED.body, ''), kept.body)
         WHERE (EXCLUDED.sender <> '' AND EXCLUDED.sender <> kept.sender)
            OR (EXCLUDED.body <> '' AND EXCLUDED.body <> kept.body)
            OR EXCLUDED.kind <> kept.kind
         RETURNING ${STORED}`,
        [
          message.id,
          message.group,
          message.sender,
          message.kind,
          message.text,
          message.quotedId,
          message.quotedText,
          message.sentAt,
        ],
      );
      changed.push(...rows);
    }
    await putInCalls(db, changed);
    return changed.length;
  });
}

/** Marks what was deleted in WhatsApp. The text stays, and so does the call. */
export async function markDeleted(db: ClientBase, ids: readonly string[]): Promise<void> {
  await db.query(
    `UPDATE wipro_messages SET deleted_at = NOW() WHERE id = ANY($1) AND deleted_at IS NULL`,
    [ids],
  );
}

/** When the newest message kept of each group was sent. */
export async function newestKept(db: ClientBase): Promise<Map<string, Date>> {
  const { rows } = await db.query<{ group: string; sentAt: Date }>(
    `SELECT group_name AS "group", MAX(sent_at) AS "sentAt" FROM wipro_messages GROUP BY group_name`,
  );
  return new Map(rows.map(({ group, sentAt }) => [group, sentAt]));
}

/** Goes through all messages again when the rules are not the ones they were read with. */
export async function applyNewRules(db: ClientBase): Promise<void> {
  await inTransaction(db, async () => {
    const { rowCount } = await db.query(
      `UPDATE wipro_reader SET rules_version = $1 WHERE id = 1 AND rules_version <> $1`,
      [RULES_VERSION],
    );
    if (rowCount) {
      const { rows } = await db.query<StoredMessage>(
        `SELECT ${STORED} FROM wipro_messages ORDER BY sent_at, id`,
      );
      await putInCalls(db, rows);
    }
  });
}

async function putInCalls(db: ClientBase, messages: readonly StoredMessage[]): Promise<void> {
  const touched = new Set<string>();
  for (const message of messages) {
    const ticketIds = await ticketsOf(db, message);
    if (ticketIds.join() !== message.ticketIds.join()) {
      await db.query(`UPDATE wipro_messages SET ticket_ids = $2 WHERE id = $1`, [message.id, ticketIds]);
    }
    for (const ticketId of [...message.ticketIds, ...ticketIds]) {
      touched.add(ticketId);
    }
  }
  for (const ticketId of touched) {
    await refreshCall(db, ticketId);
  }
}

/** A message that names no ticket belongs to the calls of the one it answers. */
async function ticketsOf(db: ClientBase, message: StoredMessage): Promise<string[]> {
  for (const text of [message.body, message.quotedBody]) {
    const tickets = readTickets(text);
    if (tickets.length > 0) {
      return tickets.map(({ ticketId }) => ticketId);
    }
  }
  const { rows } = await db.query<{ ticketIds: string[] }>(
    `SELECT ticket_ids AS "ticketIds" FROM wipro_messages WHERE id = $1`,
    [message.quotedId],
  );
  return rows[0]?.ticketIds ?? [];
}

/** Makes a call's row from its messages, whatever the row said before. */
async function refreshCall(db: ClientBase, ticketId: string): Promise<void> {
  const { rows: messages } = await db.query<{
    group: string;
    sender: string;
    body: string;
    quotedBody: string;
    sentAt: Date;
  }>(
    `SELECT group_name AS "group", sender, body, quoted_body AS "quotedBody", sent_at AS "sentAt"
     FROM wipro_messages WHERE ticket_ids @> ARRAY[$1] ORDER BY sent_at, id`,
    [ticketId],
  );
  const [raised] = messages;
  if (!raised) {
    // Its only message was corrected to another ticket. A call somebody has worked on stays.
    await db.query(`DELETE FROM wipro_calls WHERE ticket_id = $1 AND updated_at IS NULL`, [ticketId]);
    return;
  }

  // Quoted texts too: a reply may answer a message that is older than any kept.
  const named = messages
    .flatMap(({ body, quotedBody }) => [body, quotedBody])
    .flatMap((text) => readTickets(text).map((ticket) => ({ ...ticket, text })))
    .filter((ticket) => ticket.ticketId === ticketId);
  const details = named.find((ticket) => ticket.details.length > 0)?.details ?? [];
  const { problem, customer, phone, address } = summarize(details);
  await db.query(
    `INSERT INTO wipro_calls
       (ticket_id, group_name, raised_at, raised_by, problem, customer, phone, address, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (ticket_id) DO UPDATE
       SET group_name = EXCLUDED.group_name, raised_at = EXCLUDED.raised_at,
           raised_by = EXCLUDED.raised_by, problem = EXCLUDED.problem,
           customer = EXCLUDED.customer, phone = EXCLUDED.phone, address = EXCLUDED.address,
           details = EXCLUDED.details`,
    [
      ticketId,
      raised.group,
      raised.sentAt,
      raised.sender,
      // Without a problem of its own the whole message is the best there is to say.
      problem || named[0]?.text || raised.body,
      customer,
      phone,
      address,
      JSON.stringify(details),
    ],
  );
}

// ---- The reader itself -------------------------------------------------------

export type ReaderState =
  /** Opening WhatsApp Web, or waiting for its chats. */
  | "starting"
  /** Waiting for somebody to ask for a link code on the Wipro tab. */
  | "not_linked"
  /** Asking WhatsApp for that code. */
  | "linking"
  /** Waiting for the code to be typed on the phone. */
  | "code"
  | "linked"
  /** Something failed; it tries again by itself. */
  | "problem";

export interface GroupState {
  name: string;
  /** Whether the linked number is in a group of this name. */
  isFound: boolean;
}

/** What the reader says about itself. It also counts as a sign of life. */
export async function reportReader(
  db: ClientBase,
  report: {
    state: ReaderState;
    detail?: string;
    linkCode?: string;
    /** The number that is linked, and the groups it is in; as they were when left out. */
    phone?: string;
    groups?: readonly GroupState[];
  },
): Promise<void> {
  await db.query(
    `UPDATE wipro_reader
     SET state = $1, detail = $2, link_code = $3, phone = COALESCE($4, phone),
         groups = COALESCE($5::jsonb, groups), reported_at = NOW()
     WHERE id = 1`,
    [
      report.state,
      report.detail ?? "",
      report.linkCode ?? null,
      report.phone ?? null,
      report.groups ? JSON.stringify(report.groups) : null,
    ],
  );
}

/**
 * The number somebody has just asked a link code for on the Wipro tab, once; else null. An old
 * request is not answered: whoever made it is no longer there to type the code.
 */
export async function takeLinkRequest(db: ClientBase): Promise<string | null> {
  const { rows } = await db.query<{ phone: string }>(
    `UPDATE wipro_reader SET link_requested_at = NULL
     WHERE id = 1 AND link_requested_at > NOW() - INTERVAL '2 minutes'
     RETURNING link_phone AS phone`,
  );
  return rows[0]?.phone ?? null;
}

async function inTransaction<T>(db: ClientBase, work: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    const result = await work();
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
