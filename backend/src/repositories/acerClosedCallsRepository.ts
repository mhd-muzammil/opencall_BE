import type { PoolClient } from "pg";
import { closureStatusGroupSql } from "../services/closureDates/closureStatusClassify.js";
import { CLOSED_BY_NAME, closedByText, JOIN_CLOSED_BY } from "./acerClosedBy.js";

/**
 * The closed Acer calls of a period, for the Acer tab of the Closed Calls page. Read only.
 *
 * Acer sends no closing file: brand_calls.closed_at is stamped when our team gives the call
 * a closed status (setBrandCallClosure). Its engineer and remarks are on its report row.
 * Every report carries the closed calls of the one before it, so the newest report has the
 * row of each of them, and no other report is read here.
 */

export interface AcerClosedCallsFilter {
  /** YYYY-MM-DD in Indian time, that day included; null leaves that end open. */
  from: string | null;
  to: string | null;
  /** ASP codes in capitals; null means every region. */
  aspCodes: readonly string[] | null;
}

export interface AcerClosedCount {
  regionCode: string;
  /** Closed in the period, apart from the cancelled ones. */
  closed: number;
  /** Closed in the period with a cancelling status, such as "Closed-cancellation". */
  cancelled: number;
  /** YYYY-MM-DD of the region's first closing ever, whatever the period. */
  firstClosedOn: string;
}

export interface AcerClosedCall {
  caseId: string;
  ticketId: string;
  regionCode: string;
  customerName: string;
  phone: string;
  altPhone: string;
  address: string;
  pincode: string;
  model: string;
  productCategory: string;
  serial: string;
  problem: string;
  warrantyStatus: string;
  serviceType: string;
  /** ISO: when the call was entered in OpenCall. */
  enteredAt: string;
  /** ISO. */
  closedAt: string;
  closedStatus: string;
  /** The login that set the closed status, by name. */
  closedBy: string;
  engineer: string;
  remarks: string;
}

const REGION = "UPPER(TRIM(b.region_code))";
const CLOSED_ON = "(b.closed_at AT TIME ZONE 'Asia/Kolkata')::date";
const IS_CANCELLED = `${closureStatusGroupSql("b.closed_status")} = 'cancelled'`;

// $1 and $2 are the period and $3 the regions, in both statements below.
const IN_PERIOD = `
  ($1::date IS NULL OR ${CLOSED_ON} >= $1::date) AND ($2::date IS NULL OR ${CLOSED_ON} <= $2::date)`;
const CLOSED_ACER_CALLS = `
  b.brand = 'ACER' AND b.deleted_at IS NULL AND b.closed_at IS NOT NULL
  AND ($3::text[] IS NULL OR ${REGION} = ANY($3::text[]))`;

const filterParams = ({ from, to, aspCodes }: AcerClosedCallsFilter): unknown[] => [
  from,
  to,
  aspCodes ? [...aspCodes] : null,
];

/** One line per region that has ever had a call closed. */
export async function countAcerClosedCalls(
  client: PoolClient,
  filter: AcerClosedCallsFilter,
): Promise<AcerClosedCount[]> {
  const result = await client.query<{
    region_code: string;
    closed: number;
    cancelled: number;
    first_closed_on: string;
  }>(
    `
      SELECT ${REGION} AS region_code,
             (COUNT(*) FILTER (WHERE ${IN_PERIOD} AND NOT ${IS_CANCELLED}))::int AS closed,
             (COUNT(*) FILTER (WHERE ${IN_PERIOD} AND ${IS_CANCELLED}))::int AS cancelled,
             MIN(${CLOSED_ON})::text AS first_closed_on
        FROM brand_calls b
       WHERE ${CLOSED_ACER_CALLS}
       GROUP BY 1
    `,
    filterParams(filter),
  );
  return result.rows.map((row) => ({
    regionCode: row.region_code,
    closed: row.closed,
    cancelled: row.cancelled,
    firstClosedOn: row.first_closed_on,
  }));
}

interface AcerClosedCallDbRow {
  case_id: string;
  ticket_id: string;
  region_code: string;
  customer_name: string;
  primary_contact: string;
  alt_contact: string;
  full_address: string;
  pincode: string;
  model: string;
  product_category: string;
  serial_number: string;
  issue_description: string;
  warranty_status: string;
  service_type: string;
  entered_at: string;
  closed_at: string;
  closed_status: string | null;
  closed_by: string | null;
  closed_by_name: string | null;
  engineer: string | null;
  remarks: string | null;
}

/**
 * The calls themselves, the last one closed first. `reportId` is the newest report; null
 * when there is none yet, and the engineer and remarks are then blank.
 */
export async function findAcerClosedCalls(
  client: PoolClient,
  input: AcerClosedCallsFilter & { reportId: string | null; limit: number },
): Promise<AcerClosedCall[]> {
  const result = await client.query<AcerClosedCallDbRow>(
    // The || '' keeps the search inside the one report: the index on this expression would
    // bring up the calls' rows in every report instead.
    `
      WITH report_rows AS MATERIALIZED (
        SELECT DISTINCT ON (x.ticket) x.ticket, x.engineer, x.remarks
          FROM (
            SELECT UPPER(TRIM(r.ticket_id)) AS ticket, r.engineer, r.remarks,
                   r.is_excluded, r.serial_no
              FROM daily_call_plan_report_rows r
             WHERE r.report_id = $4::uuid AND UPPER(TRIM(r.ticket_id)) || '' LIKE 'ACER-%'
          ) x
         ORDER BY x.ticket, x.is_excluded, x.serial_no
      )
      SELECT b.case_id, b.ticket_id, ${REGION} AS region_code, b.customer_name,
             b.primary_contact, b.alt_contact, b.full_address, b.pincode, b.model,
             b.product_category, b.serial_number, b.issue_description, b.warranty_status,
             b.service_type, to_json(b.created_at)#>>'{}' AS entered_at,
             to_json(b.closed_at)#>>'{}' AS closed_at, b.closed_status, b.closed_by,
             ${CLOSED_BY_NAME} AS closed_by_name,
             rr.engineer, rr.remarks
        FROM brand_calls b
        LEFT JOIN report_rows rr ON rr.ticket = b.ticket_id
        ${JOIN_CLOSED_BY}
       WHERE ${CLOSED_ACER_CALLS} AND ${IN_PERIOD}
       ORDER BY b.closed_at DESC, b.case_id
       LIMIT $5
    `,
    [...filterParams(input), input.reportId, input.limit],
  );
  return result.rows.map((row) => ({
    caseId: row.case_id,
    ticketId: row.ticket_id,
    regionCode: row.region_code,
    customerName: row.customer_name,
    phone: row.primary_contact,
    altPhone: row.alt_contact,
    address: row.full_address,
    pincode: row.pincode,
    model: row.model,
    productCategory: row.product_category,
    serial: row.serial_number,
    problem: row.issue_description,
    warrantyStatus: row.warranty_status,
    serviceType: row.service_type,
    enteredAt: row.entered_at,
    closedAt: row.closed_at,
    closedStatus: row.closed_status?.trim() ?? "",
    closedBy: closedByText(row),
    engineer: filledIn(row.engineer),
    remarks: filledIn(row.remarks),
  }));
}

/** What someone typed; a report cell can hold "Manual Entry Required" in place of nothing. */
function filledIn(value: string | null): string {
  const text = value?.trim() ?? "";
  return text.toLowerCase() === "manual entry required" ? "" : text;
}
