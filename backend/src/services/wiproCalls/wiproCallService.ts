import { classifyProductivityStatus } from "@opencall/shared";
import type { QueryResultRow } from "pg";
import { z } from "zod";
import { query } from "../../config/database.js";
import { notFound, unprocessableEntity } from "../../utils/httpError.js";
import type { Detail } from "./wiproMessage.js";
import type { GroupState, ReaderState } from "./wiproStore.js";

/**
 * The Wipro tab of the Open Call Report: the calls raised in two WhatsApp groups, which a
 * reader of its own keeps in the database (wiproStore.ts), and the work done on them here.
 */

const PAGE_SIZE = 50;

export interface WiproMessage {
  id: string;
  group: string;
  sender: string;
  /** WhatsApp's name for it: "chat" is text, others are "image", "document", "ptt"… */
  kind: string;
  text: string;
  sentAt: string;
  isDeleted: boolean;
}

export interface WiproCall {
  id: string;
  ticketId: string;
  group: string;
  raisedAt: string;
  raisedBy: string;
  problem: string;
  customer: string;
  phone: string;
  address: string;
  engineer: string;
  status: string;
  remarks: string;
  closedAt: string | null;
  closedBy: string;
}

export interface WiproCallRow extends WiproCall {
  messageCount: number;
  lastMessage: WiproMessage;
}

export interface WiproCallDetails extends WiproCall {
  /** What the message says, label by label. */
  details: Detail[];
  /** Everything written about the call, the oldest first. */
  messages: WiproMessage[];
}

export interface WiproReader {
  /** "never": it has not been started yet. "silent": it no longer reports. */
  state: ReaderState | "never" | "silent";
  detail: string;
  /** The number that is linked. */
  phone: string;
  groups: GroupState[];
  reportedAt: string | null;
  linkCode: string | null;
  /** The number the last code was asked for. */
  linkPhone: string;
  /** A code was asked for, and the reader has not taken it up yet. */
  isLinkRequested: boolean;
}

export interface WiproCounts {
  open: number;
  closed: number;
}

export interface WiproCallList {
  counts: WiproCounts;
  reader: WiproReader;
  /** The newest first. Empty in the "messages" view. */
  calls: WiproCallRow[];
  /** Messages that name no ticket, in the "messages" view. */
  messages: WiproMessage[];
  page: number;
  pages: number;
}

/** A moment as text, the way JSON has it. */
const moment = (column: string) => `to_json(${column})#>>'{}'`;

const CALL = `c.id, c.ticket_id AS "ticketId", c.group_name AS "group",
  ${moment("c.raised_at")} AS "raisedAt", c.raised_by AS "raisedBy",
  c.problem, c.customer, c.phone, c.address, c.engineer, c.status, c.remarks,
  ${moment("c.closed_at")} AS "closedAt", c.closed_by AS "closedBy"`;

const MESSAGE = `m.id, m.group_name AS "group", m.sender, m.kind, m.body AS text,
  ${moment("m.sent_at")} AS "sentAt", m.deleted_at IS NOT NULL AS "isDeleted"`;

const ITS_MESSAGES = `FROM wipro_messages m WHERE m.ticket_ids @> ARRAY[c.ticket_id]`;

const VIEWS = {
  open: "c.closed_at IS NULL",
  closed: "c.closed_at IS NOT NULL",
  all: "TRUE",
};

/**
 * Where a call stands in the message that raised it, so that the calls of one sheet are listed
 * in its order of rows: the place of its number as a cell of its own (TAB or line apart), 0
 * when it is not one. Calls of different messages are apart already by when they were raised.
 */
const ROW_IN_MESSAGE = `(SELECT strpos(
     E'\\n' || regexp_replace(upper(m.body), '[ \\r]*[\\t\\n][ \\r]*', E'\\n', 'g') || E'\\n',
     E'\\n' || c.ticket_id || E'\\n')
   FROM wipro_messages m WHERE m.ticket_ids @> ARRAY[c.ticket_id] ORDER BY m.sent_at, m.id LIMIT 1)`;

const ListQuery = z.object({
  view: z.enum(["open", "closed", "all", "messages"]).catch("open"),
  search: z
    .string()
    .catch("")
    .transform((text) => text.trim().slice(0, 100)),
  page: z.coerce.number().int().min(1).catch(1),
});

/** `input` is as it came with the request. */
export async function listWiproCalls(input: unknown): Promise<WiproCallList> {
  const { view, search, page } = ListQuery.parse(input);
  /** "" finds everything. */
  const pattern = search && `%${search.replace(/[\\%_]/g, "\\$&")}%`;

  const counts = await countWiproCalls();
  const reader = await readReader();
  if (view === "messages") {
    const { rows, ...pager } = await readPage<WiproMessage>(
      MESSAGE,
      `FROM wipro_messages m WHERE m.ticket_ids = '{}'
         AND ($1 = '' OR m.body ILIKE $1 OR m.sender ILIKE $1)`,
      "m.sent_at DESC, m.id",
      [pattern],
      page,
    );
    return { counts, reader, calls: [], messages: rows, ...pager };
  }

  const { rows, ...pager } = await readPage<WiproCallRow>(
    `${CALL},
     (SELECT count(*)::int ${ITS_MESSAGES}) AS "messageCount",
     (SELECT to_json(last) FROM
       (SELECT ${MESSAGE} ${ITS_MESSAGES} ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) last
     ) AS "lastMessage"`,
    `FROM wipro_calls c WHERE ${VIEWS[view]}
       AND ($1 = '' OR concat_ws(' ', c.ticket_id, c.engineer, c.status, c.remarks) ILIKE $1
         OR EXISTS (SELECT 1 ${ITS_MESSAGES} AND (m.body ILIKE $1 OR m.sender ILIKE $1)))`,
    `${view === "closed" ? "c.closed_at" : "c.raised_at"} DESC, ${ROW_IN_MESSAGE}, c.ticket_id DESC`,
    [pattern],
    page,
  );
  return { counts, reader, calls: rows, messages: [], ...pager };
}

