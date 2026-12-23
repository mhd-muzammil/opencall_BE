import { describe, expect, it } from "vitest";
import { readTickets, summarize } from "./wiproMessage.js";

// Messages as they came into the two Wipro groups, typed from screenshots of 22 Dec 2026.
const T = "\t";
const omega0557 = [
  `Ticket Id :${T}INC-2026-1214-0557`,
  `Problem Desc :${T}Hi Team,Karthik Ramans Laptop is not charging and switching on. He also tried with other charger for same system, still it is not working. Please check. Thank you`,
  `Asset Type :${T}Laptop`,
  `Model Name :${T}HP`,
  `System Serial No :${T}5CG0000ABC`,
  `Reason For Replacement :${T}`,
  `Product Warrenty Type :${T}`,
  `Priority :${T}P5`,
  `Entity :${T}`,
  `Project Name :${T}NORTHWIND HEALTH LLC`,
  `Process :${T}Payment Posting`,
  `Impacted User Account :${T}`,
  `Total Count :${T}`,
  `User Working From :${T}WFH`,
  `Delivery Unit :${T}Support`,
  `Shift :${T}Day`,
  `Project Info :${T}`,
  `Issue Occurred :${T}`,
  `Category :${T}System Hardware Issues-WFH(Wipro Support)`,
  `Department :${T}`,
  `Location :${T}Chennai-III`,
  `Request ID :${T}INC-2026-1214-0557`,
  `Service :${T}`,
  `Sub Category :${T}Hardware Issue`,
  `Title :${T}Latop not charging and no`,
].join("\n");
/** Wipro-Omega sends the customer in a message of its own after the ticket. */
const omega0557Customer = [
  "Name :Karthik Raman",
  "Customer ID :INC-2026-1214-0557  Contact :7654300020 / 8765400021",
  "Email :karthik.raman@example.com",
  "Work Location :Omega.Office - Chennai - System  Job OTP :",
  "Address :7C,Lake View Street, Kolathur, chennai = 600099. Landmark = Near Water Tank,Tiruvallur",
].join("\n");
const omega0467Problem =
  "Hello Team,The below-mentioned user has been experiencing a screen flickering issue for more than a week.Employee Name: Meena S Employee ID: 1000123 Previous Ticket: 300456 Correct PIN Code: 600132The previous ticket was cancelled due to an incorrect PIN code. However, 600132 is the correct PIN code for the users locality.Kindly look into this issue and arrange for a resolution at the earliest.Thank you for your support.";
const omega0467 = [
  `Ticket Id :${T}INC-2026-1215-0467`,
  `Problem Desc :${T}${omega0467Problem}`,
  `Asset Type :${T}Monitor`,
  `Model Name :${T}Lenovo`,
  `System Serial No :${T}CHE1/COM/22-23/0001`,
  `Priority :${T}P5`,
  `Project Name :${T}Contoso Holdings, LLC`,
  `Process :${T}AR & Denial Management`,
  `User Working From :${T}WFH`,
  `Delivery Unit :${T}Delivery Unit 4`,
  `Shift :${T}Night`,
  `Category :${T}System Hardware Issues-WFH(Wipro Support)`,
  `Location :${T}Chennai-III`,
  `Request ID :${T}INC-2026-1215-0467`,
  `Sub Category :${T}Hardware Issue`,
  `Title :${T}screen flickering issue`,
  `Contact person EMP ID :${T}1000123`,
  `Submitter Name :${T}Meena S`,
  `LRO :${T}local`,
  `Ticket Category :${T}NORMAL`,
  `Rating :${T}0`,
  `Distance :${T}`,
  `Omega SLA :${T}`,
  "Customer Details",
].join("\n");

const onlyTicket = (message: string) => {
  const tickets = readTickets(message);
  expect(tickets).toHaveLength(1);
  return tickets[0]!;
};

