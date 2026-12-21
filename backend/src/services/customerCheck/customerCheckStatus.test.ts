import { describe, expect, it, vi } from "vitest";
import {
  daysBetween,
  istDay,
  pickClosure,
  resolveCallStatus,
  type CallStatusInput,
  type ClosureEntry,
  type StatusRow,
} from "./customerCheckStatus.js";

// The reconciliation service these rules are shared with opens the pool when it is imported.
vi.mock("../../config/database.js", () => ({ pool: {}, query: vi.fn(), withTransaction: vi.fn() }));

function row(overrides: Partial<StatusRow> = {}): StatusRow {
  return {
    ticketId: "WO-1",
    caseId: "5100",
    serialNo: 1,
    changeType: "CARRIED",
    sameDayClosed: false,
    flexStatus: "Partner Accepted",
    rtplStatus: "Manual entry required",
    eveningRtplStatus: "Manual entry required",
    ...overrides,
  };
}

function closure(overrides: Partial<ClosureEntry> = {}): ClosureEntry {
  return {
    woId: "WO-1",
    caseId: "5100",
    closedOn: "2026-12-10",
    status: "WO Closed",
    statusRemarks: "Part replaced",
    failureCode: "F01",
    resolution: "Fuser changed",
    ...overrides,
  };
}

function resolve(overrides: Partial<CallStatusInput> = {}) {
  return resolveCallStatus({
    row: row(),
    closure: null,
    brand: "HP",
    acer: null,
    reportDate: "2026-12-21",
    inNewestReport: true,
    ...overrides,
  });
}

describe("resolveCallStatus: an HP call", () => {
  it("is open while FieldEZ lists it, and says what it waits at", () => {
    expect(resolve()).toMatchObject({
      state: "OPEN",
      closedOn: null,
      currentStatus: "Partner Accepted",
      currentStatusFrom: "BRAND",
      notes: [],
    });
  });

  it("shows our Evening status before Morning, and Morning before FieldEZ's", () => {
    const morning = row({ rtplStatus: "Engineer Assigned" });
    expect(resolve({ row: morning })).toMatchObject({
      currentStatus: "Engineer Assigned",
      currentStatusFrom: "MORNING",
    });
    expect(resolve({ row: { ...morning, eveningRtplStatus: "Part Pending" } })).toMatchObject({
      currentStatus: "Part Pending",
      currentStatusFrom: "EVENING",
    });
  });

  it("is closed once it has left the open list, with FieldEZ's closing details", () => {
    expect(resolve({ row: row({ changeType: "CLOSED" }), closure: closure() })).toMatchObject({
      state: "CLOSED",
      closedOn: "2026-12-10",
      closedAs: "WO Closed",
      closingRemarks: "Part replaced",
      failureCode: "F01",
      resolution: "Fuser changed",
      notes: [],
    });
  });

  it("is closed when it opened and closed on the same day", () => {
    expect(resolve({ row: row({ sameDayClosed: true }), closure: closure() }).state).toBe("CLOSED");
  });

  it("is cancelled when FieldEZ says so, whatever our own column says", () => {
    const cancelled = closure({ status: "WO Cancelled" });
    const closedHere = row({ changeType: "CLOSED", eveningRtplStatus: "Case-closed" });
    expect(resolve({ row: closedHere, closure: cancelled }).state).toBe("CANCELLED");
  });

  it("goes by our own column until FieldEZ says how the call ended", () => {
    const wordless = closure({ status: "" });
    const cancelledHere = row({ changeType: "CLOSED", eveningRtplStatus: "Call Cancelled" });
    expect(resolve({ row: cancelledHere, closure: wordless }).state).toBe("CANCELLED");
  });

  it("does not make up a closing date when no closing details came", () => {
    const status = resolve({ row: row({ changeType: "CLOSED" }) });
    expect(status).toMatchObject({ state: "CLOSED", closedOn: null, closedAs: "" });
    expect(status.notes).toHaveLength(1);
  });

  it("is closed when FieldEZ closed it after the report was made", () => {
    const status = resolve({ closure: closure({ closedOn: "2026-12-21" }) });
    expect(status).toMatchObject({ state: "CLOSED", closedOn: "2026-12-21" });
    expect(status.notes[0]).toContain("after the latest report");
  });

  it("stays open when the closing is older than the report: the call came back", () => {
    expect(resolve({ closure: closure({ closedOn: "2026-12-20" }) }).state).toBe("OPEN");
  });

  it("stays open when the closing belongs to another WO of the case", () => {
    const other = closure({ woId: "WO-2", closedOn: "2026-12-21" });
    expect(resolve({ closure: other }).state).toBe("OPEN");
  });

  it("says so when our team closed it and FieldEZ has not", () => {
    const status = resolve({ row: row({ eveningRtplStatus: "WO-closed" }) });
    expect(status.state).toBe("OPEN");
    expect(status.notes[0]).toContain("FieldEZ still lists it as open");
  });

  it("is not called open when it is missing from the newest report", () => {
    const status = resolve({ reportDate: "2026-07-01", inNewestReport: false });
    expect(status.state).toBe("NOT_LISTED");
    expect(status.notes).toHaveLength(1);
  });

  it("is closed when it is missing from the newest report and a closing was received", () => {
    const status = resolve({ reportDate: "2026-07-01", inNewestReport: false, closure: closure() });
    expect(status).toMatchObject({ state: "CLOSED", closedOn: "2026-12-10", notes: [] });
  });
});

