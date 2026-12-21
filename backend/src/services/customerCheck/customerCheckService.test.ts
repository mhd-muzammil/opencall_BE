import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Region } from "../../repositories/regionRepository.js";
import type {
  AcerCall,
  CallRow,
  FieldezFileRow,
  ReportRef,
} from "../../repositories/customerCheckRepository.js";
import type { AuthenticatedUser } from "../../types/auth.js";
import {
  getCustomerCheckCall,
  getCustomerCheckHistory,
  searchCustomerCheck,
} from "./customerCheckService.js";
import type { DayRow } from "./customerCheckHistory.js";

// Only the queries are stubbed; region limits, status rules and history run for real.
const mocks = vi.hoisted(() => ({
  findAcerCalls: vi.fn(),
  findCallInReport: vi.fn(),
  findCallsInOlderReports: vi.fn(),
  findCaseSiblings: vi.fn(),
  findClosures: vi.fn(),
  findDayRows: vi.fn(),
  findExistingTables: vi.fn(),
  findFeedback: vi.fn(),
  findFieldezFileRows: vi.fn(),
  findLastListedAt: vi.fn(),
  findLastReportOfEachDay: vi.fn(),
  findMails: vi.fn(),
  findNewestReport: vi.fn(),
  findQuotations: vi.fn(),
  findRelatedCalls: vi.fn(),
  findSla: vi.fn(),
  findVendors: vi.fn(),
  findWaitingQuotations: vi.fn(),
  findWarranty: vi.fn(),
  reportHasId: vi.fn(),
  searchReport: vi.fn(),
}));
const access = vi.hoisted(() => ({ findAllowedRegionsForUser: vi.fn() }));
const connection = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), release: vi.fn() }));

vi.mock("../../config/database.js", () => ({
  pool: { connect: connection.connect },
  query: vi.fn(),
  withTransaction: vi.fn(),
}));
vi.mock("../../repositories/customerCheckRepository.js", () => mocks);
vi.mock("../rbac/regionAccessService.js", () => access);

const TODAY = new Date("2026-12-21T06:00:00Z");
const NEWEST: ReportRef = { id: "r-new", date: "2026-12-21", madeAt: "2026-12-21T05:45:00+00:00" };
const OLDER: ReportRef = { id: "r-old", date: "2026-07-07", madeAt: "2026-07-07T05:45:00+00:00" };

const superAdmin: AuthenticatedUser = {
  id: "u-1",
  email: "admin@example.test",
  username: null,
  role: "SUPER_ADMIN",
  regionId: null,
  region_id: null,
  mustChangePassword: false,
  accessibleSections: null,
};
const salemAdmin: AuthenticatedUser = {
  ...superAdmin,
  id: "u-2",
  role: "REGION_ADMIN",
  regionId: "region-salem",
  region_id: "region-salem",
};
const SALEM: Region = {
  id: "region-salem",
  code: "ASPS01465",
  name: "Salem",
  isActive: true,
  createdAt: "2024-01-01T00:00:00.000Z",
};

function call(overrides: Partial<CallRow> = {}): CallRow {
  return {
    ticketId: "WO-035000001",
    caseId: "5100000001",
    serialNo: 1,
    changeType: "CARRIED",
    sameDayClosed: false,
    flexStatus: "Partner Accepted",
    flexStatusDays: 2,
    rtplStatus: "Manual entry required",
    eveningRtplStatus: "Manual entry required",
    createdAt: "2026-12-15T05:00:00+00:00",
    customerName: "Ravi",
    accountName: "Ravi Stores",
    customerType: "Commercial",
    phone: "9876543210",
    email: "ravi@example.test",
    location: "Salem",
    workLocation: "ASPS01465",
    product: "LaserJet",
    productLine: "Printers",
    serial: "CND1234567",
    part: "",
    engineer: "Suresh",
    otcCode: "Onsite",
    segment: "Commercial",
    remarks: "",
    notes: "",
    rca: "",
    ...overrides,
  };
}

