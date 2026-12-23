import type { PoolClient } from "pg";
import { pool } from "../../config/database.js";
import {
  findBranchOfficeCoordinates,
  findPincodeGeo,
} from "../../repositories/brandCallRepository.js";
import { HttpError } from "../../utils/httpError.js";
import { parseAcerCallsText } from "../brandCalls/acerCallParser.js";
import {
  createAcerCalls,
  previewAcerPaste,
  type AcerCallPreview,
} from "../brandCalls/brandCallService.js";
import { decideAcerCase, type AcerCaseFacts } from "./acerWhatsappRules.js";

/**
 * Makes Acer calls of what is posted in the Acer WhatsApp group (asked for on 22 Dec 2026).
 *
 * The WhatsApp reader keeps the group's messages (acer_whatsapp_messages); every minute this
 * reads the new and the edited ones with the rules of "+ Add Acer calls", and each new case is
 * saved exactly as that button saves it (createAcerCalls): an Acer call on today's report, its
 * branch picked from its district or pincode. What is not sure is left for a person
 * (acerWhatsappRules.ts). A closed or deleted case is never reopened here.
 *
 * Runs in the API, which has what createAcerCalls needs. ACER_WHATSAPP_CALLS=off stops it.
 */

const INTERVAL_MS = 60 * 1000;
/** After the API has settled, and its migrations have run. */
const INITIAL_DELAY_MS = 45 * 1000;
/** Messages read in one go; the rest the next minute. */
const BATCH = 50;
/** One API at a time, should there be two. */
const LOCK = "acer-whatsapp-calls";

interface UnreadMessage {
  id: string;
  group: string;
  sender: string;
  body: string;
  sentAt: Date;
}

export interface AcerWhatsappRun {
  messages: number;
  added: string[];
  toCheck: string[];
  /** Messages that could not be read: left unread, and tried again the next minute. */
  failed: string[];
}

let isRunning = false;
/** What was last said about a message that could not be read, so it is said once. */
const lastFailure = new Map<string, string>();
/** What was last said about a lost connection, so it is said once. */
let lastConnectionProblem = "";

/**
 * A connection that breaks while the job holds it (the database restarts) says so here. With no
 * listener the pool's client would throw it, and that would end the whole API.
 */
function onConnectionError(error: Error): void {
  const problem = messageOf(error);
  if (problem !== lastConnectionProblem) {
    console.error(`[acer-whatsapp] database connection lost: ${problem}`);
  }
  lastConnectionProblem = problem;
}

