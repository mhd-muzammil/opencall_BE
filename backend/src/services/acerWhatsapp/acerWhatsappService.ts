import { query } from "../../config/database.js";
import { findBrandCallsByCaseIds } from "../../repositories/brandCallRepository.js";
import { badRequest, notFound } from "../../utils/httpError.js";
import { regionList } from "../brandCalls/brandCallService.js";

/**
 * The Acer cases from WhatsApp as the "From WhatsApp" button on the Acer tab shows them: those
 * left for a person to check, and those added by themselves today. A case is added or reopened
 * from there through the usual POST /brand-calls/acer; leaving one is a dismiss.
 */

/** The call as read from its line, as "+ Add Acer calls" reads it. */
export interface AcerWhatsappFields {
  caseId: string;
  customerName: string;
  callStatus: string;
  serviceType: string;
  model: string;
  productCategory: string;
  serialNumber: string;
  issueDescription: string;
  warrantyStatus: string;
  fullAddress: string;
  pincode: string;
  altContact: string;
  primaryContact: string;
  sourceLine: string;
  warnings: string[];
}

export interface AcerWhatsappCase {
  caseId: string;
  group: string;
  sender: string;
  sentAt: string;
  /** Why it was not added by itself. */
  reason: string;
  regionCode: string;
  regionReason: string;
  fields: AcerWhatsappFields;
  /** The call it is in OpenCall, closed or deleted, if it is one. */
  existing: { createdAt: string; closedAt: string | null; deletedAt: string | null } | null;
}

export interface AcerWhatsappAdded {
  caseId: string;
  customerName: string;
  regionCode: string;
  sender: string;
  sentAt: string;
  addedAt: string;
}

export interface AcerWhatsappOverview {
  /** False until migration 076 has run. */
  isReady: boolean;
  toCheck: AcerWhatsappCase[];
  /** Added by themselves today (India time), newest first. */
  addedToday: AcerWhatsappAdded[];
  /** What the WhatsApp reader last said about the group; null before it has read it once. */
  reader: { groups: { name: string; isFound: boolean }[]; readAt: string } | null;
  regions: { code: string; name: string }[];
}

const TO_CHECK_SHOWN = 100;

export async function getAcerWhatsappOverview(): Promise<AcerWhatsappOverview> {
  const regions = regionList();
  if (!(await isReady())) {
    return { isReady: false, toCheck: [], addedToday: [], reader: null, regions };
  }

  const [checks, added, readers] = await Promise.all([
    query<Omit<AcerWhatsappCase, "existing">>(
      `SELECT case_id AS "caseId", group_name AS "group", sender,
              to_json(sent_at)#>>'{}' AS "sentAt", reason, region_code AS "regionCode",
              region_reason AS "regionReason", fields
       FROM acer_whatsapp_cases
       WHERE outcome = 'check'
       ORDER BY sent_at DESC
       LIMIT ${TO_CHECK_SHOWN}`,
    ),
    query<AcerWhatsappAdded>(
      `SELECT case_id AS "caseId", COALESCE(fields->>'customerName', '') AS "customerName",
              region_code AS "regionCode", sender, to_json(sent_at)#>>'{}' AS "sentAt",
              to_json(decided_at)#>>'{}' AS "addedAt"
       FROM acer_whatsapp_cases
       WHERE outcome = 'added'
         AND decided_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
       ORDER BY decided_at DESC
       LIMIT 200`,
    ),
    query<{ groups: { name: string; isFound: boolean }[]; readAt: string | null }>(
      `SELECT groups, to_json(read_at)#>>'{}' AS "readAt" FROM acer_whatsapp_reader WHERE id = 1`,
    ),
  ]);

  const onFile = new Map(
    (await findBrandCallsByCaseIds("ACER", checks.rows.map(({ caseId }) => caseId))).map(
      (call) => [call.caseId, call],
    ),
  );
  const toCheck: AcerWhatsappCase[] = [];
  for (const row of checks.rows) {
    const call = onFile.get(row.caseId);
    // Added or reopened by hand since: open now, and no longer to check.
    if (call && !call.closedAt && !call.deletedAt) {
      continue;
    }
    toCheck.push({
      ...row,
      existing: call
        ? { createdAt: call.createdAt, closedAt: call.closedAt, deletedAt: call.deletedAt }
        : null,
    });
  }

  const reader = readers.rows[0];
  return {
    isReady: true,
    toCheck,
    addedToday: added.rows,
    reader: reader?.readAt ? { groups: reader.groups, readAt: reader.readAt } : null,
    regions,
  };
}

/** Leaves a case: it is not shown again, even when it is posted again. */
export async function dismissAcerWhatsappCase(
  rawCaseId: unknown,
  actor: string,
): Promise<{ caseId: string }> {
  // The id exactly as it is kept, which is as it was read from WhatsApp. A case waits here just
  // because its id is not one that can be saved ("*1931804C*" in WhatsApp bold, "SL NO"), so the
  // id is not checked against the Case ID rules, and not changed: it would then match no case.
  const caseId = typeof rawCaseId === "string" ? rawCaseId : "";
  if (!caseId || caseId.length > 2000) {
    throw badRequest("Unknown case.", { field: "caseId" });
  }
  const { rowCount } = await query(
    `UPDATE acer_whatsapp_cases SET outcome = 'dismissed', decided_by = $2, decided_at = NOW()
     WHERE case_id = $1 AND outcome = 'check'`,
    [caseId, actor],
  );
  if (!rowCount) {
    throw notFound(`Case ${caseId} is not waiting to be checked.`);
  }
  return { caseId };
}

async function isReady(): Promise<boolean> {
  const { rows } = await query<{ isReady: boolean }>(
    `SELECT to_regclass('public.acer_whatsapp_cases') IS NOT NULL
        AND to_regclass('public.acer_whatsapp_reader') IS NOT NULL AS "isReady"`,
  );
  return rows[0]?.isReady === true;
}
