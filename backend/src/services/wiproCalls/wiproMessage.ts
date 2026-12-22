/**
 * The rules that find calls in a WhatsApp message from a Wipro group.
 *
 * They were written on 21 Dec 2026 when only one message was known ("Ticket Id :
 * INC-2026-1215-0467 Problem Desc : Hello Team…") and the other group's way of writing was
 * not. So none belongs to one group: a message is read as "Label : value" lines, and one that
 * names no ticket is left for a person to read.
 */

/** Raise it when a rule changes: the reader then goes through every stored message again. */
export const RULES_VERSION = 1;

export interface Detail {
  label: string;
  value: string;
}

export interface MessageTicket {
  ticketId: string;
  /** What the message says about it, as written and in that order. */
  details: Detail[];
}

/** The details a list has columns for. "" where the message does not say. */
export interface CallSummary {
  problem: string;
  customer: string;
  phone: string;
  address: string;
}

type Kind = "ticket" | keyof CallSummary;

/** The first that matches the label's bare words decides. null: a detail without a column. */
const KINDS: readonly [Kind | null, RegExp][] = [
  // Who or when, not what: "Issue reported by", "Ticket date".
  [null, /\b(?:by|on|at|date|time|status|priority|severity)$/],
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
    /^name$|^contact (?:name|person)|\b(?:customer|client|user|caller|bank|school|company|spoc)\b(?! (?:code|id)$)/,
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
  const all = (kind: Kind) => [
    ...new Set(details.filter(({ label }) => kindOf(label) === kind).map(({ value }) => value)),
  ];
  return {
    problem: all("problem").join("\n"),
    customer: all("customer").join(", "),
    phone: all("phone").join(", "),
    address: all("address").join(", "),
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

function readFields(text: string): Field[] {
  const fields: Field[] = [];
  /** The field that lines without a label still belong to. */
  let open: Field | null = null;
  for (const line of text.split("\n").flatMap(splitAtLabels)) {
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

/** Labels that are looked for inside a line: some send the whole message as one. */
const LABEL_INSIDE = new RegExp(
  "(?<![\\p{L}\\d-])(?:(?:customer|client|user|site|branch|bank|alternate|alt|registered) )*(?:" +
    [
      "(?:ticket|incident|case|call|complaint|docket|request|sr|asset|serial|contact|mobile|phone) ?(?:id|no|num|number)",
      "(?:problem|issue|fault|call|complaint) (?:desc|description|details|type)",
      "(?:customer|contact|branch|bank|user|client|site|engineer|product|model) (?:name|person)",
      "problem|issue|complaint|description|customer|contact|mobile|phone|address|location|city|state",
      "pin ?code|branch|bank|priority|severity|product|model|status|remarks?|engineer|category|date",
    ].join("|") +
    ")\\.?(?= ?[:=])",
  "giu",
);

function splitAtLabels(line: string): string[] {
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
