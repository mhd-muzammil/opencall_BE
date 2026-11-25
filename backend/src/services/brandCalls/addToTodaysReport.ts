import type { PoolClient } from "pg";
import type { BrandCall } from "../../repositories/brandCallRepository.js";
import { findAreaNameByPincode } from "../../repositories/businessRuleRepository.js";
import { insertDailyCallPlanReportRows } from "../../repositories/dailyCallPlanReportRepository.js";
import type { GeneratedDailyCallPlanRow } from "../../types/reportGeneration.js";
import { initialCarryForwardMetadata } from "../callPlanGenerator/dailyCallPlanGenerator.js";
import {
  formatDailyCallPlanRow,
  orderedDailyCallPlanRow,
} from "../callPlanGenerator/dailyCallPlanFormatter.js";
import { brandCallEnrichedRow, brandCallMatch } from "./brandCallReportRows.js";

/**
 * Puts Acer calls saved today straight onto today's Open Call Report.
 *
 * Today's calls is read from the day's generated report, and an Acer call only reached it
 * when the report was next generated. Only the FieldEZ worker generates it, from the Flex
 * WIP file -- so a call saved after the morning's report waited for the next Flex change,
 * and when the worker stalled (19-25 Nov 2026) every Acer call added in that time was
 * missing from Today's calls. Regenerating does not help either: a report for the same day
 * and Flex file is reopened, not rebuilt, so it gains no rows.
 *
 * So the save adds them itself, built exactly as the generator builds them
 * (brandCallReportRows.ts), in the save's own transaction. The next generation lists them
 * anyway, from brand_calls; a call already on the report is left alone. When no report
 * exists for today yet there is nothing to add to, and the first generation includes them.
 *
 * Returns how many rows were added.
 */
export async function addBrandCallsToTodaysReport(
  client: PoolClient,
  calls: readonly BrandCall[],
  today: string = istToday(),
): Promise<number> {
  if (calls.length === 0) return 0;

  // The same report Today's calls is served from: the newest completed session for the
  // day (historyRepository.findLatestCompletedSessionByReportDate). Locked, so two saves
  // at once cannot hand out the same serial numbers.
  const latest = await client.query<{ report_id: string }>(
    `
      SELECT reports.id AS report_id
      FROM report_history_sessions sessions
      JOIN daily_call_plan_reports reports ON reports.id = sessions.daily_call_plan_report_id
      WHERE sessions.status = 'COMPLETED'
        AND sessions.flex_upload_batch_id IS NOT NULL
        AND reports.report_date = $1::date
      ORDER BY sessions.updated_at DESC, sessions.created_at DESC
      LIMIT 1
      FOR UPDATE OF reports
    `,
    [today],
  );
  const reportId = latest.rows[0]?.report_id;
  if (!reportId) return 0;

  const tickets = calls.map((call) => call.ticketId.trim().toUpperCase());
  const onReport = await client.query<{ ticket: string }>(
    `
      SELECT UPPER(TRIM(ticket_id)) AS ticket
      FROM daily_call_plan_report_rows
      WHERE report_id = $1 AND UPPER(TRIM(ticket_id)) = ANY($2::text[])
    `,
    [reportId, tickets],
  );
  const present = new Set(onReport.rows.map((row) => row.ticket));
  const toAdd = calls.filter((call) => !present.has(call.ticketId.trim().toUpperCase()));
  if (toAdd.length === 0) return 0;

  const last = await client.query<{ max: number | null }>(
    "SELECT MAX(serial_no) AS max FROM daily_call_plan_report_rows WHERE report_id = $1",
    [reportId],
  );
  const firstSerial = Number(last.rows[0]?.max ?? 0) + 1;
  // All regions, as for a report generated with no region scope (the shared stream).
  const areaNameByPincode = await findAreaNameByPincode(client, null);

  const rows: GeneratedDailyCallPlanRow[] = toAdd.map((call, index) => {
    const serialNo = firstSerial + index;
    const enriched = brandCallEnrichedRow(call, areaNameByPincode);
    return {
      id: null,
      serialNo,
      enriched,
      match: brandCallMatch(enriched),
      comparison: null,
      carryForward: initialCarryForwardMetadata(),
      updatedAt: null,
      updatedBy: null,
      rowEditable: true,
      carryForwardSource: "PREVIOUS_FINAL_REPORT",
      output: orderedDailyCallPlanRow(formatDailyCallPlanRow(serialNo, enriched)),
    };
  });

  await insertDailyCallPlanReportRows(client, reportId, rows);
  await client.query(
    "UPDATE daily_call_plan_reports SET total_rows = total_rows + $2, updated_at = NOW() WHERE id = $1",
    [reportId, rows.length],
  );
  return rows.length;
}

/** Today in IST, the day reports are dated in. */
function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
