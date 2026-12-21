import type { PoolClient } from "pg";
import {
  likeContains,
  PHONE_LENGTH,
  type CustomerCheckTerms,
} from "../services/customerCheck/customerCheckSearchTerms.js";
import type { DayRow } from "../services/customerCheck/customerCheckHistory.js";
import type {
  CaseSibling,
  ClosureEntry,
  StatusRow,
} from "../services/customerCheck/customerCheckStatus.js";
import { CLOSED_BY_NAME, closedByText, JOIN_CLOSED_BY } from "./acerClosedBy.js";

/**
 * Everything the Customer Check Status page reads. It writes nothing, and it runs on the
 * read-only connection customerCheckConnection hands out.
 *
 * daily_call_plan_report_rows holds one row per call for EVERY report, and a report is made
 * each time FieldEZ's file changes (about every 15 minutes), so one call has thousands of
 * rows. Hence the two rules here: search only the newest report, and never read all the rows
 * of a call that is still in it.
 */

/** Which of these tables this database has. A deploy can run before its migration. */
export async function findExistingTables(
  client: PoolClient,
  names: readonly string[],
): Promise<Set<string>> {
  const result = await client.query<{ name: string }>(
    `SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass('public.' || name) IS NOT NULL`,
    [[...names]],
  );
  return new Set(result.rows.map((row) => row.name));
}

// ---------------------------------------------------------------- the newest report

export interface ReportRef {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  /** ISO. */
  madeAt: string;
}

/** The report the Records page opens on (the same choice quotationDraftRepository makes). */
export async function findNewestReport(client: PoolClient): Promise<ReportRef | null> {
  const result = await client.query<{ id: string; date: string; made_at: string }>(
    `
      SELECT r.id::text, r.report_date::text AS date, to_json(r.created_at)#>>'{}' AS made_at
        FROM report_history_sessions s
        JOIN daily_call_plan_reports r ON r.id = s.daily_call_plan_report_id
       WHERE s.status = 'COMPLETED'
         AND r.report_date <= ((NOW() AT TIME ZONE 'UTC') + INTERVAL '1 day')::date
       ORDER BY r.report_date DESC, s.updated_at DESC, s.created_at DESC
       LIMIT 1
    `,
  );
  const row = result.rows[0];
  return row ? { id: row.id, date: row.date, madeAt: row.made_at } : null;
}

// ---------------------------------------------------------------- report rows

/** One call as a report row has it. */
export interface CallRow extends StatusRow {
  flexStatusDays: number | null;
  /** ISO. */
  createdAt: string | null;
  customerName: string;
  accountName: string;
  customerType: string;
  phone: string;
  email: string;
  location: string;
  workLocation: string;
  product: string;
  productLine: string;
  serial: string;
  part: string;
  engineer: string;
  otcCode: string;
  segment: string;
  remarks: string;
  notes: string;
  rca: string;
}

interface CallDbRow {
  ticket_id: string;
  case_id: string | null;
  serial_no: number;
  change_type: string | null;
  same_day_closed: boolean;
  flex_status: string | null;
  flex_status_unchanged_days: number | null;
  rtpl_status: string | null;
  evening_rtpl_status: string | null;
  created_time: string | null;
  customer_name: string | null;
  account_name: string | null;
  customer_type: string | null;
  contact: string | null;
  customer_mail: string | null;
  location: string | null;
  work_location: string | null;
  product: string | null;
  product_line_name: string | null;
  product_serial_no: string | null;
  part: string | null;
  engineer: string | null;
  wo_otc_code: string | null;
  segment: string | null;
  remarks: string | null;
  manual_notes: string | null;
  rca: string | null;
}

const CALL_COLUMNS = `
  r.ticket_id, r.case_id, r.serial_no, r.change_type::text AS change_type, r.same_day_closed,
  r.flex_status, r.flex_status_unchanged_days, r.rtpl_status, r.evening_rtpl_status,
  to_json(r.case_created_time)#>>'{}' AS created_time, r.customer_name, r.account_name,
  r.customer_type, r.contact, r.customer_mail, r.location, r.work_location, r.product,
  r.product_line_name, r.product_serial_no, r.part, r.engineer, r.wo_otc_code, r.segment,
  r.remarks, r.manual_notes, r.rca
`;

const text = (value: string | null): string => (value ?? "").trim();

