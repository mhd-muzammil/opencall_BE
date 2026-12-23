import { describe, expect, it } from "vitest";
import { readTickets } from "./wiproMessage.js";
import { readTicketRows } from "./wiproTicketRows.js";

const T = "\t";
const row = (...cells: string[]) => cells.join(T);

// Rows in the shape that came into Wipro-Bank Project on 23 Dec 2026 (the values made up): the
// spelling as typed there, "laptop" and "DeskTop", a space after a name or a serial, an address
// with no comma, an empty line between rows.
const sheet = [
  row("261691700000001", "WO0000003200001", "New installation", "10", "New installation", "Laptop", "ASUS", "w7nxru000000001", "karthik ", "9876500031", "ground floor plot no 6 lake view street pallikaranai chennai-600100", "600100"),
  row("196221100000002", "INC000003100002", "CSD Oncall", "7", "OS Migration along with data backup", "Desktop", "HP", "1N1000000X", "Meena S", "9876500032", "3/6 ground floor main road ramapuram chennai tamil nadu 600089", "600089"),
  row("196221100000003", "WO0000003200003", "New installation", "6", "New installation", "DeskTop", "LENOVO", "PG0000N7", "Kavitha Sundar", "9876500033", "Indusind bank ltd, Ground Floor, No 16 High Road, Chennai 600077", "600077"),
  row("261691700000004", "WO0000003200004", "CSD Oncall", "1", "OS Migration along with data backup", "laptop", "Asus", "W7NXRU000000004 ", "Ravi", "9876500034", "IndusInd Bank Limited, No 7 Salai Mylapore, Chennai – 600004. ", "600004"),
].join("\n\n");

describe("rows of WO and INC tickets", () => {
  it("make each row a call, its WO or INC number the call's number, in the order of the rows", () => {
    expect(readTicketRows(sheet).map(({ ticketId }) => ticketId)).toEqual([
      "WO0000003200001",
      "INC000003100002",
      "WO0000003200003",
      "WO0000003200004",
    ]);
  });

  it("give each call its own columns", () => {
    expect(readTicketRows(sheet).map(({ summary }) => summary)).toEqual([
      {
        problem: "New installation · Laptop ASUS",
        customer: "karthik",
        phone: "9876500031",
        address: "ground floor plot no 6 lake view street pallikaranai chennai-600100",
      },
      {
        problem: "CSD Oncall · OS Migration along with data backup · Desktop HP",
        customer: "Meena S",
        phone: "9876500032",
        address: "3/6 ground floor main road ramapuram chennai tamil nadu 600089",
      },
      {
        problem: "New installation · DeskTop LENOVO",
        customer: "Kavitha Sundar",
        phone: "9876500033",
        address: "Indusind bank ltd, Ground Floor, No 16 High Road, Chennai 600077",
      },
      {
        problem: "CSD Oncall · OS Migration along with data backup · laptop Asus",
        customer: "Ravi",
        phone: "9876500034",
        address: "IndusInd Bank Limited, No 7 Salai Mylapore, Chennai – 600004.",
      },
    ]);
  });

  it("name the cells by what they hold, and keep the two nobody has named under their number", () => {
    const [call] = readTicketRows(sheet);
    expect(call!.details).toEqual([
      { label: "Column 1", value: "261691700000001" },
      { label: "Call type", value: "New installation" },
      { label: "Column 4", value: "10" },
      { label: "Work", value: "New installation" },
      { label: "Device", value: "Laptop" },
      { label: "Make", value: "ASUS" },
      { label: "Serial no", value: "w7nxru000000001" },
      { label: "Contact", value: "karthik" },
      { label: "Phone", value: "9876500031" },
      { label: "Address", value: "ground floor plot no 6 lake view street pallikaranai chennai-600100" },
      { label: "Pincode", value: "600100" },
    ]);
  });

  it("are read when the TABs became spaces", () => {
    const spaced = [
      "196221100000002   INC000003100002   CSD Oncall   7   OS Migration along with data backup   Desktop   HP   1N1000000X   Meena S   9876500032   3/6 main road chennai 600089   600089",
    ].join("\n");
    expect(readTicketRows(spaced).map(({ ticketId, summary }) => [ticketId, summary?.customer, summary?.phone])).toEqual([
      ["INC000003100002", "Meena S", "9876500032"],
    ]);
  });

  it("add the pincode to an address that lacks it, and keep a line about all of them as a note", () => {
    const calls = readTicketRows(
      `PENDING LIST - PLS CHECK\n${row("196221100000005", "WO0000003200005", "New installation", "3", "New installation", "Laptop", "Dell", "8ABC123", "Senthil", "9876500035", "No 9, Lake View Street, Kolathur", "600099")}`,
    );
    expect(calls[0]!.summary?.address).toBe("No 9, Lake View Street, Kolathur 600099");
    expect(calls[0]!.details.at(-1)).toEqual({ label: "Note", value: "PENDING LIST - PLS CHECK" });
    expect(calls[0]!.summary?.problem).toBe("New installation · Laptop Dell");
  });

  it("keep one call for a ticket given twice", () => {
    const line = sheet.split("\n\n")[1]!;
    expect(readTicketRows(`${line}\n${line}`)).toHaveLength(1);
  });
});

describe("what is not a row of tickets", () => {
  it.each([
    "INC000003100002 please attend",
    row("INC000003100002", "done"),
    `Ticket Id :${T}INC-2026-1214-0557\nProblem Desc :${T}Laptop is not charging\nLocation :${T}Chennai-III`,
    // A branch's row: wiproBranchRows.ts reads it.
    row("2065", "INC000003100002", "CHENNAI", "Chennai North", "Bank", "31", "No 5, Main Road, Chennai 600004", "600004"),
    // A ticket far into a row is not what the row is about.
    row("Kavitha", "9876500033", "Chennai", "600077", "Laptop", "HP", "WO0000003200003"),
  ])("%j", (message) => {
    expect(readTicketRows(message)).toEqual([]);
  });
});

describe("the message's calls", () => {
  it("are the rows, in their order, each once, with the INC rows among them", () => {
    expect(readTickets(sheet).map(({ ticketId }) => ticketId)).toEqual([
      "WO0000003200001",
      "INC000003100002",
      "WO0000003200003",
      "WO0000003200004",
    ]);
  });

  it("and an INC ticket written beside the rows", () => {
    expect(readTickets(`INC000003100009 also pending\n${sheet}`).map(({ ticketId }) => ticketId)).toEqual([
      "WO0000003200001",
      "INC000003100002",
      "WO0000003200003",
      "WO0000003200004",
      "INC000003100009",
    ]);
  });
});
