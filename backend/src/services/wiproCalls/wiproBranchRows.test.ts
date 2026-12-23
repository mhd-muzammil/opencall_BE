import { describe, expect, it } from "vitest";
import { readBranchRows } from "./wiproBranchRows.js";

const T = "\t";
const row = (...cells: string[]) => cells.join(T);

/** A call's details as "Label: value" lines, in their order. */
const linesOf = (call: { details: { label: string; value: string }[] }) =>
  call.details.map(({ label, value }) => `${label}: ${value}`);

// Rows as they came into Wipro-Bank Project on 22 Dec 2026, copied from a sheet. The first has
// a quote before its address that is never closed.
const rows1896And1912 = [
  row("1896", "Neelangarai", "CHENNAI", "Chennai South", "Bank", "12", '"Indusind Bank Ltd ,Ground Floor, Door No. 3/487,East Coast main road, Kazura Garden, Neelangarai, Chennai,PIN: 600 115 Tamil Nadu', "600115", "Ramesh", "9876500011", "S K Mohan", "9876500012", "local", "22-10-26", "S K Mohan", "NA", "PAV Pending -customer confirmed", "suresh", "", "11th dec"),
  "",
  "",
  "",
  row("1912", "Thiruvanmiyur", "", "Chennai South", "Bank", "15", "INDUSIND BANK LTD, 113/5, TIRUVALLUVAR SALAI, KAMARAJ NAGAR, TIRUVANMIYUR,CHENNAI-600041", "Tamil Nadu", "600041", "K Priya", "8765400013", "Senthil Kumaran", "9876500014", "local", "7-10-26", "Senthil Kumaran", "9876500014", "PAV Pending -customer confirmed", "suresh", "", "11th dec"),
].join("\n");
const cells2065 = ["2065", "RK Salai Mylapore Chennai", "CHENNAI", "Chennai North", "Bank", "31", "Ground & Mezzanine floor, 105 New no 75, Dr R K Salai, Mylapore, Chennai 600004", "Tamil Nadu", "600004", "Kavitha Sundar", "7654300015", "Ayesha Banu S K", "7654300016", "local", "20-10-26", "", "Ayesha Banu S K", "NA", "PAV Pending -customer confirmed"];
const row2280 = row("2280", "Besant Nagar", "CHENNAI", "Chennai South", "Bank", "12", "Ground and Mezzanine Floor, Shubham Apartments , Plot No T 45 & T45B , 7th Avenue, Besant Nagar, Chennai 600090 Tamil Nadu", "Tamil Nadu", "600090", "Yet to join", "Yet to join", "Revathi M", "9876500017", "local", "", "NA", "NA", "NA", "PAV Pending -customer confirmed");
const hdfcList = [
  row("Branch code", "Branch name"),
  row("5300", "Gummidipoondi"),
  row("7496", "Minjur TP"),
  row("7992", "Uthukottai"),
  row("8154", "Tiruchendur"),
  row("8292", "Vilathikulam"),
  row("8362", "Injabakkam"),
  row("8956", "Ullagaram Puzhuthivakkam"),
  row("9077", "Akkarai"),
  "",
  "",
  "HDFC BRANCH VISIT - PENDING —ANYTHING WILL PLAN TOMORROW?",
].join("\n");