function mapCall(row: CallDbRow): CallRow {
  return {
    ticketId: row.ticket_id.trim(),
    caseId: text(row.case_id),
    serialNo: row.serial_no,
    changeType: row.change_type,
    sameDayClosed: row.same_day_closed,
    flexStatus: row.flex_status,
    flexStatusDays: row.flex_status_unchanged_days,
    rtplStatus: row.rtpl_status,
    eveningRtplStatus: row.evening_rtpl_status,
    createdAt: row.created_time,
    customerName: text(row.customer_name),
    accountName: text(row.account_name),
    customerType: text(row.customer_type),
    phone: text(row.contact),
    email: text(row.customer_mail),
    location: text(row.location),
    workLocation: text(row.work_location),
    product: text(row.product),
    productLine: text(row.product_line_name),
    serial: text(row.product_serial_no),
    part: text(row.part),
    engineer: text(row.engineer),
    otcCode: text(row.wo_otc_code),
    segment: text(row.segment),
    remarks: text(row.remarks),
    notes: text(row.manual_notes),
    rca: text(row.rca),
  };
}

/** WO, Case ID and serial stripped to letters and digits, the way a typed id is. */
const idKeySql = (column: string): string =>
  `regexp_replace(UPPER(COALESCE(${column}, '')), '[^A-Z0-9]', '', 'g')`;
const phoneKeySql = (column: string): string =>
  `regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g')`;
const mailKeySql = (column: string): string => `LOWER(TRIM(COALESCE(${column}, '')))`;

/** Limits rows to the ASP codes in this parameter; a null parameter means every region. */
const scopeSql = (parameter: string): string =>
  `(${parameter}::text[] IS NULL
     OR UPPER(TRIM(COALESCE(r.work_location, ''))) = ANY(${parameter}::text[]))`;

/** What a search result matched on, best first; the SQL below returns the position. */
const MATCH_LABELS = [
  "WO",
  "Case ID",
  "Serial No",
  "Phone",
  "Email",
  "WO",
  "Case ID",
  "Serial No",
  "Phone",
  "Name",
  "Email",
] as const;

export interface SearchHit {
  row: CallRow;
  matchedOn: string;
}

/** Searches one report. `total` counts every match, `hits` holds the first `limit`. */
export async function searchReport(
  client: PoolClient,
  input: {
    reportId: string;
    terms: CustomerCheckTerms;
    aspCodes: readonly string[] | null;
    limit: number;
  },
): Promise<{ hits: SearchHit[]; total: number }> {
  const { reportId, terms, aspCodes, limit } = input;
  const result = await client.query<CallDbRow & { rank: number; total: string }>(
    `
      WITH calls AS (
        SELECT ${CALL_COLUMNS},
               ${idKeySql("r.ticket_id")} AS ticket_key,
               ${idKeySql("r.case_id")} AS case_key,
               ${idKeySql("r.product_serial_no")} AS serial_key,
               ${phoneKeySql("r.contact")} AS phone_key,
               ${mailKeySql("r.customer_mail")} AS mail_key,
               LOWER(CONCAT_WS(' ', r.customer_name, r.account_name)) AS name_key
          FROM daily_call_plan_report_rows r
         WHERE r.report_id = $1 AND NOT r.is_excluded AND ${scopeSql("$2")}
      ),
      ranked AS (
        SELECT c.*,
               CASE
                 WHEN c.ticket_key IN ($3::text, 'WO' || $3::text, 'ACER' || $3::text) THEN 1
                 WHEN c.case_key = $3::text THEN 2
                 WHEN c.serial_key = $3::text THEN 3
                 WHEN LENGTH($4::text) = ${PHONE_LENGTH}
                      AND RIGHT(c.phone_key, ${PHONE_LENGTH}) = $4::text THEN 4
                 WHEN c.mail_key = $5::text THEN 5
                 WHEN c.ticket_key LIKE $6::text THEN 6
                 WHEN c.case_key LIKE $6::text THEN 7
                 WHEN c.serial_key LIKE $6::text THEN 8
                 WHEN c.phone_key LIKE $7::text THEN 9
                 WHEN CARDINALITY($8::text[]) > 0 AND c.name_key LIKE ALL ($8::text[]) THEN 10
                 WHEN c.mail_key LIKE $9::text THEN 11
               END AS rank
          FROM calls c
      )
      SELECT *, COUNT(*) OVER () AS total
        FROM ranked
       WHERE rank IS NOT NULL
       ORDER BY rank,
                (change_type IS NOT DISTINCT FROM 'CLOSED' OR same_day_closed),
                created_time DESC NULLS LAST,
                ticket_id
       LIMIT $10
    `,
    [
      reportId,
      aspCodes ? [...aspCodes] : null,
      terms.idKey,
      terms.phoneDigits,
      terms.email,
      terms.idKey ? likeContains(terms.idKey) : null,
      terms.phoneDigits ? likeContains(terms.phoneDigits) : null,
      terms.nameWords.map(likeContains),
      terms.email ? likeContains(terms.email) : null,
      limit,
    ],
  );
  return {
    hits: result.rows.map((row) => ({
      row: mapCall(row),
      matchedOn: MATCH_LABELS[row.rank - 1] ?? "",
    })),
    total: Number(result.rows[0]?.total ?? 0),
  };
}

