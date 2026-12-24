import { describe, expect, it } from "vitest";
import { mapRawWorkOrders, toIsoDate } from "./rawWorkOrders.js";

// The real column layout of rawdata.systimus.in/work_orders.json (the columns the mapper
// reads, in the file's order, with fillers between them).
const COLS = [
  "Category",
  "Segment",
  "Warranty",
  "WO Closed",
  "Corrupt Layout",
  "File name",
  "Ticket No",
  "Case Id",
  "Product Name",
  "Product Serial No",
  "Product Number",
  "Work Location",
  "Customer Pincode",
  "Customer City",
  "Customer State",
  "Call Status",
  "ASP Name",
  "Product Number #2",
  "Customer Type",
  "StartDate",
  "Warranty (raw)",
  "BP CODE",
  "BP NAME",
];

function row(values: Partial<Record<(typeof COLS)[number], unknown>>): unknown[] {
  return COLS.map((col) => (col in values ? values[col as keyof typeof values] : ""));
}

describe("toIsoDate", () => {
  it("reads Excel serial dates and ISO text", () => {
    expect(toIsoDate(45833)).toBe("2025-06-25");
    expect(toIsoDate("2025-06-26")).toBe("2025-06-26");
    expect(toIsoDate("2026-02-12T00:00:00")).toBe("2026-02-12");
  });

  it("rejects shifted cells that are not dates", () => {
    expect(toIsoDate("YES")).toBeNull();
    expect(toIsoDate(632007)).toBeNull();
    expect(toIsoDate(12)).toBeNull();
    expect(toIsoDate("")).toBeNull();
  });
});

describe("mapRawWorkOrders", () => {
  it("maps a clean row", () => {
    const result = mapRawWorkOrders({
      cols: COLS,
      rows: [
        row({
          Segment: "Print",
          Warranty: "In-Warranty",
          "WO Closed": "2025-06-26",
          "Corrupt Layout": "No",
          "Ticket No": "WO-030712821",
          "Case Id": "5112345678",
          "Product Name": "HP Smart Tank 585",
          "Product Serial No": " th53h8w0bx ",
          "Product Number": "1F3Y4A",
          "Work Location": "ASPS01463",
          "Customer Pincode": 600056,
          "Customer City": "thiruvallur",
          "Customer State": "Tamil Nadu",
          "Call Status": "WO CLOSED IN CRM",
          "Customer Type": "Consumer",
          StartDate: 45833,
          "Warranty (raw)": "IW",
        }),
      ],
    });

    expect(result.totalRows).toBe(1);
    expect(result.repairedLayout).toBe(0);
    expect(result.calls).toEqual([
      {
        serial: "TH53H8W0BX",
        ticketNo: "WO030712821",
        caseId: "5112345678",
        productName: "HP Smart Tank 585",
        productNumber: "1F3Y4A",
        segment: "Print",
        warrantyClass: "In-Warranty",
        customerType: "Consumer",
        customerCity: "Thiruvallur",
        customerState: "Tamil Nadu",
        customerPincode: "600056",
        workLocation: "ASPS01463",
        callStatus: "WO CLOSED IN CRM",
        callDate: "2025-06-25",
        closedOn: "2025-06-26",
      },
    ]);
  });

  it("repairs a shifted row instead of inventing a contract customer", () => {
    const [call] = mapRawWorkOrders({
      cols: COLS,
      rows: [
        row({
          Warranty: "Low/Contract",
          "Warranty (raw)": "Low",
          "Corrupt Layout": "Yes",
          "Product Serial No": "TH54UBW0S9",
          "Product Number": "CONS_PRINT_INSTALL",
          "Product Number #2": "1F3Y4A",
          "Work Location": "",
          "ASP Name": "RENDERWAYS TECHNOLOGY PRIVATE LIMITED - Salem",
          "BP CODE": "ASPS01461",
          "Customer City": 636004,
          "Customer Type": "NO",
        }),
      ],
    }).calls;

    expect(call?.warrantyClass).toBe("Unknown");
    expect(call?.customerType).toBe("");
    expect(call?.productNumber).toBe("1F3Y4A");
    // The branch named in ASP Name wins over the file's BP code.
    expect(call?.workLocation).toBe("ASPS01465");
    expect(call?.customerCity).toBe("");
    expect(call?.customerPincode).toBe("636004");
  });

  it("keeps a real out-of-warranty value even on a shifted row", () => {
    const [call] = mapRawWorkOrders({
      cols: COLS,
      rows: [row({ "Corrupt Layout": "Yes", "Warranty (raw)": "OOW Direct", "Product Serial No": "CND123" })],
    }).calls;
    expect(call?.warrantyClass).toBe("Out-of-Warranty");
  });

  it("skips rows with no usable serial", () => {
    const result = mapRawWorkOrders({
      cols: COLS,
      rows: [row({ "Product Serial No": "" }), row({ "Product Serial No": "Z6Z97A NOSN" }), row({ "Product Serial No": "CN1" })],
    });
    expect(result.calls.map((c) => c.serial)).toEqual(["CN1"]);
    expect(result.skippedNoSerial).toBe(2);
  });

  it("refuses a file without the expected shape", () => {
    expect(() => mapRawWorkOrders({ rows: [] })).toThrow(/column list/);
    expect(() => mapRawWorkOrders({ cols: ["Ticket No"], rows: [] })).toThrow(/Product Serial No/);
  });
});