describe("Wipro-Omega's form", () => {
  it("is one call, though it gives the number twice", () => {
    expect(onlyTicket(omega0557).ticketId).toBe("INC-2026-1214-0557");
  });

  it("puts the title before the problem and does not take WFH for the customer", () => {
    expect(summarize(onlyTicket(omega0557).details)).toEqual({
      problem:
        "Latop not charging and no\nHi Team,Karthik Ramans Laptop is not charging and switching on. He also tried with other charger for same system, still it is not working. Please check. Thank you",
      customer: "",
      phone: "",
      address: "Chennai-III",
    });
  });

  it("reads the customer's own message, two fields on one of its lines", () => {
    const ticket = onlyTicket(omega0557Customer);
    expect(ticket.ticketId).toBe("INC-2026-1214-0557");
    expect(summarize(ticket.details)).toEqual({
      problem: "",
      customer: "Karthik Raman",
      phone: "7654300020 / 8765400021",
      address:
        "7C,Lake View Street, Kolathur, chennai = 600099. Landmark = Near Water Tank,Tiruvallur",
    });
  });

  it("makes one call of the two messages, the address before the place", () => {
    // As the store adds up the details of a call's messages.
    const details = [...onlyTicket(omega0557).details, ...onlyTicket(omega0557Customer).details];
    expect(summarize(details)).toMatchObject({
      customer: "Karthik Raman",
      phone: "7654300020 / 8765400021",
      address:
        "7C,Lake View Street, Kolathur, chennai = 600099. Landmark = Near Water Tank,Tiruvallur, Chennai-III",
    });
  });

  it("keeps a problem whole when a person has typed labels in it", () => {
    const ticket = onlyTicket(omega0467);
    expect(ticket.ticketId).toBe("INC-2026-1215-0467");
    expect(summarize(ticket.details)).toEqual({
      problem: `screen flickering issue\n${omega0467Problem}`,
      customer: "Meena S",
      phone: "",
      address: "Chennai-III",
    });
  });

  it("reads 'Customer Details' as a heading, not as a value", () => {
    const labels = onlyTicket(omega0467).details.map(({ label }) => label);
    expect(labels).not.toContain("Omega SLA");
    expect(onlyTicket(omega0467).details.at(-1)).toEqual({ label: "Rating", value: "0" });
  });
});

describe("Wipro-Bank Project", () => {
  it("makes each row of a sheet a call", () => {
    const tickets = readTickets(
      [
        ["2065", "RK Salai Mylapore Chennai", "CHENNAI", "Chennai North", "Bank", "31", "Ground & Mezzanine floor, 105 New no 75, Dr R K Salai, Mylapore, Chennai 600004", "Tamil Nadu", "600004", "Kavitha Sundar", "7654300015", "PAV Pending -customer confirmed"].join(T),
        ["2280", "Besant Nagar", "CHENNAI", "Chennai South", "Bank", "12", "Ground and Mezzanine Floor, Shubham Apartments , Plot No T 45 & T45B , 7th Avenue, Besant Nagar, Chennai 600090 Tamil Nadu", "600090", "Revathi M", "9876500017", "PAV Pending -customer confirmed"].join(T),
      ].join("\n"),
    );
    expect(tickets.map(({ ticketId, summary }) => [ticketId, summary?.customer])).toEqual([
      ["2065", "RK Salai Mylapore Chennai"],
      ["2280", "Besant Nagar"],
    ]);
  });

  it("makes each branch of a list a call", () => {
    const tickets = readTickets(
      `Branch code${T}Branch name\n5300${T}Gummidipoondi\n7496${T}Minjur TP\n\nHDFC BRANCH VISIT - PENDING —ANYTHING WILL PLAN TOMORROW?`,
    );
    expect(tickets.map(({ ticketId }) => ticketId)).toEqual(["5300", "7496"]);
  });

  it.each([".", "Today scheduled.", "CURRENT PENDING LIST - PLS CHECK AND SHARE SCHEDULE", "1896 done"])(
    "leaves %j for a person to read",
    (message) => {
      expect(readTickets(message)).toEqual([]);
    },
  );
});
