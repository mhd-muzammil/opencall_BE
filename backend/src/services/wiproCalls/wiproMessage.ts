/**
 * The rules that find calls in a WhatsApp message from a Wipro group.
 *
 * They were written on 21 Dec 2026 when only one message was known ("Ticket Id :
 * INC-2026-1215-0467 Problem Desc : Hello Team…") and the other group's way of writing was
 * not. So none belongs to one group: a message is read as "Label : value" lines, and one that
 * names no ticket is left for a person to read.
 *
 * Version 2, 22 Dec 2026, from the groups' real messages: Wipro-Omega's form (its labels for the
 * person and the place, its customer's details sent in a message of their own) and
 * Wipro-Bank Project's rows copied from a sheet (wiproBranchRows.ts).
 *
 * Version 3, 23 Dec 2026: Wipro-Bank Project's rows of WO and INC tickets, a call each
 * (wiproTicketRows.ts).
 */
import { readBranchRows } from "./wiproBranchRows.js";
import { readTicketRows } from "./wiproTicketRows.js";

/** Raise it when a rule changes: the reader then goes through every stored message again. */
export const RULES_VERSION = 3;

export interface Detail {
  label: string;
  value: string;
}

export interface MessageTicket {
  ticketId: string;
  /** What the message says about it, as written and in that order. */
  details: Detail[];
  /** The columns, when the message says them outright: a row of a sheet. */
  summary?: CallSummary;
}

/** The details a list has columns for. "" where the message does not say. */
export interface CallSummary {
  problem: string;
  customer: string;
  phone: string;
  address: string;
}

/** "title": a problem's few words, put before its description. */
type Kind = "ticket" | "title" | keyof CallSummary;

/** The first that matches the label's bare words decides. null: a detail without a column. */
const KINDS: readonly [Kind | null, RegExp][] = [
  // Who or when, not what: "Issue reported by", "Ticket date".
  [null, /\b(?:by|on|at|date|time|status|priority|severity)$/],
  // Wipro-Omega's form says where the person works and who they are on the payroll: "User
  // Working From : WFH", "Contact person EMP ID : 1000123", "Work Location : Omega.Office".
  [null, /\b(?:working from|emp(?:loyee)? ?(?:id|code|no)|otp|work location|delivery unit|lro)\b/],
  ["title", /^(?:title|subject)$/],
  [
    "ticket",
    /^(?:(?:wipro|customer|client|new) )?(?:ticket|incident|inc|docket|case|call|complaint|request|service request|sr|work ?order|wo|reference|ref)(?: (?:id|no|num|number|ref|reference))+$|^(?:ticket|incident|docket)$/,
  ],
  ["problem", /\b(?:problem|issue|fault|symptom)\b/],
  // Our side and the device: "Engineer contact no", "Product name".
  [
    null,
    /\b(?:engineer|engg?|technician|vendor|coordinator|manager|asset|model|product|serial|device|machine|project)\b/,
  ],
  ["phone", /\b(?:mobile|mob|phone|cell|tel|telephone)\b|\bcontact(?: (?:no|num|number|details))?$/],
  [
    "address",
    /\b(?:address|location|city|town|district|state|pin ?code|area|place|landmark|branch|site)\b(?! (?:code|id)$)/,
  ],
  ["problem", /\b(?:complaint|description|desc|subject)\b/],
  [
    "customer",
    /^name$|^contact (?:name|person)|\b(?:customer|client|user|caller|bank|school|company|spoc|submitter)\b(?! (?:code|id)$)/,
  ],
];

function kindOf(label: string): Kind | null {
  const words = label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return KINDS.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
}

/** Wipro's own ticket number, wherever it stands: INC-2026-1215-0467, INC0012345. */
const WIPRO_TICKET = /\bINC(?:[\s/_-]*\d{4}[\s/_-]+\d{3,4}[\s/_-]+\d{3,6}|[\s_-]?\d{5,14})\b/gi;

/** What may stand after a ticket label: SR12345, ABC/2026/00123, 5112345678. */
const ANY_TICKET = /^(?:[A-Z]{1,8}[/_-]?){0,3} ?\d[A-Z0-9]*(?:[/_-][A-Z0-9]+)*/i;

/** A year, a date or a time is a number too, but never a ticket. */
const NOT_A_TICKET = /^(?:19|20)\d\d$|^\d{1,4}[/-]\d{1,2}[/-]\d{1,4}$/;

/** One way of writing a ticket number, so that every message about it meets the same call. */
const spelled = (ticketId: string): string =>
  ticketId.trim().toUpperCase().replace(/[\s_-]+/g, "-");

const wiproTicketsIn = (text: string): string[] => [
  ...new Set([...text.matchAll(WIPRO_TICKET)].map(([found]) => spelled(found))),
];

