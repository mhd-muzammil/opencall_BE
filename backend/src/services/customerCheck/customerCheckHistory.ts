import { CALL_BRAND_LABELS, regionNameForAspCode, type CallBrand } from "@opencall/shared";
import { EMPTY_STATUS_TEXT, isClosedRow, istDay } from "./customerCheckStatus.js";

/**
 * What happened to a call, date by date.
 *
 * Two sources. The report rows say how the call stood at the end of each day: comparing one
 * day with the next gives the changes. Everything else that carries its own time (mail,
 * quotation, feedback, vendor, closing) is added as an event.
 */

export type HistoryKind =
  | "CREATED"
  | "BRAND_STATUS"
  | "STATUS"
  | "ENGINEER"
  | "PART"
  | "REGION"
  | "REMARK"
  | "VENDOR"
  | "MAIL"
  | "QUOTATION"
  | "FEEDBACK"
  | "CLOSED"
  | "REOPENED";

export interface HistoryEntry {
  /** YYYY-MM-DD, IST. */
  day: string;
  /** The exact moment, when one is known. */
  at: string | null;
  kind: HistoryKind;
  title: string;
  /** For a change: what it was. Empty for the first value seen. */
  from: string;
  /** For a change: what it became. Empty when it was removed. */
  to: string;
  detail: string;
}

/** The call's row in the last report of one day. */
export interface DayRow {
  day: string;
  /** When that report was made; orders two reports of one day. */
  madeAt: string;
  changeType: string | null;
  sameDayClosed: boolean;
  flexStatus: string | null;
  rtplStatus: string | null;
  eveningRtplStatus: string | null;
  engineer: string | null;
  workLocation: string | null;
  part: string | null;
  remarks: string | null;
  manualNotes: string | null;
  rca: string | null;
}

const tidy = (value: string | null | undefined): string => {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  return text.toLowerCase() === EMPTY_STATUS_TEXT ? "" : text;
};

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** "ASPS01461" -> "Chennai". Falls back to the code for a location with no region. */
export function regionLabel(workLocation: string | null | undefined): string {
  const code = String(workLocation ?? "").trim().toUpperCase();
  if (!code) {
    return "";
  }
  const name = regionNameForAspCode(code);
  return name === "Unknown Region" ? code : name.charAt(0) + name.slice(1).toLowerCase();
}

interface Tracked {
  key: string;
  kind: HistoryKind;
  title: string;
  /** The day's values in the order they were given. */
  values: (row: DayRow) => string[];
  /** Whether an empty cell after a filled one means somebody emptied it. */
  blankMeansRemoved: boolean;
}

const trackedFor = (brand: CallBrand): readonly Tracked[] => [
  {
    key: "brand",
    kind: "BRAND_STATUS",
    title: brand === "HP" ? "FieldEZ status" : `${CALL_BRAND_LABELS[brand]} portal status`,
    values: (row) => [tidy(row.flexStatus)],
    blankMeansRemoved: false,
  },
  {
    // One line for both columns: Morning starts as yesterday's Evening, so listing them
    // apart would repeat every status on the next day.
    key: "status",
    kind: "STATUS",
    title: "Our status",
    values: (row) => [tidy(row.rtplStatus), tidy(row.eveningRtplStatus)],
    blankMeansRemoved: false,
  },
  {
    key: "engineer",
    kind: "ENGINEER",
    title: "Engineer",
    values: (row) => [tidy(row.engineer)],
    blankMeansRemoved: true,
  },
  {
    key: "region",
    kind: "REGION",
    title: "Region",
    values: (row) => [regionLabel(row.workLocation)],
    blankMeansRemoved: false,
  },
  {
    key: "part",
    kind: "PART",
    title: "Part",
    values: (row) => [tidy(row.part)],
    blankMeansRemoved: false,
  },
  {
    key: "remarks",
    kind: "REMARK",
    title: "Remarks",
    values: (row) => [tidy(row.remarks)],
    blankMeansRemoved: true,
  },
  {
    key: "notes",
    kind: "REMARK",
    title: "Notes",
    values: (row) => [tidy(row.manualNotes)],
    blankMeansRemoved: true,
  },
  {
    key: "rca",
    kind: "REMARK",
    title: "RCA",
    values: (row) => [tidy(row.rca)],
    blankMeansRemoved: false,
  },
];

