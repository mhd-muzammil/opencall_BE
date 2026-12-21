/**
 * The "Renderways Ticket" tab of the Open Call Report: every ticket raised in the Renderways
 * website and app, read live. Nothing is written there and nothing is stored here.
 *
 * Counts and customers come through the shared Renderways client. Its ticket list leaves out
 * the device and the address, which this tab shows, so the rows are read here, from the same
 * read-only route.
 */

import { HttpError } from "../../utils/httpError.js";
import { listCustomers, listTickets } from "../renderways/renderwaysClient.js";
import { parseTicketListQuery } from "../renderways/ticketingParams.js";

/** The tab's views, each with Renderways' own name for those tickets. */
const VIEWS = { open: "active", closed: "archived", all: "" };
type View = keyof typeof VIEWS;

const PAGE_SIZE = 50;
/** The most a search lists, which is also the most Renderways sends at once. */
const MAX_FOUND = 100;
/** Each customer a search finds costs one more request. */
const MAX_CUSTOMERS = 10;
/** Fewer letters than this are in nearly every name. */
const MIN_CUSTOMER_SEARCH = 3;
const REQUEST_TIMEOUT_MS = 15_000;

export interface RenderwaysTicketRow {
  id: string;
  ticketNumber: string;
  subject: string;
  category: string;
  serviceMode: string;
  priority: string;
  status: string;
  isOverdue: boolean;
  /** ISO. */
  createdAt: string;
  updatedAt: string;
  customerName: string;
  customerPhone: string;
  technicianName: string;
  device: { type: string; brand: string; model: string; serialNumber: string };
  location: { line1: string; city: string; pincode: string };
}

export interface RenderwaysTicketCounts {
  open: number;
  closed: number;
}

interface TicketPage {
  /** The newest first. */
  tickets: RenderwaysTicketRow[];
  page: number;
  pages: number;
  /** A search found more than it lists. */
  more: boolean;
}

export interface RenderwaysTicketList extends TicketPage {
  counts: RenderwaysTicketCounts;
}

export async function countRenderwaysTickets(): Promise<RenderwaysTicketCounts> {
  const total = async (status: string) =>
    (await listTickets({ status, page: 1, limit: 1 })).pagination.total;
  const [open, closed] = await Promise.all([total(VIEWS.open), total(VIEWS.closed)]);
  return { open, closed };
}

/** `query` is as it came with the request: view (open when left out), search and page. */
export async function getRenderwaysTickets(
  query: Record<string, unknown>,
): Promise<RenderwaysTicketList> {
  const view = (Object.keys(VIEWS) as View[]).find((name) => name === query.view) ?? "open";
  const filter: Params = VIEWS[view] ? { status: VIEWS[view] } : {};
  const { search, page } = parseTicketListQuery(query);

  const list = search ? findTickets(search, filter) : readPage(page, filter);
  // When Renderways cannot be read both fail, and the client says better why than this file.
  list.catch(() => undefined);
  const counts = await countRenderwaysTickets();
  return { counts, ...(await list) };
}

async function readPage(page: number, filter: Params): Promise<TicketPage> {
  const { tickets, pages } = await readTickets({
    ...filter,
    page: String(page),
    limit: String(PAGE_SIZE),
  });
  // Tickets leave a view as they are worked on, and its last page with them.
  return page > pages ? readPage(pages, filter) : { tickets, page, pages, more: false };
}

/**
 * Renderways searches a ticket's number, subject and description, but not who raised it. So
 * the customers are searched as well, and the tickets of those found are added.
 */
async function findTickets(search: string, filter: Params): Promise<TicketPage> {
  const customers = await findCustomerIds(search);
  const lists = await Promise.all(
    [{ search }, ...customers.slice(0, MAX_CUSTOMERS).map((customer) => ({ customer }))].map(
      (by) => readTickets({ ...filter, ...by, limit: String(MAX_FOUND) }),
    ),
  );
  const found = new Map(lists.flatMap((list) => list.tickets).map((row) => [row.id, row]));
  return {
    tickets: [...found.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_FOUND),
    page: 1,
    pages: 1,
    more:
      found.size > MAX_FOUND ||
      customers.length > MAX_CUSTOMERS ||
      lists.some((list) => list.pages > 1),
  };
}

async function findCustomerIds(search: string): Promise<string[]> {
  if (search.length < MIN_CUSTOMER_SEARCH) {
    return [];
  }
  const phone = phoneNumber(search);
  // Renderways keeps a phone number as the customer typed it, spaces and dashes included, and
  // finds only what is written alike. So it is asked for the last digits, which hardly anyone
  // breaks up, and the whole number is compared here.
  const { customers } = await listCustomers({
    search: phone ? phone.slice(-4) : search,
    page: 1,
    limit: phone ? MAX_FOUND : MAX_CUSTOMERS + 1,
  });
  return customers
    .filter((customer) => digitsOf(customer.phone).endsWith(phone))
    .map((customer) => customer.id);
}

const digitsOf = (value: string): string => value.replace(/\D/g, "");

/** The ten digits of a typed mobile number, without its country code; "" for other searches. */
function phoneNumber(search: string): string {
  const digits = digitsOf(search);
  return digits.length >= 10 && /^[\d\s()+-]+$/.test(search) ? digits.slice(-10) : "";
}

// ---- Renderways ------------------------------------------------------------

type Params = Record<string, string>;
type Doc = Record<string, unknown>;

async function readTickets(
  params: Params,
): Promise<{ tickets: RenderwaysTicketRow[]; pages: number }> {
  // The two settings the shared client uses, read the same way.
  const base = (process.env.RENDERWAYS_API_URL ?? "").trim().replace(/\/+$/, "").replace(/\/api$/, "");
  const key = (process.env.RENDERWAYS_API_KEY ?? "").trim();
  const query = new URLSearchParams({ ...params, sort: "-createdAt" });
  try {
    const response = await fetch(`${base}/api/integrations/tickets?${query}`, {
      headers: { "X-Service-Key": key },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`status ${response.status}`);
    }
    const body = (await response.json()) as { tickets: Doc[]; pagination: { pages: number } };
    return { tickets: body.tickets.map(toRow), pages: body.pagination.pages };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    throw new HttpError(502, `The Renderways tickets could not be read (${reason})`);
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const part = (value: unknown): Doc => (value && typeof value === "object" ? (value as Doc) : {});

function toRow(ticket: Doc): RenderwaysTicketRow {
  const customer = part(ticket.customer);
  const device = part(ticket.device);
  const location = part(ticket.location);
  return {
    id: text(ticket._id),
    ticketNumber: text(ticket.ticketNumber),
    subject: text(ticket.subject),
    category: text(ticket.category),
    serviceMode: text(ticket.serviceMode),
    priority: text(ticket.priority),
    status: text(ticket.status),
    isOverdue: ticket.isOverdue === true,
    createdAt: text(ticket.createdAt),
    updatedAt: text(ticket.updatedAt),
    customerName: text(customer.name),
    customerPhone: text(customer.phone),
    technicianName: text(part(ticket.assignedTo).name),
    device: {
      type: text(device.type),
      brand: text(device.brand),
      model: text(device.model),
      serialNumber: text(device.serialNumber),
    },
    location: {
      line1: text(location.line1),
      city: text(location.city),
      pincode: text(location.pincode),
    },
  };
}