function acerCall(overrides: Partial<AcerCall> = {}): AcerCall {
  return {
    ticketId: "ACER-1877563C",
    closedAt: null,
    closedStatus: null,
    closedBy: null,
    reopenedAt: null,
    serviceType: "Onsite",
    issueDescription: "No display",
    warrantyStatus: "In Warranty",
    fullAddress: "1, Main Road",
    pincode: "636001",
    altContact: "9876543211",
    ...overrides,
  };
}

function fileRow(cells: Record<string, unknown>, part: string | null = null): FieldezFileRow {
  return {
    uploadedAt: "2026-12-21T05:45:00+00:00",
    customerAddress: "12, First Street, Salem 636001",
    commonAddress: null,
    customerCity: "Salem",
    customerState: "Tamil Nadu",
    customerPincode: "636001",
    partDescription: part,
    cells,
  };
}

const found = (row: CallRow) => ({ found: "ROW" as const, row });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: TODAY, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});

  connection.query.mockResolvedValue({ rows: [] });
  connection.connect.mockResolvedValue({ query: connection.query, release: connection.release });
  access.findAllowedRegionsForUser.mockImplementation(async (user: AuthenticatedUser) =>
    user.role === "SUPER_ADMIN" ? null : [SALEM],
  );
  mocks.findNewestReport.mockResolvedValue(NEWEST);
  mocks.findExistingTables.mockImplementation(
    async (_client: unknown, names: readonly string[]) => new Set(names),
  );
  mocks.searchReport.mockResolvedValue({ hits: [], total: 0 });
  mocks.reportHasId.mockResolvedValue(false);
  mocks.findCallInReport.mockResolvedValue(found(call()));
  mocks.findCallsInOlderReports.mockResolvedValue([]);
  mocks.findRelatedCalls.mockResolvedValue({ calls: [], total: 0 });
  mocks.findClosures.mockResolvedValue([]);
  mocks.findCaseSiblings.mockResolvedValue([]);
  mocks.findAcerCalls.mockResolvedValue([]);
  mocks.findFieldezFileRows.mockResolvedValue([]);
  mocks.findLastListedAt.mockResolvedValue(null);
  mocks.findSla.mockResolvedValue(null);
  mocks.findFeedback.mockResolvedValue(null);
  mocks.findQuotations.mockResolvedValue([]);
  mocks.findWaitingQuotations.mockResolvedValue([]);
  mocks.findVendors.mockResolvedValue([]);
  mocks.findMails.mockResolvedValue({ mails: [], total: 0 });
  mocks.findWarranty.mockResolvedValue(null);
  mocks.findLastReportOfEachDay.mockResolvedValue([]);
  mocks.findDayRows.mockResolvedValue([]);
  return () => vi.useRealTimers();
});