/**
 * Whether the report has a call with exactly this WO, Case ID or serial, whoever may see it
 * and even if its row was removed. Decides whether older reports are worth searching.
 */
export async function reportHasId(
  client: PoolClient,
  reportId: string,
  idKey: string,
): Promise<boolean> {
  const result = await client.query<{ found: boolean }>(
    `
      SELECT EXISTS (
        SELECT 1 FROM daily_call_plan_report_rows r
         WHERE r.report_id = $1
           AND ($2::text IN (${idKeySql("r.case_id")}, ${idKeySql("r.product_serial_no")})
                OR ${idKeySql("r.ticket_id")} IN ($2::text, 'WO' || $2::text, 'ACER' || $2::text))
      ) AS found
    `,
    [reportId, idKey],
  );
  return result.rows[0]?.found === true;
}

export type LookedUpCall =
  | { found: "ROW"; row: CallRow }
  /** Somebody removed the call's row from this report. */
  | { found: "REMOVED" }
  | { found: "NOTHING" };

/** The call's row in one report. */
export async function findCallInReport(
  client: PoolClient,
  reportId: string,
  ticketId: string,
): Promise<LookedUpCall> {
  const result = await client.query<CallDbRow & { is_excluded: boolean }>(
    // `|| ''` keeps the index on UPPER(TRIM(ticket_id)) out of it. That index leads to every
    // report's copy of the call; reading this one report, which every page has just read, is
    // the quicker way to a single row.
    `
      SELECT ${CALL_COLUMNS}, r.is_excluded
        FROM daily_call_plan_report_rows r
       WHERE r.report_id = $1 AND UPPER(TRIM(r.ticket_id)) || '' = $2
       ORDER BY r.is_excluded, r.serial_no
       LIMIT 1
    `,
    [reportId, ticketId],
  );
  const row = result.rows[0];
  if (!row) {
    return { found: "NOTHING" };
  }
  return row.is_excluded ? { found: "REMOVED" } : { found: "ROW", row: mapCall(row) };
}

export interface OlderCall {
  row: CallRow;
  report: ReportRef;
}

/**
 * The last copy of calls that are missing from the newest report, by exact WO, Case ID or
 * serial. It reads every copy of the calls it finds, so it is only for a search the newest
 * report could not answer.
 *
 * The last copy decides who may see the call: a region the call has since left may not.
 *
 * Two things keep it off a scan of the whole table. Each condition is written exactly as its
 * index is (migrations 039 and 059); "TRIM(COALESCE(...))", say, matches none. And the full
 * rows are fetched last, once the LIMIT has left only a few to fetch.
 */
export async function findCallsInOlderReports(
  client: PoolClient,
  input: {
    ticketIds: readonly string[];
    caseId?: string;
    serial?: string;
    aspCodes: readonly string[] | null;
    limit: number;
  },
): Promise<OlderCall[]> {
  const copyColumns = `
    r.id, r.report_id, UPPER(TRIM(r.ticket_id)) AS ticket, r.serial_no, r.work_location,
    r.is_excluded
  `;
  const result = await client.query<
    CallDbRow & { report_id: string; report_date: string; report_made_at: string }
  >(
    `
      WITH copies AS (
        SELECT ${copyColumns} FROM daily_call_plan_report_rows r
         WHERE UPPER(TRIM(r.ticket_id)) = ANY($1::text[])
        UNION ALL
        SELECT ${copyColumns} FROM daily_call_plan_report_rows r WHERE r.case_id = $2::text
        UNION ALL
        SELECT ${copyColumns} FROM daily_call_plan_report_rows r
         WHERE UPPER(TRIM(r.product_serial_no)) = $3::text
           AND r.product_serial_no IS NOT NULL AND TRIM(r.product_serial_no) <> ''
      ),
      last_copies AS (
        SELECT DISTINCT ON (c.ticket)
               c.id, c.ticket, c.work_location, c.is_excluded,
               rep.id AS report_id, rep.report_date, rep.created_at AS report_made_at
          FROM copies c
          JOIN daily_call_plan_reports rep ON rep.id = c.report_id
         WHERE EXISTS (SELECT 1 FROM report_history_sessions s
                        WHERE s.daily_call_plan_report_id = rep.id AND s.status = 'COMPLETED')
         ORDER BY c.ticket, rep.report_date DESC, rep.created_at DESC, c.is_excluded, c.serial_no
      ),
      wanted AS (
        SELECT * FROM last_copies r
         WHERE NOT r.is_excluded AND ${scopeSql("$4")}
         ORDER BY r.report_date DESC, r.ticket
         LIMIT $5
      )
      SELECT ${CALL_COLUMNS}, w.report_id::text, w.report_date::text,
             to_json(w.report_made_at)#>>'{}' AS report_made_at
        FROM wanted w
        JOIN daily_call_plan_report_rows r ON r.id = w.id
       ORDER BY w.report_date DESC, w.ticket
    `,
    [
      [...input.ticketIds],
      input.caseId ?? null,
      input.serial ?? null,
      input.aspCodes ? [...input.aspCodes] : null,
      input.limit,
    ],
  );
  return result.rows.map((row) => ({
    row: mapCall(row),
    report: { id: row.report_id, date: row.report_date, madeAt: row.report_made_at },
  }));
}

