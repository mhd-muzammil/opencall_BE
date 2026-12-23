import type { ClientBase } from "pg";
import type { GroupMessage } from "../wiproCalls/wiproStore.js";

/**
 * What the WhatsApp reader (worker/wiproWhatsappWorker.ts, through worker/acerWhatsappNews.ts)
 * keeps of the Acer group, in tables of its own (076_acer_whatsapp.sql). The API makes calls of
 * them (acerWhatsappJob.ts); the reader never touches a call.
 *
 * The connection is handed in: config/database.ts asks for the API's own settings, which the
 * reader does not have.
 */

/**
 * Keeps messages, those already kept included; one that was edited is to be read again.
 * Returns how many were new or had changed.
 */
export async function keepAcerMessages(
  db: ClientBase,
  messages: readonly GroupMessage[],
): Promise<number> {
  // Once each: one statement cannot change a row twice.
  const given = [...new Map(messages.map((message) => [message.id, message])).values()];
  if (given.length === 0) {
    return 0;
  }
  const { rowCount } = await db.query(
    `INSERT INTO acer_whatsapp_messages AS kept (id, group_name, sender, kind, body, sent_at)
     SELECT id, group_name, sender, kind, body, to_timestamp(sent_at)
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::float8[])
       AS given (id, group_name, sender, kind, body, sent_at)
     ON CONFLICT (id) DO UPDATE
       SET sender = COALESCE(NULLIF(EXCLUDED.sender, ''), kept.sender),
           kind = EXCLUDED.kind,
           body = COALESCE(NULLIF(EXCLUDED.body, ''), kept.body),
           read_at = CASE
             WHEN EXCLUDED.body <> '' AND EXCLUDED.body <> kept.body THEN NULL
             ELSE kept.read_at
           END
     WHERE (EXCLUDED.sender <> '' AND EXCLUDED.sender <> kept.sender)
        OR (EXCLUDED.body <> '' AND EXCLUDED.body <> kept.body)
        OR EXCLUDED.kind <> kept.kind`,
    [
      given.map(({ id }) => id),
      given.map(({ group }) => group),
      given.map(({ sender }) => sender),
      given.map(({ kind }) => kind),
      given.map(({ text }) => text),
      given.map(({ sentAt }) => sentAt),
    ],
  );
  return rowCount ?? 0;
}

/** Marks what was deleted in WhatsApp: it is not read any more. A call made of it stays. */
export async function markAcerDeleted(db: ClientBase, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) {
    return;
  }
  await db.query(
    `UPDATE acer_whatsapp_messages SET deleted_at = NOW() WHERE id = ANY($1) AND deleted_at IS NULL`,
    [ids],
  );
}

/** When the newest message kept was sent, or null before the first. */
export async function newestAcerKept(db: ClientBase): Promise<Date | null> {
  const { rows } = await db.query<{ newest: Date | null }>(
    `SELECT MAX(sent_at) AS newest FROM acer_whatsapp_messages`,
  );
  return rows[0]?.newest ?? null;
}

/** Which groups the reader found on the linked WhatsApp, as of now. */
export async function reportAcerGroups(
  db: ClientBase,
  groups: readonly { name: string; isFound: boolean }[],
): Promise<void> {
  await db.query(
    `INSERT INTO acer_whatsapp_reader (id, groups, read_at) VALUES (1, $1, NOW())
     ON CONFLICT (id) DO UPDATE SET groups = EXCLUDED.groups, read_at = EXCLUDED.read_at`,
    [JSON.stringify(groups)],
  );
}