describe("who may use the page", () => {
  const withSections = (sections: string[] | null) => ({
    ...salemAdmin,
    accessibleSections: sections,
  });

  it("turns away a region admin whose section list leaves it out, before reading anything", async () => {
    const user = withSections(["records"]);
    for (const attempt of [
      searchCustomerCheck(user, "ravi"),
      getCustomerCheckCall(user, "WO-035000001"),
      getCustomerCheckHistory(user, "WO-035000001"),
    ]) {
      await expect(attempt).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(connection.connect).not.toHaveBeenCalled();
  });

  it("lets in a region admin who has every section, or this one", async () => {
    await expect(searchCustomerCheck(withSections(null), "ravi")).resolves.toBeDefined();
    await expect(
      searchCustomerCheck(withSections(["customer-check-status"]), "ravi"),
    ).resolves.toBeDefined();
  });

  it("limits every read for a region admin to their own regions, and none for a super admin", async () => {
    await searchCustomerCheck(salemAdmin, "WO-035000001");
    expect(mocks.searchReport.mock.calls[0]?.[1].aspCodes).toContain("ASPS01465");
    expect(mocks.searchReport.mock.calls[0]?.[1].aspCodes).not.toContain("ASPS01461");
    expect(mocks.findCallsInOlderReports.mock.calls[0]?.[1].aspCodes).toContain("ASPS01465");

    await getCustomerCheckCall(salemAdmin, "WO-035000001");
    expect(mocks.findRelatedCalls.mock.calls[0]?.[1].aspCodes).toContain("ASPS01465");
    expect(mocks.findMails.mock.calls[0]?.[1].regionCodes).toEqual(["SALEM"]);

    await searchCustomerCheck(superAdmin, "ravi");
    expect(mocks.searchReport.mock.calls.at(-1)?.[1].aspCodes).toBeNull();
  });

  it("answers a region admin asking for another region's call as if it did not exist", async () => {
    mocks.findCallInReport.mockResolvedValue(found(call({ workLocation: "ASPS01461" })));
    await expect(getCustomerCheckCall(salemAdmin, "WO-035000001")).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(getCustomerCheckHistory(salemAdmin, "WO-035000001")).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(getCustomerCheckCall(superAdmin, "WO-035000001")).resolves.toBeDefined();
  });

  it("shows a region admin without a region nothing, rather than everything", async () => {
    access.findAllowedRegionsForUser.mockResolvedValue([]);
    await searchCustomerCheck(salemAdmin, "ravi");
    expect(mocks.searchReport.mock.calls[0]?.[1].aspCodes).toEqual([]);
    await expect(getCustomerCheckCall(salemAdmin, "WO-035000001")).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

describe("searchCustomerCheck", () => {
  it("asks for more text when there is too little", async () => {
    await expect(searchCustomerCheck(superAdmin, "ab")).rejects.toMatchObject({ statusCode: 400 });
    expect(connection.connect).not.toHaveBeenCalled();
  });

  it("has nothing to show before the first report", async () => {
    mocks.findNewestReport.mockResolvedValue(null);
    await expect(searchCustomerCheck(superAdmin, "ravi")).resolves.toEqual({
      report: null,
      results: [],
      total: 0,
      olderReportsSkipped: false,
    });
  });

  it("lists each call with its own state", async () => {
    const closed = call({ ticketId: "WO-035000002", caseId: "5100000002", changeType: "CLOSED" });
    mocks.searchReport.mockResolvedValue({
      hits: [
        { row: call(), matchedOn: "Phone" },
        { row: closed, matchedOn: "Phone" },
      ],
      total: 75,
    });
    mocks.findClosures.mockResolvedValue([
      {
        woId: "WO-035000002",
        caseId: "5100000002",
        closedOn: "2026-12-18",
        status: "Closed - Canceled",
        statusRemarks: "",
        failureCode: "",
        resolution: "",
      },
    ]);
    const result = await searchCustomerCheck(superAdmin, "9876543210");
    expect(result.total).toBe(75);
    expect(result.results.map((item) => [item.ticketId, item.status.state, item.matchedOn])).toEqual([
      ["WO-035000001", "OPEN", ["Phone"]],
      ["WO-035000002", "CANCELLED", ["Phone"]],
    ]);
    expect(mocks.reportHasId).not.toHaveBeenCalled();
  });

  it("looks in older reports only for an id the newest report does not have at all", async () => {
    await searchCustomerCheck(superAdmin, "ravi kumar");
    mocks.reportHasId.mockResolvedValue(true);
    await searchCustomerCheck(salemAdmin, "WO-035000001");
    expect(mocks.findCallsInOlderReports).not.toHaveBeenCalled();

    mocks.reportHasId.mockResolvedValue(false);
    mocks.findCallsInOlderReports.mockResolvedValue([{ row: call(), report: OLDER }]);
    const result = await searchCustomerCheck(superAdmin, "wo 035000001");
    expect(mocks.findCallsInOlderReports.mock.calls[0]?.[1].ticketIds).toContain("WO-035000001");
    expect(result.results[0]).toMatchObject({
      matchedOn: ["WO"],
      lastSeen: "2026-07-07",
      status: { state: "NOT_LISTED" },
    });
  });

  it("says when older reports took too long, and still answers", async () => {
    mocks.findCallsInOlderReports.mockRejectedValue(
      Object.assign(new Error("canceling statement"), { code: "57014" }),
    );
    await expect(searchCustomerCheck(superAdmin, "WO-035000001")).resolves.toMatchObject({
      results: [],
      olderReportsSkipped: true,
    });
  });

  it("reads a case's other calls only when a call could take its closing by Case ID", async () => {
    mocks.searchReport.mockResolvedValue({ hits: [{ row: call(), matchedOn: "WO" }], total: 1 });
    await searchCustomerCheck(superAdmin, "WO-035000001");
    expect(mocks.findCaseSiblings).not.toHaveBeenCalled();
  });
});

describe("getCustomerCheckCall", () => {
  it("needs a WO", async () => {
    await expect(getCustomerCheckCall(superAdmin, " ")).rejects.toMatchObject({ statusCode: 400 });
  });

  it("does not show a call somebody removed from the report", async () => {
    mocks.findCallInReport.mockResolvedValue({ found: "REMOVED" });
    await expect(getCustomerCheckCall(superAdmin, "WO-035000001")).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(mocks.findCallsInOlderReports).not.toHaveBeenCalled();
  });

  it("adds what only the FieldEZ file knows", async () => {
    mocks.findCallInReport.mockResolvedValue(found(call({ serial: "" })));
    mocks.findFieldezFileRows.mockResolvedValue([
      fileRow(
        {
          "Product Serial No": "CND7654321",
          "Problem Description": "Paper jam",
          "Alternate Phone Number": "+91 98765 43210",
          "Good Part No": "RM2-1234",
          "Part Shipment Status(EEG)": "Shipped",
          "Good Part Expected Delivery Date": 46378,
        },
        "Fuser",
      ),
      fileRow({ "Good Part No": "" }),
    ]);
    const result = await getCustomerCheckCall(superAdmin, " wo-035000001 ");
    expect(result.call).toMatchObject({ serial: "CND7654321", problem: "Paper jam" });
    expect(result.call.parts).toEqual([
      expect.objectContaining({
        description: "Fuser",
        partNumber: "RM2-1234",
        shipmentStatus: "Shipped",
        expectedOn: "2026-12-22",
      }),
    ]);
    // The same number written another way is not a second number.
    expect(result.customer).toMatchObject({ alternatePhone: "", pincode: "636001" });
    expect(mocks.findWarranty.mock.calls[0]?.[1]).toBe("CND7654321");
  });

  it("counts an open call's days to today and a closed one's to its closing", async () => {
    expect((await getCustomerCheckCall(superAdmin, "WO-035000001")).status.daysOpen).toBe(6);

    mocks.findCallInReport.mockResolvedValue(found(call({ changeType: "CLOSED" })));
    mocks.findClosures.mockResolvedValue([
      {
        woId: "WO-035000001",
        caseId: "",
        closedOn: "2026-12-18",
        status: "WO Closed",
        statusRemarks: "Done",
        failureCode: "",
        resolution: "",
      },
    ]);
    const closed = await getCustomerCheckCall(superAdmin, "WO-035000001");
    expect(closed.status).toMatchObject({ state: "CLOSED", daysOpen: 3, closingRemarks: "Done" });
    expect(closed.events.map((event) => event.title)).toEqual(["Call created", "Call closed"]);
  });

  it("reads an Acer call from its own record and asks FieldEZ's tables nothing", async () => {
    const row = call({ ticketId: "ACER-1877563C", caseId: "1877563C", serial: "NXABC123" });
    mocks.findCallInReport.mockResolvedValue(found(row));
    mocks.findAcerCalls.mockResolvedValue([acerCall()]);
    const result = await getCustomerCheckCall(superAdmin, "ACER-1877563C");
    expect(result).toMatchObject({
      brand: "Acer",
      sla: null,
      warranty: { state: null, text: "In Warranty" },
      customer: { address: "1, Main Road", alternatePhone: "9876543211" },
      call: { problem: "No display" },
      status: { state: "OPEN", brandStatus: "Partner Accepted" },
    });
    expect(mocks.findSla).not.toHaveBeenCalled();
    expect(mocks.findFieldezFileRows).not.toHaveBeenCalled();
    expect(mocks.findWarranty).not.toHaveBeenCalled();
  });

  it("does not look for other calls by a made-up phone number", async () => {
    mocks.findCallInReport.mockResolvedValue(found(call({ phone: "9999999999", email: "NA" })));
    await getCustomerCheckCall(superAdmin, "WO-035000001");
    expect(mocks.findRelatedCalls.mock.calls[0]?.[1]).toMatchObject({
      phoneDigits: null,
      email: null,
    });
  });

  it("marks a quotation made for another WO of the case, and keeps it out of the history", async () => {
    const quotation = {
      number: "Q-1",
      kind: "PART",
      date: "2026-12-16",
      orderNumber: "WO-035000009",
      baseAmount: 100,
      sgstPercent: 9,
      cgstPercent: 9,
      createdAt: "2026-12-16T05:00:00+00:00",
      sentAt: null,
      sentTo: "",
      sendCount: 0,
      replySeenAt: null,
      paymentSignal: "",
      paymentStatus: "PENDING",
      paidAt: null,
    };
    mocks.findQuotations.mockResolvedValue([
      quotation,
      { ...quotation, number: "Q-2", orderNumber: "WO035000001" },
    ]);
    const result = await getCustomerCheckCall(superAdmin, "WO-035000001");
    expect(result.quotations?.map((item) => item.forThisCall)).toEqual([false, true]);
    expect(result.events.map((event) => event.detail)).toEqual(["", "Q-2"]);

    // Region admins have no Quotations page, so they get none here either.
    mocks.findQuotations.mockClear();
    const regional = await getCustomerCheckCall(salemAdmin, "WO-035000001");
    expect(regional).toMatchObject({ quotations: null, waitingQuotations: [], unavailable: [] });
    expect(regional.events.map((event) => event.kind)).not.toContain("QUOTATION");
    expect(mocks.findQuotations).not.toHaveBeenCalled();
  });

  it("still shows the call when one part of it cannot be read, and names the part", async () => {
    mocks.findMails.mockRejectedValue(new Error("mail table is locked"));
    mocks.findWarranty.mockRejectedValue(new Error("cache is locked"));
    const result = await getCustomerCheckCall(superAdmin, "WO-035000001");
    expect(result.unavailable).toEqual(["Mails", "Warranty"]);
    // "Not checked yet" would be a wrong answer here.
    expect(result.warranty.state).toBeNull();
    expect(result.status.state).toBe("OPEN");
  });

  it("does without a table this database does not have yet", async () => {
    mocks.findExistingTables.mockResolvedValue(new Set<string>());
    const result = await getCustomerCheckCall(superAdmin, "WO-035000001");
    expect(result.unavailable).toEqual([]);
    expect(mocks.findSla).not.toHaveBeenCalled();
  });

  it("stops reading optional parts once it has held the connection long enough", async () => {
    mocks.findFieldezFileRows.mockImplementation(async () => {
      vi.setSystemTime(new Date(TODAY.getTime() + 16_000));
      return [];
    });
    const result = await getCustomerCheckCall(superAdmin, "WO-035000001");
    expect(mocks.findSla).not.toHaveBeenCalled();
    expect(result.unavailable).toContain("SLA");
    expect(result.unavailable).toContain("Other calls");
    expect(result.customerName).toBe("Ravi");
  });
});

describe("getCustomerCheckHistory", () => {
  const report = (date: string): ReportRef => ({
    id: `r-${date}`,
    date,
    madeAt: `${date}T12:00:00+00:00`,
  });
  const dayRow = (day: string, flexStatus: string): DayRow => ({
    day,
    madeAt: `${day}T12:00:00+00:00`,
    changeType: "CARRIED",
    sameDayClosed: false,
    flexStatus,
    rtplStatus: "",
    eveningRtplStatus: "",
    engineer: null,
    workLocation: null,
    part: null,
    remarks: null,
    manualNotes: null,
    rca: null,
  });
  /** `count` days ending on 21 Dec 2026, newest first. */
  const days = (count: number): ReportRef[] =>
    Array.from({ length: count }, (_, back) =>
      report(new Date(Date.UTC(2026, 11, 21) - back * 86_400_000).toISOString().slice(0, 10)),
    );

  it("reads an open call from the day before it was created up to now", async () => {
    mocks.findLastReportOfEachDay.mockResolvedValue(days(2));
    mocks.findDayRows.mockResolvedValue([
      dayRow("2026-12-21", "Elevated"),
      dayRow("2026-12-20", "Partner Accepted"),
    ]);
    const history = await getCustomerCheckHistory(superAdmin, "WO-035000001");
    expect(mocks.findLastReportOfEachDay.mock.calls[0]?.[1]).toMatchObject({
      fromDay: "2026-12-14",
      toDay: "2026-12-21",
    });
    expect(history.since).toBeNull();
    expect(history.entries.map((entry) => entry.to)).toEqual(["Partner Accepted", "Elevated"]);
  });

  it("stops a week after a closed call ended: later reports only repeat it", async () => {
    mocks.findCallInReport.mockResolvedValue(found(call({ changeType: "CLOSED" })));
    mocks.findClosures.mockResolvedValue([
      {
        woId: "WO-035000001",
        caseId: "",
        closedOn: "2026-12-05",
        status: "WO Closed",
        statusRemarks: "",
        failureCode: "",
        resolution: "",
      },
    ]);
    mocks.findLastListedAt.mockResolvedValue("2026-12-06T05:00:00+00:00");
    await getCustomerCheckHistory(superAdmin, "WO-035000001");
    expect(mocks.findLastReportOfEachDay.mock.calls[0]?.[1].toDay).toBe("2026-12-13");
    expect(mocks.findDayRows).not.toHaveBeenCalled();
  });

  it("includes the report a dropped call was last seen in, though it was not that day's last", async () => {
    mocks.findCallInReport.mockResolvedValue({ found: "NOTHING" });
    mocks.findCallsInOlderReports.mockResolvedValue([{ row: call(), report: OLDER }]);
    mocks.findLastReportOfEachDay.mockResolvedValue([report("2026-07-07")]);
    await getCustomerCheckHistory(superAdmin, "WO-035000001");
    const read = mocks.findDayRows.mock.calls[0]?.[2] as ReportRef[];
    expect(read.map((item) => item.id)).toEqual(["r-old", "r-2026-07-07"]);
  });

  it("keeps the newest days when time runs out, and says from when", async () => {
    mocks.findLastReportOfEachDay.mockResolvedValue(days(50));
    mocks.findDayRows
      .mockResolvedValueOnce([dayRow("2026-12-21", "Elevated")])
      .mockRejectedValueOnce(Object.assign(new Error("canceling statement"), { code: "57014" }));
    const history = await getCustomerCheckHistory(superAdmin, "WO-035000001");
    expect(history.entries).toHaveLength(1);
    // The newest report plus 19 more days were read.
    expect(history.since).toBe("2026-12-03");
  });

  it("fails openly when not even the newest days could be read", async () => {
    mocks.findLastReportOfEachDay.mockResolvedValue(days(5));
    mocks.findDayRows.mockRejectedValue(
      Object.assign(new Error("canceling statement"), { code: "57014" }),
    );
    await expect(getCustomerCheckHistory(superAdmin, "WO-035000001")).rejects.toMatchObject({
      statusCode: 503,
    });
  });

  it("does not hide any other failure behind a short history", async () => {
    mocks.findLastReportOfEachDay.mockResolvedValue(days(5));
    mocks.findDayRows.mockRejectedValue(new Error("column does not exist"));
    await expect(getCustomerCheckHistory(superAdmin, "WO-035000001")).rejects.toThrow("column");
  });
});