/** The changes between one day's row and the next, oldest first. */
export function buildDayHistory(rows: readonly DayRow[], brand: CallBrand): HistoryEntry[] {
  const tracked = trackedFor(brand);
  const ordered = [...rows].sort(
    (a, b) => a.day.localeCompare(b.day) || Date.parse(a.madeAt) - Date.parse(b.madeAt),
  );
  const entries: HistoryEntry[] = [];
  const known = new Map<string, string>();
  let wasClosed: boolean | null = null;

  for (const row of ordered) {
    const closed = isClosedRow(row);

    for (const field of tracked) {
      for (const value of field.values(row)) {
        const before = known.get(field.key) ?? "";
        const removed = !value && field.blankMeansRemoved && !closed && before !== "";
        if ((!value && !removed) || same(value, before)) {
          continue;
        }
        known.set(field.key, value);
        entries.push({
          day: row.day,
          at: null,
          kind: field.kind,
          title: field.title,
          from: before,
          to: value,
          detail: "",
        });
      }
    }

    if (wasClosed !== null && closed !== wasClosed) {
      entries.push({
        day: row.day,
        at: null,
        kind: closed ? "CLOSED" : "REOPENED",
        title: closed ? "Moved to closed in OpenCall" : "Back on the open list",
        from: "",
        to: "",
        detail: "",
      });
    }
    wasClosed = closed;
  }

  return entries;
}

/** What `buildCallEvents` needs to know about a call. */
export interface CallEventSource {
  createdAt: string | null;
  closing: { day: string | null; cancelled: boolean; words: string; by: string } | null;
  reopenedAt: string | null;
  vendors: readonly { name: string; assignedAt: string }[];
  quotations: readonly {
    number: string;
    createdAt: string;
    sentAt: string | null;
    sentTo: string;
    paidAt: string | null;
  }[];
  mails: readonly {
    from: string;
    subject: string;
    receivedAt: string;
    repliedAt: string | null;
  }[];
  feedback: { callStatus: string; feedback: string; updatedAt: string } | null;
}

/** The events that carry their own time, in no particular order. */
export function buildCallEvents(source: CallEventSource): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const add = (kind: HistoryKind, at: string | null, title: string, detail = ""): void => {
    const day = istDay(at);
    if (day) {
      entries.push({ day, at, kind, title, from: "", to: "", detail });
    }
  };

  add("CREATED", source.createdAt, "Call created");
  add("REOPENED", source.reopenedAt, "Call opened again");
  for (const vendor of source.vendors) {
    add("VENDOR", vendor.assignedAt, "Given to vendor", vendor.name);
  }
  for (const quotation of source.quotations) {
    add("QUOTATION", quotation.createdAt, "Quotation made", quotation.number);
    add(
      "QUOTATION",
      quotation.sentAt,
      "Quotation sent",
      [quotation.number, quotation.sentTo && `to ${quotation.sentTo}`].filter(Boolean).join(" "),
    );
    add("QUOTATION", quotation.paidAt, "Quotation paid", quotation.number);
  }
  for (const mail of source.mails) {
    // Not "from the customer": it can be HP writing about the same work order.
    add("MAIL", mail.receivedAt, `Mail received from ${mail.from}`, mail.subject);
    add("MAIL", mail.repliedAt, "Reply sent", mail.subject);
  }
  if (source.feedback) {
    add(
      "FEEDBACK",
      source.feedback.updatedAt,
      "Customer feedback taken",
      [source.feedback.callStatus, source.feedback.feedback].filter(Boolean).join(" · "),
    );
  }
  if (source.closing?.day) {
    entries.push({
      day: source.closing.day,
      at: null,
      kind: "CLOSED",
      title: source.closing.cancelled ? "Call cancelled" : "Call closed",
      from: "",
      to: "",
      detail: [source.closing.words, source.closing.by && `by ${source.closing.by}`]
        .filter(Boolean)
        .join(" "),
    });
  }
  return entries;
}