/** One look at the new messages. null: nothing was done (not ready, or already running). */
export async function runAcerWhatsappOnce(): Promise<AcerWhatsappRun | null> {
  if (isRunning) {
    return null;
  }
  isRunning = true;
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    // Kept on until the client is gone: it is closed after the run, not handed back.
    client.on("error", onConnectionError);
    if (!(await isReady(client))) {
      return null;
    }
    const { rows } = await client.query<{ isFree: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext($1)) AS "isFree"`,
      [LOCK],
    );
    if (!rows[0]?.isFree) {
      return null;
    }
    try {
      return await readUnread(client);
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [LOCK]);
    }
  } finally {
    // Closed, not handed back, and its lock goes with it. So no connection of this job waits
    // idle in the pool between runs, day and night, for a restart of the database to break.
    client?.release(true);
    isRunning = false;
  }
}

/** The tables of 074 and 076. Before their migrations have run there is nothing to do. */
async function isReady(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ isReady: boolean }>(
    `SELECT to_regclass('public.acer_whatsapp_messages') IS NOT NULL
        AND to_regclass('public.acer_whatsapp_cases') IS NOT NULL
        AND to_regclass('public.brand_calls') IS NOT NULL AS "isReady"`,
  );
  return rows[0]?.isReady === true;
}

async function readUnread(client: PoolClient): Promise<AcerWhatsappRun> {
  const run: AcerWhatsappRun = { messages: 0, added: [], toCheck: [], failed: [] };

  // A case that was for a person to check and has since been added or reopened by hand.
  await client.query(
    `UPDATE acer_whatsapp_cases AS c SET outcome = 'open', reason = '', decided_at = NOW()
     WHERE c.outcome = 'check'
       AND EXISTS (
         SELECT 1 FROM brand_calls AS b
         WHERE b.brand = 'ACER' AND b.case_id = c.case_id
           AND b.closed_at IS NULL AND b.deleted_at IS NULL
       )`,
  );

  const { rows } = await client.query<UnreadMessage>(
    `SELECT id, group_name AS "group", sender, body, sent_at AS "sentAt"
     FROM acer_whatsapp_messages
     WHERE read_at IS NULL AND deleted_at IS NULL AND body <> ''
     ORDER BY sent_at, id
     LIMIT ${BATCH}`,
  );
  for (const message of rows) {
    try {
      await readMessage(client, message, run);
    } catch (error) {
      // The database itself is gone: stop, and all of it is tried again the next minute.
      if (!(await isAlive(client))) {
        throw error;
      }
      // Left unread, to be tried again the next minute, without holding up the messages after it.
      const problem = messageOf(error);
      if (lastFailure.get(message.id) !== problem) {
        console.error(`[acer-whatsapp] message ${message.id} not read, tried again later: ${problem}`);
      }
      lastFailure.set(message.id, problem);
      run.failed.push(message.id);
      continue;
    }
    lastFailure.delete(message.id);
    // Unless it was edited meanwhile: then it is read again.
    await client.query(
      `UPDATE acer_whatsapp_messages SET read_at = NOW() WHERE id = $1 AND body = $2`,
      [message.id, message.body],
    );
    run.messages += 1;
  }
  return run;
}

async function readMessage(
  client: PoolClient,
  message: UnreadMessage,
  run: AcerWhatsappRun,
): Promise<void> {
  // Most messages hold no call; they cost no more than this.
  if (!parseAcerCallsText(message.body).calls.some(({ caseId }) => caseId)) {
    return;
  }
  let calls: AcerCallPreview[];
  try {
    ({ calls } = await previewAcerPaste(message.body));
  } catch (error) {
    // More calls than one paste may hold: a person pastes them.
    if (isRefused(error)) {
      console.error(`[acer-whatsapp] message ${message.id} not read: ${error.message}`);
      return;
    }
    throw error;
  }
  // Where each pincode is, to be sure of a branch picked from a district's name.
  const places = await findPincodeGeo(calls.map(({ pincode }) => pincode));
  const offices = places.size > 0 ? await findBranchOfficeCoordinates() : [];
  const now = new Date();
  for (const call of calls) {
    if (call.caseId) {
      await decideAndDo(client, message, call, run, { now, ...placeOf(call, places, offices) });
    }
  }
}

type PincodePlaces = Awaited<ReturnType<typeof findPincodeGeo>>;
type BranchOffices = Awaited<ReturnType<typeof findBranchOfficeCoordinates>>;

/** The case's pincode against the branch picked for it, as far as they are known. */
function placeOf(
  call: AcerCallPreview,
  places: PincodePlaces,
  offices: BranchOffices,
): Pick<AcerCaseFacts, "pincodeDistrict" | "kmToBranch"> {
  const place = places.get(call.pincode);
  const point =
    place && place.latitude !== null && place.longitude !== null
      ? { latitude: place.latitude, longitude: place.longitude }
      : null;
  const distances = point
    ? offices
        .filter(({ aspCode }) => aspCode === call.regionCode)
        .map((office) => kmBetween(point, office))
    : [];
  return {
    pincodeDistrict: place?.district || null,
    kmToBranch: distances.length > 0 ? Math.min(...distances) : null,
  };
}

/** As the crow flies. */
function kmBetween(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

async function decideAndDo(
  client: PoolClient,
  message: UnreadMessage,
  call: AcerCallPreview,
  run: AcerWhatsappRun,
  facts: AcerCaseFacts,
): Promise<void> {
  const { rows } = await client.query<{ outcome: string; sentAt: Date; brandCallId: string | null }>(
    `SELECT outcome, sent_at AS "sentAt", brand_call_id AS "brandCallId"
     FROM acer_whatsapp_cases WHERE case_id = $1`,
    [call.caseId],
  );
  const stored = rows[0];
  // A person has said to leave it; and what a newer message said stands.
  if (stored?.outcome === "dismissed" || (stored && stored.sentAt > message.sentAt)) {
    return;
  }
  const decision = decideAcerCase(call, message.sentAt, facts);
  if (decision.kind === "skip") {
    return;
  }
  // Posted again while the call made of it is open: it stays "added".
  if (decision.kind === "none" && stored?.outcome === "added" && decision.outcome === "open") {
    return;
  }

  let outcome: string;
  let reason = "";
  let brandCallId = stored?.brandCallId ?? null;
  if (decision.kind === "add") {
    try {
      const result = await createAcerCalls(
        [{ ...fieldsOf(call), regionCode: call.regionCode, sourceLine: call.sourceLine }],
        `WhatsApp (${message.group})`,
      );
      const saved = result.created[0] ?? result.reopened[0];
      // Not saved: somebody added it by hand a moment ago.
      outcome = saved ? "added" : "open";
      brandCallId = saved?.id ?? brandCallId;
    } catch (error) {
      if (!isRefused(error)) {
        throw error;
      }
      outcome = "check";
      reason = problemsOf(error);
    }
  } else if (decision.kind === "check") {
    outcome = "check";
    reason = decision.reason;
  } else {
    outcome = decision.outcome;
  }

  await client.query(
    `INSERT INTO acer_whatsapp_cases
       (case_id, message_id, group_name, sender, sent_at, fields, region_code, region_reason,
        outcome, reason, brand_call_id, decided_by, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '', NOW())
     ON CONFLICT (case_id) DO UPDATE
       SET message_id = EXCLUDED.message_id, group_name = EXCLUDED.group_name,
           sender = EXCLUDED.sender, sent_at = EXCLUDED.sent_at, fields = EXCLUDED.fields,
           region_code = EXCLUDED.region_code, region_reason = EXCLUDED.region_reason,
           outcome = EXCLUDED.outcome, reason = EXCLUDED.reason,
           brand_call_id = EXCLUDED.brand_call_id, decided_by = '', decided_at = NOW()`,
    [
      call.caseId,
      message.id,
      message.group,
      message.sender,
      message.sentAt,
      JSON.stringify({ ...fieldsOf(call), sourceLine: call.sourceLine, warnings: call.warnings }),
      call.regionCode,
      call.regionReason,
      outcome,
      reason,
      brandCallId,
    ],
  );
  if (outcome === "added" && decision.kind === "add") {
    run.added.push(call.caseId);
  } else if (outcome === "check") {
    run.toCheck.push(call.caseId);
  }
}

/** Whether the connection still answers. */
async function isAlive(client: PoolClient): Promise<boolean> {
  try {
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);

/** The call's own fields, as "+ Add Acer calls" sends them. */
function fieldsOf(call: AcerCallPreview) {
  return {
    caseId: call.caseId,
    customerName: call.customerName,
    callStatus: call.callStatus,
    serviceType: call.serviceType,
    model: call.model,
    productCategory: call.productCategory,
    serialNumber: call.serialNumber,
    issueDescription: call.issueDescription,
    warrantyStatus: call.warrantyStatus,
    fullAddress: call.fullAddress,
    pincode: call.pincode,
    altContact: call.altContact,
    primaryContact: call.primaryContact,
  };
}

/** Refused for what was sent (422), not for something gone wrong. */
const isRefused = (error: unknown): error is HttpError =>
  error instanceof HttpError && error.statusCode === 422;

function problemsOf(error: HttpError): string {
  const problems = (error.details as { problems?: unknown } | null | undefined)?.problems;
  return Array.isArray(problems) && problems.length > 0 ? problems.map(String).join(" ") : error.message;
}

function report(run: AcerWhatsappRun | null): void {
  if (!run || (run.added.length === 0 && run.toCheck.length === 0)) {
    return;
  }
  console.log(
    `[acer-whatsapp] ${run.messages} message(s) read:` +
      (run.added.length ? ` added ${run.added.join(", ")};` : "") +
      (run.toCheck.length ? ` to check ${run.toCheck.join(", ")}` : ""),
  );
}

export function startAcerWhatsappScheduler(): void {
  if (process.env.ACER_WHATSAPP_CALLS === "off") {
    console.log("[acer-whatsapp] calls from WhatsApp are off (ACER_WHATSAPP_CALLS=off)");
    return;
  }
  let lastProblem = "";
  const tick = () =>
    void runAcerWhatsappOnce().then(
      (run) => {
        lastProblem = "";
        report(run);
      },
      (error: unknown) => {
        // Said once, not every minute.
        const problem = messageOf(error);
        if (problem !== lastProblem) {
          console.error(`[acer-whatsapp] failed, tried again every minute: ${problem}`);
        }
        lastProblem = problem;
      },
    );
  setTimeout(tick, INITIAL_DELAY_MS).unref();
  setInterval(tick, INTERVAL_MS).unref();
  console.log(`[acer-whatsapp] calls from WhatsApp: read every ${INTERVAL_MS / 1000} s`);
}
