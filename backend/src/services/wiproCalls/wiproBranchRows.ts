/**
 * Rows copied from a sheet into the Wipro-Bank Project group: one bank branch a row, its branch
 * code first, the columns TAB separated. Each row is a call of its own and its branch code is the
 * call's number. Seen on 22 Dec 2026, the long rows (19 or 20 columns, no header):
 *
 *   2065 ⇥ RK Salai Mylapore Chennai ⇥ CHENNAI ⇥ Chennai North ⇥ Bank ⇥ 31 ⇥ Ground & Mezzanine
 *   floor, 105 New no 75, Dr R K Salai, Mylapore, Chennai 600004 ⇥ Tamil Nadu ⇥ 600004 ⇥
 *   Kavitha Sundar ⇥ 7654300015 ⇥ Ayesha Banu S K ⇥ 7654300016 ⇥ local ⇥ 20-10-26 ⇥ … ⇥
 *   PAV Pending -customer confirmed
 *
 * and a short list under a header of its own, with a line about all of it below:
 *
 *   Branch code ⇥ Branch name
 *   5300 ⇥ Gummidipoondi
 *   HDFC BRANCH VISIT - PENDING —ANYTHING WILL PLAN TOMORROW?
 *
 * Nobody has said yet what every column of the long rows is. The ones that tell what they are by
 * what they hold (the address, the pincode, a name with a phone number after it, the status) get
 * a name; the others are kept as "Column 3", "Column 6"… so that nothing is lost or misnamed.
 */
import type { CallSummary, Detail, MessageTicket } from "./wiproMessage.js";

const TAB = "\t";
/** A branch code: the first cell of a row. */
const CODE = /^\d{3,6}$/;
const HEADER = /^branch\s*code$/i;
/** The same header typed with spaces: "Branch code   Branch name". */
const SPACED_HEADER = /^branch\s*code\s+branch\s*name$/i;
/** Without a header a row needs so many cells, so that a line like "1896 done" is never one. */
const MIN_CELLS = 6;
const PINCODE = /^\d{6}$/;
const PHONE = /^(?:\+?91[\s-]?)?[6-9]\d{9}$/;
const STATUS =
  /\b(?:pending|completed?|done|closed|confirmed|cancell?ed|visited|scheduled|rescheduled|planned|hold|awaiting|assigned|wip|in progress|not reachable|yet to visit)\b/i;
