import { describe, expect, it } from "vitest";
import { readTickets, summarize } from "./wiproMessage.js";

const idsIn = (message: string) => readTickets(message).map(({ ticketId }) => ticketId);

/** The details of the only ticket in a message, as one object. */
function detailsIn(message: string): Record<string, string> {
  const tickets = readTickets(message);
  expect(tickets).toHaveLength(1);
  return Object.fromEntries(tickets[0]!.details.map(({ label, value }) => [label, value]));
}

describe("the one message known from Wipro-Omega", () => {
  const expected = { "Problem Desc": "Hello Team, the printer in our branch is not working" };

  it("is read when every label has its own line", () => {
    const message =
      "Ticket Id :  INC-2026-1215-0467\nProblem Desc :  Hello Team, the printer in our branch is not working";
    expect(idsIn(message)).toEqual(["INC-2026-1215-0467"]);
    expect(detailsIn(message)).toEqual(expected);
  });

  it("is read when it comes as one line", () => {
    const message =
      "Ticket Id :  INC-2026-1215-0467 Problem Desc :  Hello Team, the printer in our branch is not working";
    expect(idsIn(message)).toEqual(["INC-2026-1215-0467"]);
    expect(detailsIn(message)).toEqual(expected);
  });

  it("is read with WhatsApp's bold, italics and invisible marks", () => {
    expect(
      detailsIn(
        "\u200E*Ticket Id* : _INC-2026-1215-0467_\n*Problem Desc :* Hello Team, the printer in our branch is not working",
      ),
    ).toEqual(expected);
  });
});

describe("the details of a call", () => {
  it("keeps every label as written, known or not", () => {
    expect(
      detailsIn(
        [
          "Ticket Id: INC-2026-1215-0467",
          "Customer Name: Ravi Kumar",
          "Customer Contact No: 98765 43210",
          "Kiosk Type = Passbook printer",
          "Address: 12, Main Road,",
          "Anna Nagar, Chennai 600040",
        ].join("\n"),
      ),
    ).toEqual({
      "Customer Name": "Ravi Kumar",
      "Customer Contact No": "98765 43210",
      "Kiosk Type": "Passbook printer",
      Address: "12, Main Road,\nAnna Nagar, Chennai 600040",
    });
  });

  it("reads several labels from one line, whatever stands between them", () => {
    expect(
      detailsIn("Ticket Id: INC-2026-1215-0467, Customer: Ravi | Contact No: 9876543210; Issue: No power"),
    ).toEqual({ Customer: "Ravi", "Contact No": "9876543210", Issue: "No power" });
  });

  it("leaves out a label with nothing behind it", () => {
    expect(detailsIn("Ticket Id: INC-2026-1215-0467\nCustomer: -\nCity:\n\nIssue: No power")).toEqual({
      Issue: "No power",
    });
  });

  it("takes a value from the line below its label", () => {
    const message = "Ticket Id :\nINC-2026-1215-0467\nProblem Desc :\nNo display";
    expect(idsIn(message)).toEqual(["INC-2026-1215-0467"]);
    expect(detailsIn(message)).toEqual({ "Problem Desc": "No display" });
  });

  it("keeps a problem that is a whole mail, but not what stands apart below another value", () => {
    expect(
      detailsIn(
        "Ticket Id: INC-2026-1215-0467\nProblem Desc: Hello Team,\n\nThe printer is not working.\n\nThanks",
      ),
    ).toEqual({ "Problem Desc": "Hello Team,\n\nThe printer is not working.\n\nThanks" });
    expect(
      detailsIn("Ticket Id: INC-2026-1215-0467\nCity: Salem\n\nPlease attend today"),
    ).toEqual({ City: "Salem" });
  });

  it("does not take a link, a time or a greeting for a label", () => {
    expect(
      detailsIn(
        "Ticket Id: INC-2026-1215-0467\nProblem: No power\nhttps://wipro.test/t/1\nSeen at 10:30 AM\nHello Team: please attend",
      ),
    ).toEqual({
      Problem: "No power\nhttps://wipro.test/t/1\nSeen at 10:30 AM\nHello Team: please attend",
    });
  });

  it("belong to the ticket they are written under", () => {
    expect(
      readTickets(
        [
          "Ticket Id: INC-2026-1215-0467",
          "Problem: No power",
          "",
          "Ticket Id: INC-2026-1215-0468",
          "Problem: Paper jam",
        ].join("\n"),
      ),
    ).toEqual([
      { ticketId: "INC-2026-1215-0467", details: [{ label: "Problem", value: "No power" }] },
      { ticketId: "INC-2026-1215-0468", details: [{ label: "Problem", value: "Paper jam" }] },
    ]);
  });

  it("belong to the ticket below them when they come first", () => {
    const message = "Customer: Ravi Kumar\nTicket No: 5112345678\nIssue: No power";
    expect(idsIn(message)).toEqual(["5112345678"]);
    expect(detailsIn(message)).toEqual({ Customer: "Ravi Kumar", Issue: "No power" });
  });
});