describe("resolveCallStatus: an Acer call", () => {
  const acerRow = row({ ticketId: "ACER-1877563C", caseId: "1877563C" });

  it("follows the Acer call and not the report row, which can be a day behind", () => {
    const open = { closedAt: null, closedStatus: null, closedBy: null };
    const listedAsClosed = { ...acerRow, changeType: "CLOSED" };
    expect(resolve({ brand: "ACER", row: listedAsClosed, acer: open }).state).toBe("OPEN");
  });

  it("is closed on the Indian day it was closed, by the person who closed it", () => {
    const acer = {
      closedAt: "2026-12-10T20:00:00+00:00",
      closedStatus: "Call Closed",
      closedBy: "Priya",
    };
    expect(resolve({ brand: "ACER", row: acerRow, acer })).toMatchObject({
      state: "CLOSED",
      closedOn: "2026-12-11",
      closedAs: "Call Closed",
      closedBy: "Priya",
    });
  });

  it("is cancelled when that is how it was closed", () => {
    const acer = {
      closedAt: "2026-12-10T05:00:00+00:00",
      closedStatus: "Call Cancelled",
      closedBy: null,
    };
    expect(resolve({ brand: "ACER", row: acerRow, acer }).state).toBe("CANCELLED");
  });
});

describe("pickClosure", () => {
  const first = row({ ticketId: "WO-1", serialNo: 1 });
  const second = row({ ticketId: "WO-2", serialNo: 2 });

  it("takes the WO's own closing first", () => {
    const own = closure({ woId: "WO-2" });
    expect(pickClosure(second, [closure(), own], [first, second])).toBe(own);
  });

  it("gives a closing that names only the case to the case's first call, not to all", () => {
    const caseOnly = closure({ woId: "" });
    expect(pickClosure(first, [caseOnly], [first, second])).toBe(caseOnly);
    expect(pickClosure(second, [caseOnly], [first, second])).toBeNull();
  });

  it("does not use a closing whose WO is in the report", () => {
    const third = row({ ticketId: "WO-3", serialNo: 3 });
    expect(pickClosure(third, [closure()], [first, third])).toBeNull();
  });

  it("does not guess between two closings on one case", () => {
    const closings = [closure({ woId: "WO-8" }), closure({ woId: "WO-9" })];
    expect(pickClosure(first, closings, [first])).toBeNull();
  });

  it("does not match a call without a Case ID to a closing without one", () => {
    const blank = row({ ticketId: "WO-5", caseId: "" });
    expect(pickClosure(blank, [closure({ woId: "WO-9", caseId: "" })], [blank])).toBeNull();
  });
});

describe("istDay and daysBetween", () => {
  it("uses the Indian calendar day", () => {
    expect(istDay("2026-12-10T18:29:00Z")).toBe("2026-12-10");
    expect(istDay("2026-12-10T18:30:00Z")).toBe("2026-12-11");
    expect(istDay(null)).toBeNull();
    expect(istDay("not a date")).toBeNull();
  });

  it("counts whole days and never goes below zero", () => {
    expect(daysBetween("2026-12-01", "2026-12-21")).toBe(20);
    expect(daysBetween("2026-12-21", "2026-12-01")).toBe(0);
    expect(daysBetween(null, "2026-12-01")).toBeNull();
  });
});
