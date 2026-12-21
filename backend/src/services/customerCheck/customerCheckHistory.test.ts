import { describe, expect, it, vi } from "vitest";
import {
  buildCallEvents,
  buildDayHistory,
  regionLabel,
  type CallEventSource,
  type DayRow,
} from "./customerCheckHistory.js";

vi.mock("../../config/database.js", () => ({ pool: {}, query: vi.fn(), withTransaction: vi.fn() }));

function dayRow(day: string, overrides: Partial<DayRow> = {}): DayRow {
  return {
    day,
    madeAt: `${day}T12:00:00+00:00`,
    changeType: "CARRIED",
    sameDayClosed: false,
    flexStatus: "Partner Accepted",
    rtplStatus: "Manual entry required",
    eveningRtplStatus: "Manual entry required",
    engineer: null,
    workLocation: "ASPS01461",
    part: null,
    remarks: null,
    manualNotes: null,
    rca: null,
    ...overrides,
  };
}

const lines = (rows: DayRow[]): string[] =>
  buildDayHistory(rows, "HP").map((entry) =>
    [entry.day.slice(8), entry.title, entry.from && `${entry.from} ->`, entry.to]
      .filter(Boolean)
      .join(" "),
  );

describe("buildDayHistory", () => {
  it("lists what the first day says and then only what changed", () => {
    expect(
      lines([
        dayRow("2026-12-01"),
        dayRow("2026-12-02"),
        dayRow("2026-12-03", { flexStatus: "Partner Parts Hold", engineer: "Suresh" }),
      ]),
    ).toEqual([
      "01 FieldEZ status Partner Accepted",
      "01 Region Chennai",
      "03 FieldEZ status Partner Accepted -> Partner Parts Hold",
      "03 Engineer Suresh",
    ]);
  });

  it("puts the days in order whatever order they come in", () => {
    const days = [dayRow("2026-12-02", { flexStatus: "Elevated" }), dayRow("2026-12-01")];
    expect(lines(days)[2]).toBe("02 FieldEZ status Partner Accepted -> Elevated");
  });

  it("does not repeat a status that Evening passed on to the next Morning", () => {
    const rows = [
      dayRow("2026-12-01", { rtplStatus: "Assigned", eveningRtplStatus: "Part Pending" }),
      dayRow("2026-12-02", { rtplStatus: "Part Pending" }),
    ];
    expect(lines(rows).filter((line) => line.includes("Our status"))).toEqual([
      "01 Our status Assigned",
      "01 Our status Assigned -> Part Pending",
    ]);
  });

  it("notices an engineer who was taken off, but not a status nobody filled in yet", () => {
    const rows = [
      dayRow("2026-12-01", { engineer: "Suresh", eveningRtplStatus: "Assigned" }),
      dayRow("2026-12-02"),
    ];
    const last = buildDayHistory(rows, "HP").filter((entry) => entry.day === "2026-12-02");
    expect(last).toEqual([
      expect.objectContaining({ title: "Engineer", from: "Suresh", to: "" }),
    ]);
  });

  it("does not read a closed call's empty cells as something removed", () => {
    const rows = [
      dayRow("2026-12-01", { engineer: "Suresh" }),
      dayRow("2026-12-02", { changeType: "CLOSED" }),
    ];
    expect(lines(rows).at(-1)).toBe("02 Moved to closed in OpenCall");
  });

  it("shows a call that closed and came back", () => {
    const rows = [
      dayRow("2026-12-01"),
      dayRow("2026-12-02", { changeType: "CLOSED" }),
      dayRow("2026-12-03"),
    ];
    expect(buildDayHistory(rows, "HP").map((entry) => entry.kind).slice(-2)).toEqual([
      "CLOSED",
      "REOPENED",
    ]);
  });

  it("has nothing to say about no rows", () => {
    expect(buildDayHistory([], "HP")).toEqual([]);
  });

  it("calls the brand's own status by the right name", () => {
    const rows = [dayRow("2026-12-01", { flexStatus: "Awaiting Onsite Visit" })];
    expect(buildDayHistory(rows, "ACER")[0]).toMatchObject({
      title: "Acer portal status",
      to: "Awaiting Onsite Visit",
    });
  });
});

describe("buildCallEvents", () => {
  const nothing: CallEventSource = {
    createdAt: null,
    closing: null,
    reopenedAt: null,
    vendors: [],
    quotations: [],
    mails: [],
    feedback: null,
  };

  it("adds one entry for each dated thing, on its Indian day", () => {
    const events = buildCallEvents({
      createdAt: "2026-12-01T20:00:00+00:00",
      closing: { day: "2026-12-10", cancelled: false, words: "WO Closed", by: "" },
      reopenedAt: null,
      vendors: [{ name: "Star Service", assignedAt: "2026-12-03T05:00:00+00:00" }],
      quotations: [
        {
          number: "Q-7",
          createdAt: "2026-12-04T05:00:00+00:00",
          sentAt: "2026-12-04T06:00:00+00:00",
          sentTo: "a@example.test",
          paidAt: null,
        },
      ],
      mails: [
        {
          from: "Ravi",
          subject: "Printer",
          receivedAt: "2026-12-05T05:00:00+00:00",
          repliedAt: "2026-12-05T06:00:00+00:00",
        },
      ],
      feedback: { callStatus: "Reached", feedback: "Good", updatedAt: "2026-12-11T05:00:00+00:00" },
    });
    expect(events.map((event) => [event.day, event.title, event.detail])).toEqual([
      ["2026-12-02", "Call created", ""],
      ["2026-12-03", "Given to vendor", "Star Service"],
      ["2026-12-04", "Quotation made", "Q-7"],
      ["2026-12-04", "Quotation sent", "Q-7 to a@example.test"],
      ["2026-12-05", "Mail received from Ravi", "Printer"],
      ["2026-12-05", "Reply sent", "Printer"],
      ["2026-12-11", "Customer feedback taken", "Reached · Good"],
      ["2026-12-10", "Call closed", "WO Closed"],
    ]);
  });

  it("leaves out whatever has no date", () => {
    expect(buildCallEvents(nothing)).toEqual([]);
    const undated = { day: null, cancelled: false, words: "", by: "" };
    expect(buildCallEvents({ ...nothing, closing: undated })).toEqual([]);
  });

  it("names a cancellation and who made it", () => {
    const closing = { day: "2026-12-10", cancelled: true, words: "Call Cancelled", by: "Priya" };
    expect(buildCallEvents({ ...nothing, closing })).toEqual([
      expect.objectContaining({ title: "Call cancelled", detail: "Call Cancelled by Priya" }),
    ]);
  });
});

describe("regionLabel", () => {
  it("names the region and falls back to the code", () => {
    expect(regionLabel("asps01461")).toBe("Chennai");
    expect(regionLabel("ASPS99999")).toBe("ASPS99999");
    expect(regionLabel(null)).toBe("");
  });
});