function ticketsOfLabel(value: string): string[] {
  const [line = ""] = value.replace(/^[\s#:.-]+/, "").split("\n");
  const wipro = wiproTicketsIn(line);
  if (wipro.length > 0) {
    return wipro;
  }
  const found = ANY_TICKET.exec(line)?.[0].trim() ?? "";
  const isTicket =
    found.replace(/\D/g, "").length >= 3 && found.length <= 40 && !NOT_A_TICKET.test(found);
  return isTicket ? [spelled(found)] : [];
}

/** The calls one message is about. Empty when it names no ticket. */
export function readTickets(message: string): MessageTicket[] {
  // Rows of a sheet keep their columns in the TABs, which plainText makes spaces.
  const rows = [...readBranchRows(message), ...readTicketRows(message)];
  if (rows.length > 0) {
    // An INC ticket written beside the rows is a call too, as it was before rows were read. Only
    // Wipro's own numbers: what the rows' cells hold is never taken for a ticket.
    const others = readForm(message).filter(
      ({ ticketId }) => /^INC/.test(ticketId) && !rows.some((row) => row.ticketId === ticketId),
    );
    return [...rows, ...others];
  }
  return readForm(message);
}

/** The calls of a message read as "Label : value" lines. */
function readForm(message: string): MessageTicket[] {
  const text = plainText(message);
  const tickets = new Map<string, Detail[]>();
  /** Whose details are being read; what is said before the first ticket is about that one. */
  let current: Detail[] = [];

  for (const { label, value, kind } of readFields(text)) {
    const ids = kind === "ticket" ? ticketsOfLabel(value) : [];
    if (ids.length > 0) {
      current = (tickets.size === 0 ? current : tickets.get(ids[0]!)) ?? [];
      for (const id of ids) {
        tickets.set(id, current);
      }
    } else if (value) {
      current.push({ label, value });
    }
  }

  if (tickets.size === 0) {
    const mentioned = wiproTicketsIn(text);
    for (const id of mentioned) {
      tickets.set(id, mentioned.length === 1 ? current : []);
    }
  }
  return [...tickets].map(([ticketId, details]) => ({ ticketId, details }));
}

export function summarize(details: readonly Detail[]): CallSummary {
  /** The values of one kind; those whose label matches `first` before the others. */
  const all = (kind: Kind, first?: RegExp) => {
    const found = details.filter(({ label }) => kindOf(label) === kind);
    const ordered = first
      ? [...found.filter(({ label }) => first.test(label)), ...found.filter(({ label }) => !first.test(label))]
      : found;
    return ordered.map(({ value }) => value);
  };
  const unique = (values: string[]) => [...new Set(values)];
  return {
    // The title first: the list shows a problem's first hundred letters.
    problem: unique([...all("title"), ...all("problem")]).join("\n"),
    customer: unique(all("customer")).join(", "),
    phone: unique(all("phone")).join(", "),
    // The address itself before a place: "7C, Lake View Street…" before "Chennai-III".
    address: unique(all("address", /address/i)).join(", "),
  };
}

/** Without what WhatsApp adds: invisible marks, and the signs around bold and italic words. */
function plainText(message: string): string {
  return message
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .replace(/[^\S\n]/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\uFF1A/g, ":")
    .replace(/[*~`]/g, "")
    .replace(/(^|\s)_(\S[^_\n]*)_(?=\s|:|$)/gm, "$1$2");
}

interface Field extends Detail {
  kind: Kind | null;
}

/**
 * A heading in a form, not a value: "Customer Details". Two words at most before it, so that a
 * line of a mail ("Please find the below details", "PFB details") stays part of what it is in.
 */
const HEADING = /^(?!(?:please|pfb|kindly|find|below|following|attached)\b)\p{L}+(?: \p{L}+)? details?$/iu;

function readFields(text: string): Field[] {
  const fields: Field[] = [];
  const lines = text.split("\n");
  // A form has a label on line after line. Then a problem is a person's words, and a label in
  // the middle of it ("… Correct PIN Code: 600132 The previous ticket…") is not one.
  const isForm = lines.filter((line) => readField(line) !== null).length >= 3;
  /** The field that lines without a label still belong to. */
  let open: Field | null = null;
  for (const line of lines.flatMap((one) => splitAtLabels(one, isForm))) {
    if (HEADING.test(line.trim())) {
      open = null;
      continue;
    }
    const field = readField(line);
    if (field) {
      fields.push(field);
      open = field;
    } else if (line) {
      if (open) {
        open.value += `${open.value && "\n"}${line}`;
      }
    } else if (open?.kind === "problem") {
      // A problem is often a whole mail, with empty lines in it.
      open.value += "\n";
    } else if (open?.value) {
      open = null;
    }
  }
  for (const field of fields) {
    // "-" and "." are ways to leave a field empty.
    field.value = /[\p{L}\d]/u.test(field.value)
      ? field.value.replace(/\n{3,}/g, "\n\n").trim()
      : "";
  }
  return fields;
}

const GREETING = /^(?:hi|hello|dear|good|team|thanks|thank|regards|note|kindly|please|pls)\b/i;

const isLabel = (label: string): boolean =>
  /^\p{L}[^,;!?]{0,40}$/u.test(label) &&
  label.split(/\s+/).length <= 5 &&
  !/\d{4}/.test(label) &&
  !GREETING.test(label);

function readField(line: string): Field | null {
  // The ticket at the start of a line stands for itself: "1) INC-2026-1215-0467 - printer".
  const [ticket] = wiproTicketsIn(/^[^\p{L}\d]*(?:\d{1,2}[.)]\s*)?(INC[\s\d/_-]+)/iu.exec(line)?.[1] ?? "");
  if (ticket) {
    return { label: "Ticket", value: ticket, kind: "ticket" };
  }

  const [, label = "", mark = "", value = ""] =
    /^[^\p{L}\d]*(\p{L}[^:=]*?)\s*(:-?|=)\s*(.*)$/u.exec(line) ??
    // Without a colon only a label that is known counts: "Ticket No - 12345", "Address - …".
    /^[^\p{L}\d]*(\p{L}[\p{L} ./]*?)\s*( - |-)\s*(.*)$/u.exec(line) ??
    /^[^\p{L}\d]*(\p{L}+ (?:no|id|number))([. ]{1,2})(.*\d.*)$/iu.exec(line) ??
    [];
  if (!isLabel(label) || value.startsWith("//") || (/\d$/.test(label) && /^\d/.test(value))) {
    return null;
  }
  const kind = kindOf(label);
  const isSure = /[:=]/.test(mark) || kind === "ticket" || (mark === " - " && kind !== null);
  return isSure ? { label, value: value.trim(), kind } : null;
}

/** The labels that are known, as a line names them: "Contact No", "Customer Name", "Address". */
const KNOWN_LABEL =
  "(?:(?:customer|client|user|site|branch|bank|alternate|alt|registered) )*(?:" +
  [
    "(?:ticket|incident|case|call|complaint|docket|request|sr|asset|serial|contact|mobile|phone) ?(?:id|no|num|number)",
    "(?:problem|issue|fault|call|complaint) (?:desc|description|details|type)",
    "(?:customer|contact|branch|bank|user|client|site|engineer|product|model) (?:name|person)",
    "problem|issue|complaint|description|customer|contact|mobile|phone|address|location|city|state",
    "pin ?code|branch|bank|priority|severity|product|model|status|remarks?|engineer|category|date",
  ].join("|") +
  ")\\.?";

/** Labels that are looked for inside a line: some send the whole message as one. */
const LABEL_INSIDE = new RegExp("(?<![\\p{L}\\d-])" + KNOWN_LABEL + "(?= ?[:=])", "giu");

/**
 * The labels that may begin a field two spaces after another one on the same line: the known
 * ones, and those of Wipro-Omega's customer message ("Customer ID :…  Contact :…").
 */
const SPACED_LABEL = new RegExp(
  "^(?:" + KNOWN_LABEL + "|customer id|e-?mail(?: id)?|name|work location|job otp|landmark)$",
  "iu",
);

function splitAtLabels(line: string, isForm = false): string[] {
  const first = /^[^\p{L}\d]*(\p{L}[^:=]*?)\s*[:=]/u.exec(line)?.[1] ?? "";
  if (isForm && isLabel(first) && kindOf(first) === "problem") {
    // Labels typed in the problem with one space are part of it; a known label two spaces on
    // begins the next field: "Issue : No display  Contact No : 98765…".
    return splitAtSpacedLabels(line);
  }
  return splitAtSpacedLabels(line).flatMap(splitAtKnownLabels);
}

/**
 * "Customer ID :INC-…  Contact :98765…": two spaces and a known label begin the next field. Not
 * any words before a colon: in "Address :  Door No: 12, …" and "… charging.  Customer says: …"
 * they are part of the value. A label with nothing after it takes what follows as its value.
 */
function splitAtSpacedLabels(line: string): string[] {
  const parts: string[] = [];
  for (const part of line.trim().split(/ {2,}/)) {
    const label = (/^(\p{L}[^:=]{0,40}?)\s*[:=]/u.exec(part)?.[1] ?? "").trim().replace(/\s+/g, " ");
    const previous = parts[parts.length - 1];
    if (previous === undefined) {
      parts.push(part);
    } else if (/^[^:=]*[:=]-?\s*$/.test(previous) || !SPACED_LABEL.test(label)) {
      parts[parts.length - 1] = `${previous} ${part}`;
    } else {
      parts.push(part);
    }
  }
  return parts;
}

function splitAtKnownLabels(line: string): string[] {
  const words = line.trim().replace(/ {2,}/g, " ");
  const colon = words.search(/[:=]/);
  // What the line starts with is its first label; the others are looked for behind that one.
  const from = colon > 0 && isLabel(words.slice(0, colon).trim()) ? colon : 1;
  const cuts = [...words.matchAll(LABEL_INSIDE)].map(({ index }) => index).filter((at) => at >= from);
  return [0, ...cuts].map((at, turn) => {
    const part = words.slice(at, cuts[turn]);
    return turn < cuts.length ? part.replace(/[\s,;|/-]+$/, "") : part.trim();
  });
}