export interface RelatedCall {
  row: CallRow;
  /** What the two calls share. */
  matchedOn: string[];
}

/** Other calls in the report with the same case, serial, phone or e-mail. */
export async function findRelatedCalls(
  client: PoolClient,
  input: {
    reportId: string;
    ticketId: string;
    caseId: string | null;
    serialKey: string | null;
    phoneDigits: string | null;
    email: string | null;
    aspCodes: readonly string[] | null;
    limit: number;
  },
): Promise<{ calls: RelatedCall[]; total: number }> {
  const result = await client.query<
    CallDbRow & {
      same_case: boolean;
      same_serial: boolean;
      same_phone: boolean;
      same_email: boolean;
      total: string;
    }
  >(
    // `IS TRUE` because comparing with a null parameter ("this call has no phone") is null.
    `
      WITH calls AS (
        SELECT ${CALL_COLUMNS},
               (UPPER(TRIM(COALESCE(r.case_id, ''))) = $4::text) IS TRUE AS same_case,
               (${idKeySql("r.product_serial_no")} = $5::text) IS TRUE AS same_serial,
               (RIGHT(${phoneKeySql("r.contact")}, ${PHONE_LENGTH}) = $6::text) IS TRUE
                 AS same_phone,
               (${mailKeySql("r.customer_mail")} = $7::text) IS TRUE AS same_email
          FROM daily_call_plan_report_rows r
         WHERE r.report_id = $1 AND NOT r.is_excluded AND ${scopeSql("$2")}
           AND UPPER(TRIM(r.ticket_id)) <> $3
      )
      SELECT *, COUNT(*) OVER () AS total
        FROM calls
       WHERE same_case OR same_serial OR same_phone OR same_email
       ORDER BY same_case DESC, same_serial DESC, same_phone DESC,
                created_time DESC NULLS LAST, ticket_id
       LIMIT $8
    `,
    [
      input.reportId,
      input.aspCodes ? [...input.aspCodes] : null,
      input.ticketId,
      input.caseId,
      input.serialKey,
      input.phoneDigits,
      input.email,
      input.limit,
    ],
  );
  return {
    calls: result.rows.map((row) => ({
      row: mapCall(row),
      matchedOn: [
        row.same_case && "Case ID",
        row.same_serial && "Serial No",
        row.same_phone && "Phone",
        row.same_email && "Email",
      ].filter((label): label is string => typeof label === "string"),
    })),
    total: Number(result.rows[0]?.total ?? 0),
  };
}

// ---------------------------------------------------------------- closing details

export async function findClosures(
  client: PoolClient,
  ticketIds: readonly string[],
  caseIds: readonly string[],
): Promise<ClosureEntry[]> {
  const result = await client.query<{
    wo_id: string;
    case_id: string;
    closed_on: string | null;
    closure_status: string;
    status_remarks: string;
    failure_code: string;
    resolution_comments: string;
  }>(
    `
      SELECT wo_id, case_id, COALESCE(closed_on, closure_date)::text AS closed_on,
             closure_status, status_remarks, failure_code, resolution_comments
        FROM case_closure_dates
       WHERE (wo_id <> '' AND wo_id = ANY($1::text[]))
          OR (case_id <> '' AND case_id = ANY($2::text[]))
    `,
    [[...ticketIds], [...caseIds]],
  );
  return result.rows.map((row) => ({
    woId: row.wo_id,
    caseId: row.case_id,
    closedOn: row.closed_on,
    status: row.closure_status,
    statusRemarks: row.status_remarks,
    failureCode: row.failure_code,
    resolution: row.resolution_comments,
  }));
}