describe("the long rows of Wipro-Bank Project", () => {
  it("makes each row a call, its branch code the call's number", () => {
    const calls = readBranchRows(rows1896And1912);
    expect(calls.map(({ ticketId }) => ticketId)).toEqual(["1896", "1912"]);
    expect(calls.map(({ summary }) => summary)).toEqual([
      {
        problem: "PAV Pending -customer confirmed",
        customer: "Neelangarai",
        phone: "Ramesh 9876500011, S K Mohan 9876500012",
        address:
          "Indusind Bank Ltd ,Ground Floor, Door No. 3/487,East Coast main road, Kazura Garden, Neelangarai, Chennai,PIN: 600 115 Tamil Nadu",
      },
      {
        problem: "PAV Pending -customer confirmed",
        customer: "Thiruvanmiyur",
        // The second name with the same number again is one person, said once.
        phone: "K Priya 8765400013, Senthil Kumaran 9876500014",
        address: "INDUSIND BANK LTD, 113/5, TIRUVALLUVAR SALAI, KAMARAJ NAGAR, TIRUVANMIYUR,CHENNAI-600041",
      },
    ]);
  });

  it("names the cells it knows and keeps the others under their column's number", () => {
    const [call] = readBranchRows(row(...cells2065));
    expect(linesOf(call!)).toEqual([
      "Branch code: 2065",
      "Branch name: RK Salai Mylapore Chennai",
      "Status: PAV Pending -customer confirmed",
      "Address: Ground & Mezzanine floor, 105 New no 75, Dr R K Salai, Mylapore, Chennai 600004",
      "Pincode: 600004",
      "Contact: Kavitha Sundar 7654300015",
      "Contact: Ayesha Banu S K 7654300016",
      "Column 3: CHENNAI",
      "Column 4: Chennai North",
      "Column 5: Bank",
      "Column 6: 31",
      "Column 8: Tamil Nadu",
      "Column 14: local",
      "Column 15: 20-10-26",
      // A name without a number after it is not a contact.
      "Column 17: Ayesha Banu S K",
    ]);
  });

  it("does not take 'Yet to join' for a person", () => {
    const [call] = readBranchRows(row2280);
    expect(call!.summary).toEqual({
      problem: "PAV Pending -customer confirmed",
      customer: "Besant Nagar",
      phone: "Revathi M 9876500017",
      address:
        "Ground and Mezzanine Floor, Shubham Apartments , Plot No T 45 & T45B , 7th Avenue, Besant Nagar, Chennai 600090 Tamil Nadu",
    });
    expect(linesOf(call!)).toContain("Column 10: Yet to join");
  });

  it("reads a row whose cells stand two spaces or more apart", () => {
    const [call] = readBranchRows(cells2065.filter(Boolean).join("   "));
    expect(call!.ticketId).toBe("2065");
    expect(call!.summary).toEqual({
      problem: "PAV Pending -customer confirmed",
      customer: "RK Salai Mylapore Chennai",
      phone: "Kavitha Sundar 7654300015, Ayesha Banu S K 7654300016",
      address: "Ground & Mezzanine floor, 105 New no 75, Dr R K Salai, Mylapore, Chennai 600004",
    });
  });

  it("reads a cell that Excel put in quotes for its line break", () => {
    const [call] = readBranchRows(
      row("2065", "RK Salai", "CHENNAI", "Chennai North", "Bank", "31", '"Ground floor, 105 Dr R K Salai,\nMylapore, Chennai 600004"', "Tamil Nadu", "600004", "Kavitha Sundar", "7654300015", "PAV Pending"),
    );
    expect(call!.summary?.address).toBe("Ground floor, 105 Dr R K Salai, Mylapore, Chennai 600004");
    expect(call!.summary?.phone).toBe("Kavitha Sundar 7654300015");
  });

  it("does not let a quote that is never closed swallow the next row", () => {
    const calls = readBranchRows(
      [
        row("1896", "Neelangarai", "CHENNAI", "Chennai South", "Bank", "12", '"Indusind Bank Ltd, Door No. 3/487, East Coast main road, Neelangarai', "600115", "Ramesh", "9876500011", "PAV Pending"),
        row("1912", "Thiruvanmiyur", "CHENNAI", "Chennai South", "Bank", "15", '"INDUSIND BANK LTD, 113/5,\nTIRUVALLUVAR SALAI, CHENNAI-600041"', "600041", "K Priya", "8765400013", "PAV Pending"),
      ].join("\n"),
    );
    expect(calls.map(({ ticketId, summary }) => [ticketId, summary?.address, summary?.phone])).toEqual([
      ["1896", "Indusind Bank Ltd, Door No. 3/487, East Coast main road, Neelangarai 600115", "Ramesh 9876500011"],
      ["1912", "INDUSIND BANK LTD, 113/5, TIRUVALLUVAR SALAI, CHENNAI-600041", "K Priya 8765400013"],
    ]);
  });

  it("writes a number with 91 before it as the number, and adds a pincode the address lacks", () => {
    const [call] = readBranchRows(
      row("1931", "Kalakattur", "KANCHEEPURAM", "Kanchi", "Bank", "4", "PUMS, Kalakattur Hitech Lab, Kancheepuram", "631502", "Suresh", "91-9876500018", "Spare pending"),
    );
    expect(call!.summary).toEqual({
      problem: "Spare pending",
      customer: "Kalakattur",
      phone: "Suresh 9876500018",
      address: "PUMS, Kalakattur Hitech Lab, Kancheepuram 631502",
    });
  });

  it("keeps one call for a branch given twice", () => {
    expect(readBranchRows([row(...cells2065), row(...cells2065)].join("\n"))).toHaveLength(1);
  });
});

describe("a list under a header", () => {
  it("makes each branch a call, with the line below the list for every one", () => {
    const calls = readBranchRows(hdfcList);
    expect(calls.map(({ ticketId }) => ticketId)).toEqual([
      "5300", "7496", "7992", "8154", "8292", "8362", "8956", "9077",
    ]);
    expect(calls[0]).toEqual({
      ticketId: "5300",
      details: [
        { label: "Branch code", value: "5300" },
        { label: "Branch name", value: "Gummidipoondi" },
        { label: "Note", value: "HDFC BRANCH VISIT - PENDING —ANYTHING WILL PLAN TOMORROW?" },
      ],
      summary: {
        problem: "HDFC BRANCH VISIT - PENDING —ANYTHING WILL PLAN TOMORROW?",
        customer: "Gummidipoondi",
        phone: "",
        address: "",
      },
    });
  });

  it("reads the header and the rows typed with spaces", () => {
    const calls = readBranchRows("Branch code   Branch name\n7496   Minjur TP\n9077 Akkarai");
    expect(calls.map(({ ticketId, summary }) => [ticketId, summary?.customer])).toEqual([
      ["7496", "Minjur TP"],
      ["9077", "Akkarai"],
    ]);
  });
});

