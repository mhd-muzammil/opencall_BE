import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countRenderwaysTickets, getRenderwaysTickets } from "./renderwaysTickets.js";

/**
 * A stand-in for Renderways' two read-only lists that filters, searches and pages like the
 * real ones (listTickets and listUsers in its controllers). Only the network is faked.
 */

interface Customer {
  _id: string;
  name: string;
  phone: string;
}
interface Ticket {
  _id: string;
  ticketNumber: string;
  subject: string;
  description: string;
  status: string;
  createdAt: string;
  customer: Customer;
  [field: string]: unknown;
}

const OPEN = ["open", "assigned", "in_progress", "awaiting_customer"];
const RAVI = { _id: "c-ravi", name: "Ravi Kumar", phone: "+91 98765-43210" };
const MEENA = { _id: "c-meena", name: "Meena", phone: "9000043210" };

let customers: Customer[];
let tickets: Ticket[];
/** Every request, as "path?query". */
let asked: string[];
/** Answers instead of the lists when it returns something. */
let instead: (path: string, query: URLSearchParams) => Response | undefined;

function ticket(number: number, overrides: Partial<Ticket> = {}): Ticket {
  return {
    _id: `t-${number}`,
    ticketNumber: `RW-2026-${String(number).padStart(4, "0")}`,
    subject: `Problem ${number}`,
    description: "It stopped working",
    status: "open",
    createdAt: new Date(Date.UTC(2026, 10, 1) + number * 60_000).toISOString(),
    customer: RAVI,
    ...overrides,
  };
}

const has = (search: string, ...fields: string[]): boolean =>
  fields.some((field) => field.toLowerCase().includes(search.toLowerCase()));

function answer(path: string, query: URLSearchParams): Response {
  const search = query.get("search") ?? "";
  const status = query.get("status");
  const matches: object[] = path.endsWith("/customers")
    ? customers
        .filter(({ name, phone }) => has(search, name, phone))
        .map((customer) => ({ ...customer, role: "customer" }))
    : tickets
        .filter((entry) => !status || OPEN.includes(entry.status) === (status === "active"))
        .filter((entry) => !query.has("customer") || entry.customer._id === query.get("customer"))
        .filter((entry) => has(search, entry.ticketNumber, entry.subject, entry.description))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const page = Number(query.get("page") ?? 1);
  const limit = Number(query.get("limit") ?? 20);
  return Response.json({
    [path.endsWith("/customers") ? "users" : "tickets"]: matches.slice((page - 1) * limit, page * limit),
    pagination: { page, limit, total: matches.length, pages: Math.ceil(matches.length / limit) || 1 },
  });
}