export async function countWiproCalls(): Promise<WiproCounts> {
  const { rows } = await query<WiproCounts>(
    `SELECT (count(*) FILTER (WHERE closed_at IS NULL))::int AS open,
            (count(closed_at))::int AS closed
     FROM wipro_calls`,
  );
  return rows[0]!;
}

export async function getWiproCall(id: unknown): Promise<WiproCallDetails> {
  const { rows } = await query<WiproCall & { details: Detail[] }>(
    `SELECT ${CALL}, c.details FROM wipro_calls c WHERE c.id = $1`,
    [z.string().uuid().parse(id)],
  );
  const [call] = rows;
  if (!call) {
    throw notFound("That Wipro call does not exist.");
  }
  const { rows: messages } = await query<WiproMessage>(
    `SELECT ${MESSAGE} FROM wipro_messages m WHERE m.ticket_ids @> ARRAY[$1] ORDER BY m.sent_at, m.id`,
    [call.ticketId],
  );
  return { ...call, messages };
}

const Change = z
  .object({
    engineer: z.string().trim().max(200),
    status: z.string().trim().max(200),
    remarks: z.string().trim().max(2000),
    /** true closes the call and false reopens it. */
    closed: z.boolean(),
  })
  .partial()
  .strict();

/** Changes what `input` names and leaves the rest of the call as it is. */
export async function updateWiproCall(
  id: unknown,
  input: unknown,
  actor: string,
): Promise<WiproCallDetails> {
  const change = Change.parse(input);
  const call = await getWiproCall(id);
  // As with Acer calls, a closing status closes the call too, and a reopened one loses it.
  const closed = change.closed ?? (isClosing(change.status) || null);
  const status = change.status ?? (closed === false && isClosing(call.status) ? "" : null);
  await query(
    `UPDATE wipro_calls
     SET engineer = COALESCE($2, engineer),
         status = COALESCE($3, status),
         remarks = COALESCE($4, remarks),
         closed_at = CASE $5::boolean WHEN TRUE THEN COALESCE(closed_at, NOW())
                                      WHEN FALSE THEN NULL ELSE closed_at END,
         closed_by = CASE WHEN $5::boolean AND closed_at IS NULL THEN $6
                          WHEN NOT $5::boolean THEN '' ELSE closed_by END,
         updated_at = NOW(), updated_by = $6
     WHERE id = $1`,
    [call.id, change.engineer ?? null, status, change.remarks ?? null, closed, actor],
  );
  return getWiproCall(call.id);
}

const isClosing = (status = ""): boolean => classifyProductivityStatus(status) === "CLOSED";

export async function readReader(): Promise<WiproReader> {
  const { rows } = await query<WiproReader>(
    `SELECT CASE WHEN reported_at IS NULL THEN 'never'
                 WHEN reported_at < NOW() - INTERVAL '5 minutes' THEN 'silent'
                 ELSE state END AS state,
            detail, phone, groups, ${moment("reported_at")} AS "reportedAt", link_code AS "linkCode", link_phone AS "linkPhone",
            COALESCE(link_requested_at > NOW() - INTERVAL '2 minutes', FALSE) AS "isLinkRequested"
     FROM wipro_reader WHERE id = 1`,
  );
  return rows[0]!;
}

/** Has the reader ask WhatsApp for the code that links it to this number. */
export async function requestLinkCode(input: unknown): Promise<WiproReader> {
  const { phone } = z.object({ phone: z.string() }).parse(input);
  const digits = phone.replace(/\D/g, "").replace(/^0+/, "");
  // Indian numbers are usually typed without the country code.
  const number = digits.length === 10 ? `91${digits}` : digits;
  if (!/^\d{11,15}$/.test(number)) {
    throw unprocessableEntity("Type the whole WhatsApp number, ten digits for an Indian one.");
  }
  await query(`UPDATE wipro_reader SET link_phone = $1, link_requested_at = NOW() WHERE id = 1`, [
    number,
  ]);
  return readReader();
}

/** `page` is brought back to the last one when the list has become shorter. */
async function readPage<T extends QueryResultRow>(
  columns: string,
  from: string,
  order: string,
  params: readonly unknown[],
  page: number,
): Promise<{ rows: T[]; page: number; pages: number }> {
  const { rows: counted } = await query<{ total: number }>(`SELECT count(*)::int AS total ${from}`, params);
  const pages = Math.max(1, Math.ceil((counted[0]?.total ?? 0) / PAGE_SIZE));
  const shown = Math.min(page, pages);
  const { rows } = await query<T>(
    `SELECT ${columns} ${from} ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET ${(shown - 1) * PAGE_SIZE}`,
    params,
  );
  return { rows, page: shown, pages };
}