describe("the ticket number", () => {
  it.each([
    ["Ticket Id : inc-2026-1215-0467", "INC-2026-1215-0467"],
    ["Ticket Id : INC 2026 1215 0467", "INC-2026-1215-0467"],
    ["Ticket Id : INC\u20132026\u20131215\u20130467", "INC-2026-1215-0467"],
    ["Incident No: INC0012345", "INC0012345"],
    ["Ticket No - 5112345678", "5112345678"],
    ["Ticket No.12345", "12345"],
    ["Call ID : WIP/2026/00123", "WIP/2026/00123"],
    ["Complaint Number: SR 45012", "SR-45012"],
    ["SR No: 45012, please attend", "45012"],
    ["Docket: BNK-00123", "BNK-00123"],
  ])("is read from %j", (message, ticketId) => {
    expect(idsIn(message)).toEqual([ticketId]);
  });

  it("is read without a label when it is Wipro's own", () => {
    expect(readTickets("INC-2026-1215-0467 closed")).toEqual([
      { ticketId: "INC-2026-1215-0467", details: [] },
    ]);
    expect(idsIn("Please update on INC-2026-1215-0467 and INC-2026-1215-0468")).toEqual([
      "INC-2026-1215-0467",
      "INC-2026-1215-0468",
    ]);
    expect(detailsIn("INC-2026-1215-0467\nCustomer: Ravi\nIssue: No power")).toEqual({
      Customer: "Ravi",
      Issue: "No power",
    });
  });

  it("is read from every line of a list", () => {
    expect(idsIn("Pending:\n1) INC-2026-1215-0467 - part\n2) INC-2026-1215-0468 - Ravi")).toEqual([
      "INC-2026-1215-0467",
      "INC-2026-1215-0468",
    ]);
  });

  it("is not made of another ticket named in the problem", () => {
    expect(
      idsIn("Ticket Id: INC-2026-1215-0467\nProblem: same as INC-2026-1201-0009"),
    ).toEqual(["INC-2026-1215-0467"]);
  });

  it.each([
    "Good morning team",
    ".",
    "",
    "Ticket Id :",
    "Ticket : printer not working",
    "Ticket Date: 21-12-2026",
    "Ticket No: 2026",
    "Ticket No: 21-12-2026",
    "Call me on 9876543210",
    "Contact: 9876543210",
    "Location: Salem\nIssue: No power",
    "Engineer will reach by 10:30",
  ])("is not found in %j", (message) => {
    expect(readTickets(message)).toEqual([]);
  });
});

describe("the summary", () => {
  const summaryOf = (...lines: string[]) =>
    summarize(readTickets(["Ticket Id: INC-2026-1215-0467", ...lines].join("\n"))[0]!.details);

  it("finds the columns under the names they are given", () => {
    expect(
      summaryOf(
        "Bank Name: Indian Bank",
        "Branch: Anna Nagar",
        "Site Address: 12 Main Road",
        "Contact Person: Ravi",
        "Contact: 9876543210",
        "Alternate Mobile: 9123456780",
        "Issue Type: Hardware",
        "Issue Desc: No display",
      ),
    ).toEqual({
      problem: "Hardware\nNo display",
      customer: "Indian Bank, Ravi",
      phone: "9876543210, 9123456780",
      // The line that says it is the address comes first, the branch after it.
      address: "12 Main Road, Anna Nagar",
    });
  });

  it("does not take the engineer, the device or a code for the customer", () => {
    expect(
      summaryOf(
        "Engineer Name: Bala",
        "Engineer Contact No: 9000000000",
        "Product Name: Printer",
        "Branch Code: 0123",
        "Customer ID: 77",
        "Issue Reported By: Dinesh",
        "Complaint Date: 21-12-2026",
        "Product Description: Laser printer",
      ),
    ).toEqual({ problem: "", customer: "", phone: "", address: "" });
  });
});

describe("two spaces in a line", () => {
  it("do not cut a value at words with a colon in it", () => {
    expect(
      detailsIn("Ticket Id :  INC-2026-1215-0467\nAddress :  Door No: 12, Main Road, Anna Nagar"),
    ).toEqual({ Address: "Door No: 12, Main Road, Anna Nagar" });
    expect(
      detailsIn("Ticket Id :  INC-2026-1215-0467\nProblem Desc :  User: Ravi says the laptop is not charging"),
    ).toEqual({ "Problem Desc": "User: Ravi says the laptop is not charging" });
    expect(
      detailsIn(
        "Ticket Id : INC-2026-1215-0467\nProblem Desc : Laptop is not charging.  Customer says: it worked yesterday",
      ),
    ).toEqual({ "Problem Desc": "Laptop is not charging. Customer says: it worked yesterday" });
  });

  it("begin the next field at a label that is known, after a problem in a form too", () => {
    expect(
      detailsIn(
        "Ticket Id : INC-2026-1215-0467\nCustomer : Ravi\nIssue : No display  Contact No : 9876543210\nAddress : 12 Main Road",
      ),
    ).toEqual({ Customer: "Ravi", Issue: "No display", "Contact No": "9876543210", Address: "12 Main Road" });
    expect(idsIn("Customer Name: Ravi\nCity: Salem\nProblem: printer jam  Call ID: WIP/2026/00123\nContact: 9876543210")).toEqual(["WIP/2026/00123"]);
  });
});

describe("a problem that is a whole mail", () => {
  it("is not cut at a line that ends in 'details'", () => {
    const mail = [
      "Ticket Id : INC-2026-1215-0467",
      "Problem Desc : Hello Team,",
      "Please find the below details",
      "The laptop is not booting after the update.",
      "PFB details",
      "Kindly arrange an engineer.",
    ].join("\n");
    expect(detailsIn(mail)).toEqual({
      "Problem Desc":
        "Hello Team,\nPlease find the below details\nThe laptop is not booting after the update.\nPFB details\nKindly arrange an engineer.",
    });
  });
});

describe("a ticket beside the rows of a sheet", () => {
  it("is a call of its own", () => {
    const branchRow = ["2065", "RK Salai", "CHENNAI", "Chennai North", "Bank", "31", "No 5, Main Road, Mylapore, Chennai 600004", "600004", "Ravi", "9876543210", "PAV Pending"].join("\t");
    expect(idsIn(`INC-2026-1215-0467 please attend this branch\n${branchRow}`)).toEqual([
      "2065",
      "INC-2026-1215-0467",
    ]);
  });
});
