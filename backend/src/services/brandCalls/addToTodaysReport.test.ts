import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import type { BrandCall } from "../../repositories/brandCallRepository.js";
import type { GeneratedDailyCallPlanRow } from "../../types/reportGeneration.js";

const inserted: { reportId: string; rows: GeneratedDailyCallPlanRow[] }[] = [];
vi.mock("../../repositories/dailyCallPlanReportRepository.js", () => ({
  insertDailyCallPlanReportRows: vi.fn(async (_client: unknown, reportId: string, rows: GeneratedDailyCallPlanRow[]) => {
    inserted.push({ reportId, rows });
  }),
}));
vi.mock("../../repositories/businessRuleRepository.js", () => ({
  findAreaNameByPincode: vi.fn(async () => new Map([["631502", "Sirukaveripakkam"]])),
}));
// The generator module loads the app's database and environment; only its row-metadata
// helper is used here, so it stands in with the same shape.
vi.mock("../callPlanGenerator/dailyCallPlanGenerator.js", () => ({
  initialCarryForwardMetadata: () => ({
    carriedForwardFields: [],
    manualFieldsCompleted: false,
    manualFieldsMissing: [],
    changeType: null,
    previousTicketMatched: false,
    closedSyntheticRow: false,
    sameDayClosedRow: false,
    regionScopeRetainedRow: false,
  }),
}));

const { addBrandCallsToTodaysReport } = await import("./addToTodaysReport.js");

/** 1913621C, the call that was missing from Today's calls on 25 Nov 2026. */
function acerCall(caseId = "1913621C"): BrandCall {
  return {
    id: "6ad4039a-78cd-4fd0-9bcf-caff189a02b5",
    brand: "ACER",
    caseId,
    ticketId: `ACER-${caseId}`,
    regionCode: "ASPS01489",
    customerName: "33030101901 KANCHEEPURAM PUMS, SIRUKAVERIPAKKAM HI",
    callStatus: "Open",
    serviceType: "On-Site",
    model: "Veriton M4670G",
    productCategory: "DT COMMERCIAL",
    serialNumber: "UD33LSI003430014470700",
    issueDescription: "CANT POWER ON SYSTEM",
    warrantyStatus: "In Warranty",
    fullAddress: "33030101901 KANCHEEPURAM PUMS, SIRUKAVERIPAKKAM HITECH LAB 631502 9789769511",
    pincode: "631502",
    primaryContact: "9789769511",
    altContact: "",
    sourceLine: "",
    createdAt: "2026-11-25T04:26:34Z",
    createdBy: "opencall",
    updatedAt: "2026-11-25T04:29:20Z",
    updatedBy: "opencall",
    closedAt: null,
    closedStatus: null,
    closedBy: null,
    reopenedAt: null,
    reopenedBy: null,
    deletedAt: null,
    deletedBy: null,
  } as unknown as BrandCall;
}

/** A client answering the four queries the function makes, recording what it ran. */
function fakeClient(opts: { reportId: string | null; onReport?: string[]; maxSerial?: number }) {
  const ran: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      ran.push({ sql, params });
      if (sql.includes("FROM report_history_sessions")) {
        return { rows: opts.reportId ? [{ report_id: opts.reportId }] : [] };
      }
      if (sql.includes("SELECT UPPER(TRIM(ticket_id))")) {
        return { rows: (opts.onReport ?? []).map((ticket) => ({ ticket })) };
      }
      if (sql.includes("MAX(serial_no)")) {
        return { rows: [{ max: opts.maxSerial ?? null }] };
      }
      return { rows: [] };
    }),
  };
  return { client: client as unknown as PoolClient, ran };
}

beforeEach(() => {
  inserted.length = 0;
});

describe("addBrandCallsToTodaysReport", () => {
  it("puts a newly saved Acer call on today's report, after the last row", async () => {
    const { client, ran } = fakeClient({ reportId: "report-25nov", maxSerial: 7117 });
    const added = await addBrandCallsToTodaysReport(client, [acerCall()], "2026-11-25");

    expect(added).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.reportId).toBe("report-25nov");
    const row = inserted[0]!.rows[0]!;
    expect(row.serialNo).toBe(7118);
    expect(row.enriched.ticket_id).toBe("ACER-1913621C");
    expect(row.rowEditable).toBe(true);
    // Looked up for today, and the report's row count kept in step.
    expect(ran[0]!.params).toEqual(["2026-11-25"]);
    const update = ran.find((q) => q.sql.includes("UPDATE daily_call_plan_reports"));
    expect(update?.params).toEqual(["report-25nov", 1]);
  });

  it("does nothing when there is no report for today yet -- the first generation lists it", async () => {
    const { client } = fakeClient({ reportId: null });
    expect(await addBrandCallsToTodaysReport(client, [acerCall()], "2026-11-25")).toBe(0);
    expect(inserted).toHaveLength(0);
  });

  it("leaves a call that is already on the report alone", async () => {
    const { client } = fakeClient({ reportId: "report-25nov", onReport: ["ACER-1913621C"], maxSerial: 7117 });
    expect(await addBrandCallsToTodaysReport(client, [acerCall()], "2026-11-25")).toBe(0);
    expect(inserted).toHaveLength(0);
  });

  it("adds only the calls that are missing, numbered one after another", async () => {
    const { client } = fakeClient({ reportId: "r", onReport: ["ACER-1877563C"], maxSerial: 10 });
    const added = await addBrandCallsToTodaysReport(
      client,
      [acerCall("1877563C"), acerCall("1913621C"), acerCall("1913700C")],
      "2026-11-25",
    );
    expect(added).toBe(2);
    expect(inserted[0]!.rows.map((r) => [r.serialNo, r.enriched.ticket_id])).toEqual([
      [11, "ACER-1913621C"],
      [12, "ACER-1913700C"],
    ]);
  });

  it("does not touch the database for an empty save", async () => {
    const { client, ran } = fakeClient({ reportId: "r" });
    expect(await addBrandCallsToTodaysReport(client, [], "2026-11-25")).toBe(0);
    expect(ran).toHaveLength(0);
  });
});