/** The report's rows on these cases, and the rows of these WOs: see pickClosure. */
export async function findCaseSiblings(
  client: PoolClient,
  reportId: string,
  caseIds: readonly string[],
  ticketIds: readonly string[],
): Promise<CaseSibling[]> {
  const result = await client.query<{
    ticket_id: string;
    case_id: string | null;
    serial_no: number;
  }>(
    `
      SELECT r.ticket_id, r.case_id, r.serial_no
        FROM daily_call_plan_report_rows r
       WHERE r.report_id = $1 AND NOT r.is_excluded
         AND (UPPER(TRIM(COALESCE(r.case_id, ''))) = ANY($2::text[])
              OR UPPER(TRIM(r.ticket_id)) || '' = ANY($3::text[]))
    `,
    [reportId, [...caseIds], [...ticketIds]],
  );
  return result.rows.map((row) => ({
    ticketId: row.ticket_id,
    caseId: row.case_id ?? "",
    serialNo: row.serial_no,
  }));
}

export interface AcerCall {
  ticketId: string;
  closedAt: string | null;
  closedStatus: string | null;
  /** The login that set the closed status, by name. */
  closedBy: string | null;
  reopenedAt: string | null;
  serviceType: string;
  issueDescription: string;
  warrantyStatus: string;
  fullAddress: string;
  pincode: string;
  altContact: string;
}

export async function findAcerCalls(
  client: PoolClient,
  ticketIds: readonly string[],
): Promise<AcerCall[]> {
  const result = await client.query<{
    ticket_id: string;
    closed_at: string | null;
    closed_status: string | null;
    closed_by: string | null;
    closed_by_name: string | null;
    reopened_at: string | null;
    service_type: string;
    issue_description: string;
    warranty_status: string;
    full_address: string;
    pincode: string;
    alt_contact: string;
  }>(
    `
      SELECT b.ticket_id, to_json(b.closed_at)#>>'{}' AS closed_at, b.closed_status, b.closed_by,
             ${CLOSED_BY_NAME} AS closed_by_name,
             to_json(b.reopened_at)#>>'{}' AS reopened_at, b.service_type, b.issue_description,
             b.warranty_status, b.full_address, b.pincode, b.alt_contact
        FROM brand_calls b
        ${JOIN_CLOSED_BY}
       WHERE b.ticket_id = ANY($1::text[]) AND b.deleted_at IS NULL
    `,
    [[...ticketIds]],
  );
  return result.rows.map((row) => ({
    ticketId: row.ticket_id,
    closedAt: row.closed_at,
    closedStatus: row.closed_status,
    closedBy: closedByText(row),
    reopenedAt: row.reopened_at,
    serviceType: row.service_type.trim(),
    issueDescription: row.issue_description.trim(),
    warrantyStatus: row.warranty_status.trim(),
    fullAddress: row.full_address.trim(),
    pincode: row.pincode.trim(),
    altContact: row.alt_contact.trim(),
  }));
}

// ---------------------------------------------------------------- FieldEZ's own file

export interface FieldezFileRow {
  /** ISO: when the file holding this row was uploaded. */
  uploadedAt: string;
  customerAddress: string | null;
  commonAddress: string | null;
  customerCity: string | null;
  customerState: string | null;
  customerPincode: string | null;
  partDescription: string | null;
  /** The whole line, under FieldEZ's own column names. */
  cells: Record<string, unknown>;
}

/** More rows than one call has parts (7 at most in the files checked). */
const MAX_PART_ROWS = 25;

/** The call's rows in the last FieldEZ file that listed it: one per part. */
export async function findFieldezFileRows(
  client: PoolClient,
  ticketKey: string,
): Promise<FieldezFileRow[]> {
  const result = await client.query<{
    upload_batch_id: string;
    uploaded_at: string;
    customer_address: string | null;
    common_address: string | null;
    customer_city: string | null;
    customer_state: string | null;
    customer_pincode: string | null;
    part_description: string | null;
    raw_row: Record<string, unknown>;
  }>(
    `
      SELECT upload_batch_id::text, to_json(created_at)#>>'{}' AS uploaded_at, customer_address,
             common_address, customer_city, customer_state, customer_pincode, part_description,
             raw_row
        FROM flex_wip_records
       WHERE normalized_ticket_id = $1
       ORDER BY created_at DESC
       LIMIT ${MAX_PART_ROWS}
    `,
    [ticketKey],
  );
  const newest = result.rows[0]?.upload_batch_id;
  return result.rows
    .filter((row) => row.upload_batch_id === newest)
    .map((row) => ({
      uploadedAt: row.uploaded_at,
      customerAddress: row.customer_address,
      commonAddress: row.common_address,
      customerCity: row.customer_city,
      customerState: row.customer_state,
      customerPincode: row.customer_pincode,
      partDescription: row.part_description,
      cells: row.raw_row,
    }));
}