/** Words of a remark, not of a branch's name: "2026 plan tomorrow", "1896 done today". */
const REMARK = /\b(?:today|tomorrow|yesterday|plan|will|please|pls|kindly|units?)\b/i;
/** Ways of leaving a cell empty. */
const EMPTY = /^(?:na|n\/a|nil|-+|\.)?$/i;
/** A person's name, as typed in a cell before their number. */
const NAME = /^\p{L}[\p{L} .'-]{1,40}$/u;
const NOT_A_NAME = /^(?:yet to join|local|outstation|bank|na)$/i;

/** The calls in a message of such rows. Empty when it has none. */
export function readBranchRows(message: string): MessageTicket[] {
  let header: string[] | null = null;
  const rows: string[][] = [];
  const notes: string[] = [];
  /** The row a line without a code goes on with: a cell with a line break in it. */
  let last: string[] | null = null;
  /**
   * The last cell of that row as typed, while its quote is still open: only then is the next
   * line the rest of it. A line after a row is not part of it just because it has TABs.
   */
  let openCell: string | null = null;

  for (const line of sheetLines(message)) {
    if (!line.trim()) {
      last = null;
      openCell = null;
      continue;
    }
    const isTabbed = line.includes(TAB);
    if (!isTabbed && SPACED_HEADER.test(line.trim())) {
      header = ["Branch code", "Branch name"];
      last = null;
      openCell = null;
      continue;
    }
    const cells: string[] | null = isTabbed ? line.split(TAB).map(clean) : spacedCells(line, header);
    if (cells && HEADER.test(cells[0] ?? "")) {
      header = cells;
      last = null;
      openCell = null;
      continue;
    }
    // Under a list of two columns, "1896 done today" is about branch 1896, not a branch.
    const isRemark =
      header?.length === 2 && (STATUS.test(cells?.[1] ?? "") || REMARK.test(cells?.[1] ?? ""));
    if (cells && CODE.test(cells[0] ?? "") && (header || filled(cells) >= MIN_CELLS) && !isRemark) {
      rows.push(cells);
      last = cells;
      openCell = stillOpen(line.split(TAB).at(-1) ?? "");
      continue;
    }
    if (last && openCell !== null) {
      const typed = line.split(TAB);
      const rest = `${openCell} ${typed[0] ?? ""}`;
      last[last.length - 1] = clean(`${last[last.length - 1] ?? ""} ${typed[0] ?? ""}`);
      last.push(...typed.slice(1).map(clean));
      openCell = stillOpen(typed.length > 1 ? (typed.at(-1) ?? "") : rest);
      continue;
    }
    last = null;
    openCell = null;
    // A line with TABs, or with a branch code first, that is not a row is a sheet's line all the
    // same: a row whose code is not filled in, a remark about one branch. It is about no call.
    if (isTabbed || CODE.test(cells?.[0] ?? "")) {
      continue;
    }
    notes.push(line.trim().replace(/\s+/g, " "));
  }

  const note = notes.join("\n");
  const calls = new Map<string, MessageTicket>();
  for (const cells of rows) {
    const call = header ? named(cells, header, note) : guessed(cells, note);
    if (!calls.has(call.ticketId)) {
      calls.set(call.ticketId, call);
    }
  }
  return [...calls.values()];
}

/** A row under a header: every cell under its column's name. */
function named(cells: readonly string[], header: readonly string[], note: string): MessageTicket {
  const details: Detail[] = [];
  cells.forEach((value, index) => {
    if (!EMPTY.test(value)) {
      details.push({ label: header[index] || `Column ${index + 1}`, value });
    }
  });
  if (note) {
    details.push({ label: "Note", value: note });
  }
  const valueOf = (pattern: RegExp) =>
    details.filter(({ label }) => pattern.test(label)).map(({ value }) => value);
  return {
    ticketId: cells[0]!,
    details,
    summary: {
      // Never empty: the call would then be shown with the whole message, all the other rows too.
      problem:
        [...valueOf(/status|remark|work|pending/i), note].filter(Boolean).join("\n") ||
        ownText(cells),
      customer: valueOf(/name/i)[0] ?? "",
      phone: valueOf(/phone|mobile|contact/i).join(", "),
      address: valueOf(/address/i).join(", "),
    },
  };
}

/** A long row without a header: the cells that say what they are by what they hold. */
function guessed(cells: readonly string[], note: string): MessageTicket {
  const branch = EMPTY.test(cells[1] ?? "") ? "" : (cells[1] ?? "");
  const details: Detail[] = [{ label: "Branch code", value: cells[0]! }];
  if (branch) {
    details.push({ label: "Branch name", value: branch });
  }
  const contacts: string[] = [];
  let address = "";
  let pincode = "";
  let status = "";

  for (let index = 2; index < cells.length; index += 1) {
    const cell = cells[index]!;
    if (EMPTY.test(cell)) {
      continue;
    }
    const next = cells[index + 1] ?? "";
    if (NAME.test(cell) && !NOT_A_NAME.test(cell) && isPhone(next)) {
      contacts.push(`${cell} ${phoneOf(next)}`);
      index += 1;
    } else if (isPhone(cell)) {
      contacts.push(phoneOf(cell));
    } else if (!address && cell.length >= 20 && cell.includes(",")) {
      address = cell;
    } else if (!pincode && PINCODE.test(cell)) {
      pincode = cell;
    } else if (!status && STATUS.test(cell)) {
      status = cell;
    } else {
      details.push({ label: `Column ${index + 1}`, value: cell });
      continue;
    }
  }

  const phones = [...new Set(contacts)];
  const wholeAddress =
    address && pincode && !address.replace(/\D/g, "").includes(pincode)
      ? `${address} ${pincode}`
      : address || pincode;
  // The named cells first, in the order a person reads a call.
  details.splice(
    details.length > 1 ? 2 : 1,
    0,
    ...[
      { label: "Status", value: status },
      { label: "Address", value: address },
      { label: "Pincode", value: pincode },
      ...phones.map((value) => ({ label: "Contact", value })),
    ].filter(({ value }) => value),
  );
  if (note) {
    details.push({ label: "Note", value: note });
  }
  const summary: CallSummary = {
    // Never empty: the call would then be shown with the whole message, all the other rows too.
    problem: [status, note].filter(Boolean).join("\n") || ownText(cells),
    customer: branch,
    phone: phones.join(", "),
    address: wholeAddress,
  };
  return { ticketId: cells[0]!, details, summary };
}

const isPhone = (cell: string): boolean => PHONE.test(cell.replace(/\s/g, ""));

/** "91-9876500023" is "9876500023". */
const phoneOf = (cell: string): string => cell.replace(/\D/g, "").slice(-10);

const filled = (cells: readonly string[]): number => cells.filter((cell) => !EMPTY.test(cell)).length;

/** What a row says, but for its code: "Gummidipoondi", "Neelangarai · CHENNAI · …". */
const ownText = (cells: readonly string[]): string =>
  cells.slice(1).filter((cell) => !EMPTY.test(cell)).join(" · ") || cells[0]!;

/** A cell as typed, when it opens a quote that it does not close. */
const stillOpen = (cell: string): string | null =>
  (cell.match(/"/g)?.length ?? 0) % 2 === 1 ? cell : null;

/** A cell without the quote that Excel puts round a cell with a line break, if one is left. */
export function clean(cell: string): string {
  let text = cell.replace(/\s+/g, " ").trim();
  if ((text.match(/"/g)?.length ?? 0) % 2 === 1) {
    text = text.replace(/^"|"$/g, "").trim();
  }
  return text;
}

/**
 * A row with spaces in place of TABs: its cells stand two spaces or more apart. Under a header of
 * two columns one space is enough, as a name may have spaces in it: "7496 Minjur TP".
 */
function spacedCells(line: string, header: readonly string[] | null): string[] | null {
  if (header?.length === 2) {
    const found = /^\s*(\d{3,6})\s+(\S.*)$/.exec(line);
    return found ? [found[1]!, clean(found[2]!)] : null;
  }
  const cells = line.trim().split(/ {2,}/).map(clean);
  return cells.length > 1 ? cells : null;
}

/**
 * The message as the sheet's rows. Excel copies a cell with a line break in it inside quotes;
 * such a cell is read up to its closing quote. When a quote is never closed, or runs on into the
 * next row, it was not Excel's and the message is read line by line as it stands.
 */
export function sheetLines(message: string): string[] {
  const text = message.replace(/\r\n?/g, "\n");
  const lines: string[] = [];
  let current = "";
  let isCellStart = true;
  let isQuoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (isQuoted) {
      if (char === "\n" && /^\d{3,6}\t/.test(text.slice(index + 1, index + 8))) {
        return text.split("\n");
      }
      if (char !== '"') {
        current += char === "\n" ? " " : char;
      } else if (text[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        isQuoted = false;
      }
    } else if (char === '"' && isCellStart && current.includes(TAB)) {
      isQuoted = true;
      isCellStart = false;
    } else if (char === "\n") {
      lines.push(current);
      current = "";
      isCellStart = true;
    } else {
      current += char;
      isCellStart = char === TAB;
    }
  }
  if (isQuoted) {
    return text.split("\n");
  }
  lines.push(current);
  return lines;
}