beforeEach(() => {
  vi.stubEnv("RENDERWAYS_API_URL", "https://renderways.test/api/");
  vi.stubEnv("RENDERWAYS_API_KEY", "the-key");
  customers = [RAVI, MEENA];
  tickets = [];
  asked = [];
  instead = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe("https://renderways.test");
      expect(init.method ?? "GET").toBe("GET");
      expect(new Headers(init.headers).get("x-service-key")).toBe("the-key");
      asked.push(`${url.pathname}${url.search}`);
      return instead(url.pathname, url.searchParams) ?? answer(url.pathname, url.searchParams);
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const numbers = (list: { tickets: { ticketNumber: string }[] }): number[] =>
  list.tickets.map((row) => Number(row.ticketNumber.slice(-4)));

const EACH_STATUS = [...OPEN, "resolved", "closed", "cancelled"].map((status, index) =>
  ticket(index + 1, { status }),
);

describe("the counts", () => {
  it("are of the tickets still worked on and of those done with", async () => {
    tickets = EACH_STATUS;
    expect(await countRenderwaysTickets()).toEqual({ open: 4, closed: 3 });
  });
});

describe("the views", () => {
  beforeEach(() => {
    tickets = EACH_STATUS;
  });

  it("list open, closed or all tickets, the newest first, with both counts", async () => {
    const open = await getRenderwaysTickets({ view: "open" });
    expect(open).toMatchObject({ counts: { open: 4, closed: 3 }, page: 1, pages: 1, more: false });
    expect(numbers(open)).toEqual([4, 3, 2, 1]);
    expect(numbers(await getRenderwaysTickets({ view: "closed" }))).toEqual([7, 6, 5]);
    expect(numbers(await getRenderwaysTickets({ view: "all" }))).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it("start at the open tickets when no known view is asked for", async () => {
    for (const view of [undefined, "", "constructor", ["closed"]]) {
      expect(numbers(await getRenderwaysTickets({ view }))).toEqual([4, 3, 2, 1]);
    }
  });
});

describe("a row", () => {
  it("has the customer, the device, the address and the technician", async () => {
    tickets = [
      ticket(1, {
        subject: " No display ",
        category: "laptop-repair",
        serviceMode: "onsite",
        priority: "urgent",
        status: "assigned",
        isOverdue: true,
        updatedAt: "2026-11-02T09:00:00.000Z",
        assignedTo: { _id: "u-1", name: "Bala Murugan", phone: "9111111111" },
        device: { type: "Laptop", brand: "HP", model: "Pavilion 15", serialNumber: "5CD1", underWarranty: true },
        location: { line1: "12 Main Road", city: "Salem", state: "Tamil Nadu", pincode: "636001", landmark: "" },
        comments: [{ message: "a staff note", isInternal: true }],
      }),
    ];
    expect((await getRenderwaysTickets({})).tickets).toEqual([
      {
        id: "t-1",
        ticketNumber: "RW-2026-0001",
        subject: "No display",
        category: "laptop-repair",
        serviceMode: "onsite",
        priority: "urgent",
        status: "assigned",
        isOverdue: true,
        createdAt: "2026-11-01T00:01:00.000Z",
        updatedAt: "2026-11-02T09:00:00.000Z",
        customerName: "Ravi Kumar",
        customerPhone: "+91 98765-43210",
        technicianName: "Bala Murugan",
        device: { type: "Laptop", brand: "HP", model: "Pavilion 15", serialNumber: "5CD1" },
        location: { line1: "12 Main Road", city: "Salem", pincode: "636001" },
      },
    ]);
  });

  it("is blank where Renderways has nothing", async () => {
    tickets = [ticket(1, { assignedTo: null, device: undefined, location: null })];
    expect((await getRenderwaysTickets({})).tickets[0]).toMatchObject({
      technicianName: "",
      isOverdue: false,
      device: { type: "", brand: "", model: "", serialNumber: "" },
      location: { line1: "", city: "", pincode: "" },
    });
  });
});

describe("the pages", () => {
  beforeEach(() => {
    tickets = Array.from({ length: 120 }, (_, index) => ticket(index + 1));
  });

  it("have fifty tickets each", async () => {
    const second = await getRenderwaysTickets({ page: "2" });
    expect(second).toMatchObject({ page: 2, pages: 3, counts: { open: 120 } });
    expect(numbers(second)).toEqual(Array.from({ length: 50 }, (_, index) => 70 - index));
  });

  it("end at the last one, also when it was further back a moment ago", async () => {
    const last = await getRenderwaysTickets({ page: "9" });
    expect(last).toMatchObject({ page: 3, pages: 3 });
    expect(last.tickets).toHaveLength(20);
    expect(await getRenderwaysTickets({ view: "closed", page: "9" })).toMatchObject({
      tickets: [],
      page: 1,
      pages: 1,
    });
  });
});

describe("a search", () => {
  it("looks at the ticket and at who raised it, and lists each ticket once", async () => {
    tickets = [
      ticket(1, { customer: MEENA, subject: "Ravi's old printer" }),
      ticket(2, { subject: "Ravi's laptop" }),
      ticket(3),
      ticket(4, { customer: MEENA }),
      ticket(5, { status: "closed" }),
    ];
    const found = await getRenderwaysTickets({ search: " ravi " });
    expect(numbers(found)).toEqual([3, 2, 1]);
    expect(found).toMatchObject({ page: 1, pages: 1, more: false, counts: { open: 4, closed: 1 } });
    expect(numbers(await getRenderwaysTickets({ search: "ravi", view: "all" }))).toEqual([5, 3, 2, 1]);
    expect(numbers(await getRenderwaysTickets({ search: "RW-2026-0004" }))).toEqual([4]);
    expect(numbers(await getRenderwaysTickets({ search: "nobody" }))).toEqual([]);
  });

  it("finds a phone number however it was typed, here and there", async () => {
    tickets = [ticket(1), ticket(2, { customer: MEENA })];
    for (const search of ["9876543210", "+91 98765 43210", "098765-43210", "(+91) 9876543210"]) {
      expect(numbers(await getRenderwaysTickets({ search }))).toEqual([1]);
    }
    expect(numbers(await getRenderwaysTickets({ search: "90000432" }))).toEqual([2]);
    expect(numbers(await getRenderwaysTickets({ search: "9876500000" }))).toEqual([]);
  });

  it("leaves the customers out for one or two letters", async () => {
    tickets = [ticket(1, { subject: "TV wall mount" }), ticket(2)];
    expect(numbers(await getRenderwaysTickets({ search: "tv" }))).toEqual([1]);
    expect(asked.filter((request) => request.includes("/customers"))).toEqual([]);
  });

  it("says when it found more tickets than it lists", async () => {
    tickets = Array.from({ length: 130 }, (_, index) => ticket(index + 1));
    const found = await getRenderwaysTickets({ search: "problem" });
    expect(found.more).toBe(true);
    expect(numbers(found)).toEqual(Array.from({ length: 100 }, (_, index) => 130 - index));
  });

  it("says when it found more customers than it asks for", async () => {
    customers = Array.from({ length: 11 }, (_, index) => ({
      _id: `c-${index}`,
      name: `School ${index}`,
      phone: "",
    }));
    tickets = customers.map((customer, index) => ticket(index + 1, { customer }));
    const found = await getRenderwaysTickets({ search: "school" });
    expect(found.more).toBe(true);
    expect(found.tickets).toHaveLength(10);
    customers.pop();
    expect((await getRenderwaysTickets({ search: "school" })).more).toBe(false);
  });
});

describe("when Renderways cannot be read", () => {
  it("says what to set when the link is not set up", async () => {
    vi.stubEnv("RENDERWAYS_API_KEY", "");
    const unset = { statusCode: 503, message: expect.stringContaining("not configured") };
    await expect(countRenderwaysTickets()).rejects.toMatchObject(unset);
    await expect(getRenderwaysTickets({})).rejects.toMatchObject(unset);
    await expect(getRenderwaysTickets({ search: "ravi" })).rejects.toMatchObject(unset);
  });

  it("passes on why Renderways refuses", async () => {
    instead = () => new Response("", { status: 503 });
    await expect(getRenderwaysTickets({})).rejects.toMatchObject({
      statusCode: 502,
      message: expect.stringContaining("service access turned off"),
    });
    instead = () => new Response("", { status: 401 });
    await expect(getRenderwaysTickets({ search: "ravi" })).rejects.toMatchObject({
      statusCode: 502,
      message: expect.stringContaining("rejected the service key"),
    });
  });

  it("does not pass off a list that failed as an empty one", async () => {
    instead = (path, query) =>
      path.endsWith("/tickets") && query.get("limit") !== "1"
        ? new Response("", { status: 500 })
        : undefined;
    const failed = {
      statusCode: 502,
      message: "The Renderways tickets could not be read (status 500)",
    };
    await expect(getRenderwaysTickets({})).rejects.toMatchObject(failed);
    await expect(getRenderwaysTickets({ search: "ravi" })).rejects.toMatchObject(failed);
  });
});