describe("what is not a row", () => {
  it.each([
    "1896 done",
    "1896  done",
    row("1896", "done"),
    row("1896", "Neelangarai", "visited"),
    "Today scheduled.",
    ".",
    "CURRENT PENDING LIST - PLS CHECK AND SHARE SCHEDULE",
    `Ticket Id :${T}INC-2026-1214-0557\nProblem Desc :${T}Laptop is not charging\nLocation :${T}Chennai-III`,
  ])("%j", (message) => {
    expect(readBranchRows(message)).toEqual([]);
  });
});

describe("a row's problem", () => {
  it("is never another branch's row", () => {
    const sheet = [
      row(...cells2065),
      row("2280", "Besant Nagar", "CHENNAI", "Chennai South", "Bank", "12", "No 7, 7th Avenue, Besant Nagar, Chennai 600090", "600090", "Revathi M", "9876500017", "Customer not reachable"),
      row("1912", "Thiruvanmiyur", "CHENNAI", "Chennai South", "Bank", "15", "No 9, Kamaraj Nagar, Thiruvanmiyur, Chennai 600041", "600041", "K Priya", "8765400013", "Awaiting spare"),
      row("1931", "Kalakattur", "KANCHEEPURAM", "Kanchi", "Bank", "4", "PUMS, Kalakattur Hitech Lab, Kancheepuram", "631502", "Suresh", "9876500018", "NA"),
    ].join("\n");
    expect(readBranchRows(sheet).map(({ ticketId, summary }) => [ticketId, summary?.problem])).toEqual([
      ["2065", "PAV Pending -customer confirmed"],
      ["2280", "Customer not reachable"],
      ["1912", "Awaiting spare"],
      // No status at all: what its own row says.
      ["1931", "Kalakattur · KANCHEEPURAM · Kanchi · Bank · 4 · PUMS, Kalakattur Hitech Lab, Kancheepuram · 631502 · Suresh · 9876500018"],
    ]);
  });

  it("under a header, without a note, is what its own row says", () => {
    const calls = readBranchRows(`${row("Branch code", "Branch name")}\n${row("5300", "Gummidipoondi")}`);
    expect(calls[0]!.summary?.problem).toBe("Gummidipoondi");
  });
});

describe("a line after a row", () => {
  it("is part of the row only when the row's last cell has a quote still open", () => {
    const calls = readBranchRows(
      [
        row(...cells2065),
        row("", "Adyar", "CHENNAI", "Chennai South", "Bank", "9", "No 5, LB Road, Adyar, Chennai 600020", "600020", "Ravi", "9876543210", "PAV Pending"),
        row("1002065", "Adyar", "CHENNAI", "Chennai South", "Bank", "9", "No 5, LB Road, Adyar, Chennai 600020", "600020", "Ravi", "9876543210", "PAV Pending"),
      ].join("\n"),
    );
    expect(calls.map(({ ticketId, summary }) => [ticketId, summary?.problem, summary?.phone])).toEqual([
      ["2065", "PAV Pending -customer confirmed", "Kavitha Sundar 7654300015, Ayesha Banu S K 7654300016"],
    ]);
  });

  it("goes on with a cell whose quote was opened and not closed on its line", () => {
    const [call] = readBranchRows(
      [
        row("1912", "Thiruvanmiyur", "CHENNAI", "Chennai South", "Bank", "15", '"No 9, Kamaraj Nagar,'),
        "Thiruvanmiyur,",
        row('Chennai 600041"', "600041", "K Priya", "8765400013", "PAV Pending"),
        // A quote never closed, so the message is read line by line.
        row("1896", "Neelangarai", "CHENNAI", "Chennai South", "Bank", "12", '"Door No. 3/487, East Coast main road, Neelangarai', "600115", "Ramesh", "9876500011", "PAV Pending"),
      ].join("\n"),
    );
    expect(call!.summary).toEqual({
      problem: "PAV Pending",
      customer: "Thiruvanmiyur",
      phone: "K Priya 8765400013",
      address: "No 9, Kamaraj Nagar, Thiruvanmiyur, Chennai 600041",
    });
  });
});

describe("under a list of two columns", () => {
  it("a remark about a branch is not a branch, and not a note for every one", () => {
    const calls = readBranchRows("Branch code   Branch name\n7496   Minjur TP\n2026 plan tomorrow\n150 units pending\n1896 done today");
    expect(calls).toEqual([
      {
        ticketId: "7496",
        details: [
          { label: "Branch code", value: "7496" },
          { label: "Branch name", value: "Minjur TP" },
        ],
        summary: { problem: "Minjur TP", customer: "Minjur TP", phone: "", address: "" },
      },
    ]);
  });
});
