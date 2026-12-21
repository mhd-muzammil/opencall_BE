import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import {
  findAcerCalls,
  findCallsInOlderReports,
  findDayRows,
  findFieldezFileRows,
  findRelatedCalls,
  searchReport,
} from "./customerCheckRepository.js";
import { parseCustomerCheckSearch } from "../services/customerCheck/customerCheckSearchTerms.js";

const query = vi.fn();
const client = { query } as unknown as PoolClient;

/** Whitespace-collapsed SQL, so assertions read the statement rather than its layout. */
const sql = (): string => String(query.mock.calls[0]?.[0]).replace(/\s+/g, " ");
const params = (): unknown[] => query.mock.calls[0]?.[1] as unknown[];

const dbRow = (overrides: Record<string, unknown> = {}) => ({
  ticket_id: " WO-1 ",
  case_id: null,
  serial_no: 1,
  change_type: null,
  same_day_closed: false,
  customer_name: " Ravi ",
  work_location: "ASPS01465",
  ...overrides,
});

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [] });
});

describe("searchReport", () => {
  const terms = parseCustomerCheckSearch("WO-035000001");
  if (!terms) {
    throw new Error("expected search terms");
  }

  it("searches one report only, without the calls removed from it", async () => {
    await searchReport(client, { reportId: "r-1", terms, aspCodes: ["ASPS01465"], limit: 50 });
    expect(sql()).toContain("WHERE r.report_id = $1 AND NOT r.is_excluded");
    expect(params().slice(0, 2)).toEqual(["r-1", ["ASPS01465"]]);
  });

  it("says what each call matched on and counts the ones beyond the limit", async () => {
    query.mockResolvedValue({ rows: [dbRow({ rank: 4, total: "75" })] });
    const found = await searchReport(client, { reportId: "r-1", terms, aspCodes: null, limit: 1 });
    expect(found.total).toBe(75);
    expect(found.hits[0]).toMatchObject({
      matchedOn: "Phone",
      row: { ticketId: "WO-1", caseId: "", customerName: "Ravi" },
    });
  });

  it("passes a null limit for every region and an empty one for none", async () => {
    await searchReport(client, { reportId: "r-1", terms, aspCodes: null, limit: 1 });
    expect(params()[1]).toBeNull();
    query.mockClear();
    await searchReport(client, { reportId: "r-1", terms, aspCodes: [], limit: 1 });
    expect(params()[1]).toEqual([]);
  });
});

/**
 * The report-rows table holds millions of rows. These conditions are worded exactly as their
 * indexes are; the same condition worded another way reads the whole table instead (seconds
 * on 2 million rows, against a few milliseconds).
 */
describe("the lookups across every report", () => {
  it("words each condition of the older-reports lookup as its index", async () => {
    await findCallsInOlderReports(client, { ticketIds: ["WO-1"], aspCodes: null, limit: 1 });
    expect(sql()).toContain("WHERE UPPER(TRIM(r.ticket_id)) = ANY($1::text[])");
    expect(sql()).toContain("WHERE r.case_id = $2::text");
    expect(sql()).toContain(
      "WHERE UPPER(TRIM(r.product_serial_no)) = $3::text AND r.product_serial_no IS NOT NULL AND TRIM(r.product_serial_no) <> ''",
    );
  });

  it("fetches the full rows only after the limit", async () => {
    await findCallsInOlderReports(client, { ticketIds: ["WO-1"], aspCodes: null, limit: 1 });
    expect(sql()).toMatch(/LIMIT \$5 \) SELECT .* FROM wanted w JOIN daily_call_plan_report_rows r ON r\.id = w\.id/);
  });

  it("lets the last copy decide who may see the call, not an earlier one", async () => {
    await findCallsInOlderReports(client, { ticketIds: ["WO-1"], aspCodes: ["A"], limit: 1 });
    const [copies = "", rest = ""] = sql().split("last_copies AS");
    expect(copies).not.toContain("$4");
    expect(rest).toContain("NOT r.is_excluded AND ($4::text[] IS NULL");
  });

  it("asks for a call's days by report and by WO together, both indexed", async () => {
    await findDayRows(client, "WO-1", [{ id: "r-1", date: "2026-12-21", madeAt: "x" }]);
    expect(sql()).toContain("r.report_id = ANY($1::uuid[]) AND UPPER(TRIM(r.ticket_id)) = $2");
  });
});

describe("findDayRows", () => {
  it("dates each row by its report", async () => {
    query.mockResolvedValue({ rows: [{ report_id: "r-2", flex_status: "Elevated" }] });
    const rows = await findDayRows(client, "WO-1", [
      { id: "r-1", date: "2026-12-21", madeAt: "late" },
      { id: "r-2", date: "2026-12-20", madeAt: "early" },
    ]);
    expect(rows).toEqual([
      expect.objectContaining({ day: "2026-12-20", madeAt: "early", flexStatus: "Elevated" }),
    ]);
  });
});

describe("findAcerCalls", () => {
  const closedBy = async (row: Record<string, unknown>) => {
    query.mockResolvedValue({
      rows: [
        {
          ticket_id: "ACER-1877563C",
          service_type: "Onsite",
          issue_description: "No display",
          warranty_status: "In Warranty",
          full_address: "1, Main Road",
          pincode: "636001",
          alt_contact: "",
          ...row,
        },
      ],
    });
    const [call] = await findAcerCalls(client, ["ACER-1877563C"]);
    return call?.closedBy;
  };

  it("names the login that closed the call, and never shows its id", async () => {
    expect(await closedBy({ closed_by: "USER:u-1", closed_by_name: " divya " })).toBe("divya");
    for (const kind of ["USER", "SPECIAL_ACCESS", "VENDOR_ACCESS"]) {
      expect(sql()).toContain(`b.closed_by = '${kind}:' ||`);
    }
    expect(await closedBy({ closed_by: "VENDOR_ACCESS:v-1", closed_by_name: null })).toBe(
      "Deleted login",
    );
    expect(await closedBy({ closed_by: null, closed_by_name: null })).toBe("");
  });
});

describe("findRelatedCalls", () => {
  it("names everything two calls share", async () => {
    query.mockResolvedValue({
      rows: [
        dbRow({
          same_case: false,
          same_serial: true,
          same_phone: true,
          same_email: false,
          total: "1",
        }),
      ],
    });
    const { calls } = await findRelatedCalls(client, {
      reportId: "r-1",
      ticketId: "WO-9",
      caseId: null,
      serialKey: "CND1",
      phoneDigits: "9876543210",
      email: null,
      aspCodes: null,
      limit: 50,
    });
    expect(calls[0]?.matchedOn).toEqual(["Serial No", "Phone"]);
  });
});

describe("findFieldezFileRows", () => {
  it("keeps the part rows of the last file only", async () => {
    const fileRow = (batch: string, part: string) => ({
      upload_batch_id: batch,
      part_description: part,
      raw_row: {},
    });
    query.mockResolvedValue({
      rows: [fileRow("new", "Fuser"), fileRow("new", "Roller"), fileRow("old", "Tray")],
    });
    const rows = await findFieldezFileRows(client, "WO1");
    expect(rows.map((row) => row.partDescription)).toEqual(["Fuser", "Roller"]);
  });
});
