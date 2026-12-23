/**
 * Rows of tickets copied from a sheet into Wipro-Bank Project, first seen on 23 Dec 2026: one
 * ticket a row, the columns TAB separated, no header, an empty line between rows:
 *
 *   (15 digits) ⇥ WO0000003200001 ⇥ New installation ⇥ 10 ⇥ New installation ⇥ Laptop ⇥ ASUS ⇥
 *   W7NXRU000000001 ⇥ (contact) ⇥ (phone) ⇥ (address) ⇥ (pincode)
 *
 * Each row is a call of its own, its WO or INC number the call's number. Nobody has said what
 * the first column (15 digits) and the fourth (10, 9, 7 … 1) are, so they are kept under their
 * column's number. The others are named by what they hold, so a column more or less in a later
 * sheet does not put a value under another's name.
 */
import { clean, sheetLines } from "./wiproBranchRows.js";
import type { CallSummary, Detail, MessageTicket } from "./wiproMessage.js";

const TAB = "\t";
/** A work order or an incident, alone in its cell: WO0000003299985, INC000003126319. */
const TICKET_CELL = /^(?:WO|INC)\d{8,15}$/i;
/** The ticket is one of the first columns; a ticket further on is not what the row is about. */
const TICKET_WITHIN = 3;
/** A branch code first: a row of branches, read by wiproBranchRows.ts. */
const BRANCH_CODE = /^\d{3,6}$/;
/** So many cells at least, so that a line that only names a ticket is never one. */
const MIN_CELLS = 6;
const PINCODE = /^\d{6}$/;
const PHONE = /^(?:\+?91[\s-]?)?[6-9]\d{9}$/;
/** A person's name, as typed in a cell before their number. */
const NAME = /^\p{L}[\p{L} .'-]{1,40}$/u;
/** Ways of leaving a cell empty. */
const EMPTY = /^(?:na|n\/a|nil|-+|\.)?$/i;
const DEVICE =
  /^(?:laptop|desktop|notebook|aio|all[ -]in[ -]one|workstation|thin client|printer|monitor|tablet|server)$/i;
const MAKE = /^(?:hp|dell|lenovo|asus|acer|apple|samsung|lg|msi|toshiba|fujitsu|epson|canon|brother)$/i;
/** What a make's serial number looks like: letters and digits, no spaces. */
const SERIAL = /^(?=.*\d)[A-Z0-9-]{5,25}$/i;
/** Words only, what the work is: "New installation", "CSD Oncall", "OS Migration along with…". */
const WORDS = /^\p{L}[\p{L} &/-]*$/u;
/** The names of the columns of words, in their order. */
const WORD_LABELS = ["Call type", "Work"];

/** The calls in a message of such rows, in the order of the rows. Empty when it has none. */
export function readTicketRows(message: string): MessageTicket[] {
  const rows: { cells: string[]; at: number }[] = [];
  const notes: string[] = [];
  for (const line of sheetLines(message)) {
    if (!line.trim()) {
      continue;
    }
    const cells = cellsOf(line);
    const at = cells ? cells.findIndex((cell) => TICKET_CELL.test(cell)) : -1;
    if (
      cells &&
      at >= 0 &&
      at < TICKET_WITHIN &&
      !BRANCH_CODE.test(cells[0] ?? "") &&
      cells.filter((cell) => !EMPTY.test(cell)).length >= MIN_CELLS
    ) {
      rows.push({ cells, at });
    } else if (!line.includes(TAB)) {
      notes.push(line.trim().replace(/\s+/g, " "));
    }
  }

  const note = rows.length > 0 ? notes.join("\n") : "";
  const calls = new Map<string, MessageTicket>();
  for (const { cells, at } of rows) {
    const call = callOf(cells, at, note);
    if (!calls.has(call.ticketId)) {
      calls.set(call.ticketId, call);
    }
  }
  return [...calls.values()];
}

/** A line's cells: TAB separated, or two spaces or more apart when the TABs became spaces. */
function cellsOf(line: string): string[] | null {
  if (line.includes(TAB)) {
    return line.split(TAB).map(clean);
  }
  const cells = line.trim().split(/ {2,}/).map(clean);
  return cells.length >= MIN_CELLS ? cells : null;
}

function callOf(cells: readonly string[], at: number, note: string): MessageTicket {
  const ticketId = cells[at]!.toUpperCase();
  const details: Detail[] = [];
  const words: string[] = [];
  const contacts: string[] = [];
  const phones: string[] = [];
  let device = "";
  let make = "";
  let address = "";
  let pincode = "";

  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index]!;
    if (index === at || EMPTY.test(cell)) {
      continue;
    }
    const next = cells[index + 1] ?? "";
    if (NAME.test(cell) && isPhone(next) && !DEVICE.test(cell) && !MAKE.test(cell)) {
      contacts.push(cell);
      phones.push(phoneOf(next));
      details.push({ label: "Contact", value: cell }, { label: "Phone", value: phoneOf(next) });
      index += 1;
    } else if (isPhone(cell)) {
      phones.push(phoneOf(cell));
      details.push({ label: "Phone", value: phoneOf(cell) });
    } else if (!pincode && PINCODE.test(cell)) {
      pincode = cell;
      details.push({ label: "Pincode", value: cell });
    } else if (!device && DEVICE.test(cell)) {
      device = cell;
      details.push({ label: "Device", value: cell });
    } else if (!make && MAKE.test(cell)) {
      make = cell;
      details.push({ label: "Make", value: cell });
      if (SERIAL.test(next)) {
        details.push({ label: "Serial no", value: next });
        index += 1;
      }
    } else if (!address && cell.length >= 20 && /\d/.test(cell) && /\p{L}/u.test(cell)) {
      address = cell;
      details.push({ label: "Address", value: cell });
    } else if (WORDS.test(cell) && words.length < WORD_LABELS.length) {
      details.push({ label: WORD_LABELS[words.length]!, value: cell });
      words.push(cell);
    } else {
      details.push({ label: `Column ${index + 1}`, value: cell });
    }
  }
  if (note) {
    details.push({ label: "Note", value: note });
  }

  const machine = [device, make].filter(Boolean).join(" ");
  const work = [...new Set(words.map((word) => word.toLowerCase()))].map(
    (lower) => words.find((word) => word.toLowerCase() === lower)!,
  );
  const summary: CallSummary = {
    // Never empty: the call would then be shown with the whole message, all the other rows too.
    problem: [...work, machine].filter(Boolean).join(" · ") || ownText(cells, at),
    customer: [...new Set(contacts)].join(", "),
    phone: [...new Set(phones)].join(", "),
    address:
      address && pincode && !address.replace(/\D/g, "").includes(pincode)
        ? `${address} ${pincode}`
        : address || pincode,
  };
  return { ticketId, details, summary };
}

const isPhone = (cell: string): boolean => PHONE.test(cell.replace(/\s/g, ""));

/** "91-9876500023" is "9876500023". */
const phoneOf = (cell: string): string => cell.replace(/\D/g, "").slice(-10);

/** What a row says, but for its ticket. */
const ownText = (cells: readonly string[], at: number): string =>
  cells.filter((cell, index) => index !== at && !EMPTY.test(cell)).join(" · ") || cells[at]!;