/** When a FieldEZ file last listed the call. ISO, or null. */
export async function findLastListedAt(
  client: PoolClient,
  ticketKey: string,
): Promise<string | null> {
  const result = await client.query<{ uploaded_at: string }>(
    `SELECT to_json(created_at)#>>'{}' AS uploaded_at FROM flex_wip_records
      WHERE normalized_ticket_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [ticketKey],
  );
  return result.rows[0]?.uploaded_at ?? null;
}

export interface SlaInfo {
  slaStatus: string;
  slaPolicy: string;
  slaEndTime: string | null;
  fetchedAt: string;
}

export async function findSla(client: PoolClient, ticketKey: string): Promise<SlaInfo | null> {
  const result = await client.query<{
    sla_status: string | null;
    sla_policy: string | null;
    sla_end_time: string | null;
    fetched_at: string;
  }>(
    `SELECT sla_status, sla_policy, to_json(sla_end_time)#>>'{}' AS sla_end_time,
            to_json(fetched_at)#>>'{}' AS fetched_at
       FROM fieldez_sla WHERE ticket_key = $1`,
    [ticketKey],
  );
  const row = result.rows[0];
  return row
    ? {
        slaStatus: text(row.sla_status),
        slaPolicy: text(row.sla_policy),
        slaEndTime: row.sla_end_time,
        fetchedAt: row.fetched_at,
      }
    : null;
}

// ---------------------------------------------------------------- what our own pages saved

export interface FeedbackInfo {
  callStatus: string;
  feedback: string;
  remarks: string;
  updatedBy: string;
  updatedAt: string;
}

/** By WO, else by Case ID: the order closureDateEnricher uses. */
export async function findFeedback(
  client: PoolClient,
  ticketId: string,
  caseId: string,
): Promise<FeedbackInfo | null> {
  const result = await client.query<{
    call_status: string;
    feedback: string;
    remarks: string;
    updated_by: string;
    updated_at: string;
  }>(
    `
      SELECT call_status, feedback, remarks, updated_by, to_json(updated_at)#>>'{}' AS updated_at
        FROM case_customer_feedback
       WHERE (wo_id <> '' AND wo_id = $1) OR (case_id <> '' AND case_id = $2)
       ORDER BY (wo_id = $1) DESC
       LIMIT 1
    `,
    [ticketId, caseId],
  );
  const row = result.rows[0];
  return row
    ? {
        callStatus: row.call_status.trim(),
        feedback: row.feedback.trim(),
        remarks: row.remarks.trim(),
        updatedBy: row.updated_by.trim(),
        updatedAt: row.updated_at,
      }
    : null;
}

export interface QuotationInfo {
  number: string;
  /** PART or VISIT; null on a database without migration 071. */
  kind: string | null;
  /** YYYY-MM-DD. */
  date: string;
  /** The WO it was made for: a case can hold more than one. */
  orderNumber: string;
  baseAmount: number;
  sgstPercent: number;
  cgstPercent: number;
  createdAt: string;
  sentAt: string | null;
  sentTo: string;
  sendCount: number;
  /** When the customer first wrote back about it. */
  replySeenAt: string | null;
  /** WEAK or STRONG when that reply reads like a payment. */
  paymentSignal: string;
  paymentStatus: string;
  paidAt: string | null;
}

export async function findQuotations(
  client: PoolClient,
  ticketKey: string,
  caseId: string,
): Promise<QuotationInfo[]> {
  const result = await client.query<{
    quotation_no: string;
    kind: string | null;
    quotation_date: string;
    order_number: string;
    base_amount: string;
    sgst_percent: string;
    cgst_percent: string;
    created_at: string;
    sent_at: string | null;
    sent_to: string | null;
    send_count: number | null;
    reply_seen_at: string | null;
    payment_signal: string | null;
    payment_status: string;
    paid_at: string | null;
  }>(
    `
      SELECT q.quotation_no, to_jsonb(q)->>'kind' AS kind, q.quotation_date::text,
             q.order_number, q.base_amount, q.sgst_percent, q.cgst_percent,
             to_json(q.created_at)#>>'{}' AS created_at, to_json(q.sent_at)#>>'{}' AS sent_at,
             q.sent_to, q.send_count, to_json(q.reply_seen_at)#>>'{}' AS reply_seen_at,
             q.payment_signal, q.payment_status, to_json(q.paid_at)#>>'{}' AS paid_at
        FROM quotations q
       WHERE ${idKeySql("q.order_number")} = $1
          OR ($2 <> '' AND UPPER(TRIM(q.case_id)) = $2)
       ORDER BY q.created_at DESC
       LIMIT 20
    `,
    [ticketKey, caseId],
  );
  return result.rows.map((row) => ({
    number: row.quotation_no,
    kind: row.kind,
    date: row.quotation_date,
    orderNumber: row.order_number.trim(),
    baseAmount: Number(row.base_amount),
    sgstPercent: Number(row.sgst_percent),
    cgstPercent: Number(row.cgst_percent),
    createdAt: row.created_at,
    sentAt: row.sent_at,
    sentTo: text(row.sent_to),
    sendCount: row.send_count ?? 0,
    replySeenAt: row.reply_seen_at,
    paymentSignal: text(row.payment_signal),
    paymentStatus: row.payment_status,
    paidAt: row.paid_at,
  }));
}

/** Quotations raised from the report that nobody has approved yet. */
export async function findWaitingQuotations(
  client: PoolClient,
  ticketKey: string,
): Promise<{ kind: string; since: string }[]> {
  const result = await client.query<{ kind: string; since: string }>(
    `SELECT kind, to_json(created_at)#>>'{}' AS since
       FROM quotation_drafts WHERE ticket_key = $1 AND status = 'WAITING' ORDER BY created_at`,
    [ticketKey],
  );
  return result.rows;
}

export async function findVendors(
  client: PoolClient,
  ticketKey: string,
): Promise<{ name: string; assignedAt: string }[]> {
  const result = await client.query<{ name: string; assigned_at: string }>(
    `SELECT v.username AS name, to_json(a.assigned_at)#>>'{}' AS assigned_at
       FROM vendor_case_assignments a
       JOIN vendor_access v ON v.id = a.vendor_access_id
      WHERE a.normalized_ticket_id = $1
      ORDER BY a.assigned_at`,
    [ticketKey],
  );
  return result.rows.map((row) => ({ name: row.name, assignedAt: row.assigned_at }));
}

export interface MailInfo {
  id: string;
  from: string;
  subject: string;
  preview: string;
  receivedAt: string;
  repliedAt: string | null;
  escalation: string;
  isAutoReply: boolean;
  /**
   * False when the mail was tied to this call only by the sender's address: it may be about
   * another call of the same person.
   */
  namesThisCall: boolean;
}

/**
 * Mail tied to this call, newest first. Region-limited by the mailbox it came to, exactly as
 * the Customer Emails page is.
 */
export async function findMails(
  client: PoolClient,
  input: { ticketIds: readonly string[]; regionCodes: readonly string[] | null; limit: number },
): Promise<{ mails: MailInfo[]; total: number }> {
  const result = await client.query<{
    id: string;
    from_name: string;
    from_email: string;
    subject: string;
    preview: string;
    received_at: string;
    replied_at: string | null;
    escalation_level: string;
    is_auto_reply: boolean;
    match_method: string;
    total: string;
  }>(
    `
      SELECT m.id::text, m.from_name, m.from_email, m.subject,
             LEFT(m.body_preview, 300) AS preview,
             to_json(m.received_at)#>>'{}' AS received_at, m.escalation_level, m.is_auto_reply,
             m.match_method, COUNT(*) OVER () AS total,
             to_json((
               SELECT MIN(sent.at) FROM (
                 SELECT p.sent_at AS at FROM email_replies p
                  WHERE p.inbound_email_id = m.id AND p.status = 'SENT'
                 UNION ALL
                 SELECT o.sent_at FROM outbound_emails o
                  WHERE o.in_reply_to_id = m.id AND o.status = 'SENT'
               ) sent
             ))#>>'{}' AS replied_at
        FROM inbound_emails m
       WHERE m.matched_ticket_id = ANY($1::text[]) AND m.matched_ticket_id <> ''
         AND ($2::text[] IS NULL OR UPPER(TRIM(m.region_code)) = ANY($2::text[]))
       ORDER BY m.received_at DESC, m.id DESC
       LIMIT $3
    `,
    [[...input.ticketIds], input.regionCodes ? [...input.regionCodes] : null, input.limit],
  );
  return {
    mails: result.rows.map((row) => ({
      id: row.id,
      from: row.from_name.trim() || row.from_email,
      subject: row.subject.trim(),
      preview: row.preview.trim(),
      receivedAt: row.received_at,
      repliedAt: row.replied_at,
      escalation: row.escalation_level,
      isAutoReply: row.is_auto_reply,
      namesThisCall: row.match_method === "WO_NUMBER",
    })),
    total: Number(result.rows[0]?.total ?? 0),
  };
}

export interface WarrantyLookup {
  /** OK or NOT_FOUND. */
  lookupStatus: string;
  startDate: string | null;
  endDate: string | null;
  checkedAt: string | null;
}

/** HP's answer for a serial that has already been looked up. Asks HP nothing. */
export async function findWarranty(
  client: PoolClient,
  serial: string,
): Promise<WarrantyLookup | null> {
  const result = await client.query<{
    lookup_status: string;
    start_date: string | null;
    end_date: string | null;
    fetched_at: string | null;
  }>(
    `SELECT lookup_status, start_date::text, end_date::text,
            to_json(fetched_at)#>>'{}' AS fetched_at
       FROM hp_warranty_cache WHERE serial = $1`,
    [serial],
  );
  const row = result.rows[0];
  return row
    ? {
        lookupStatus: row.lookup_status,
        startDate: row.start_date,
        endDate: row.end_date,
        checkedAt: row.fetched_at,
      }
    : null;
}

// ---------------------------------------------------------------- day by day

/** The last report of each day in the range, newest first. */
export async function findLastReportOfEachDay(
  client: PoolClient,
  input: { fromDay: string; toDay: string; limit: number },
): Promise<ReportRef[]> {
  const result = await client.query<{ id: string; date: string; made_at: string }>(
    // Per region as well as per day: a region admin's upload makes a report of its own.
    `
      SELECT id, date, made_at FROM (
        SELECT DISTINCT ON (r.report_date, r.region_id)
               r.id::text, r.report_date::text AS date, r.created_at,
               to_json(r.created_at)#>>'{}' AS made_at
          FROM daily_call_plan_reports r
         WHERE r.report_date BETWEEN $1::date AND $2::date
           AND EXISTS (SELECT 1 FROM report_history_sessions s
                        WHERE s.daily_call_plan_report_id = r.id AND s.status = 'COMPLETED')
         ORDER BY r.report_date, r.region_id, r.created_at DESC
      ) last
      ORDER BY date DESC, created_at DESC
      LIMIT $3
    `,
    [input.fromDay, input.toDay, input.limit],
  );
  return result.rows.map((row) => ({ id: row.id, date: row.date, madeAt: row.made_at }));
}

/** The call's row in each of these reports. */
export async function findDayRows(
  client: PoolClient,
  ticketId: string,
  reports: readonly ReportRef[],
): Promise<DayRow[]> {
  const result = await client.query<{
    report_id: string;
    change_type: string | null;
    same_day_closed: boolean;
    flex_status: string | null;
    rtpl_status: string | null;
    evening_rtpl_status: string | null;
    engineer: string | null;
    work_location: string | null;
    part: string | null;
    remarks: string | null;
    manual_notes: string | null;
    rca: string | null;
  }>(
    // Both conditions are indexed, so Postgres can meet them in the indexes and fetch only
    // the rows that satisfy both, rather than every copy of the call.
    `
      SELECT r.report_id::text, r.change_type::text AS change_type, r.same_day_closed,
             r.flex_status, r.rtpl_status, r.evening_rtpl_status, r.engineer, r.work_location,
             r.part, r.remarks, r.manual_notes, r.rca
        FROM daily_call_plan_report_rows r
       WHERE r.report_id = ANY($1::uuid[])
         AND UPPER(TRIM(r.ticket_id)) = $2
         AND NOT r.is_excluded
    `,
    [reports.map((report) => report.id), ticketId],
  );
  const byId = new Map(reports.map((report) => [report.id, report]));
  return result.rows.flatMap((row) => {
    const report = byId.get(row.report_id);
    return report
      ? [
          {
            day: report.date,
            madeAt: report.madeAt,
            changeType: row.change_type,
            sameDayClosed: row.same_day_closed,
            flexStatus: row.flex_status,
            rtplStatus: row.rtpl_status,
            eveningRtplStatus: row.evening_rtpl_status,
            engineer: row.engineer,
            workLocation: row.work_location,
            part: row.part,
            remarks: row.remarks,
            manualNotes: row.manual_notes,
            rca: row.rca,
          },
        ]
      : [];
  });
}
