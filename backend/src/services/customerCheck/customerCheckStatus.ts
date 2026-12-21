import { istCalendarDateOf, type CallBrand } from "@opencall/shared";
import type { BrandCall } from "../../repositories/brandCallRepository.js";
import { classifyClosureStatus } from "../closureDates/closureStatusClassify.js";
import {
  eveningFirstStatus,
  isClosedHereStatus,
} from "../closureDates/closureReconciliationService.js";

/**
 * Whether one call is open, closed or cancelled, and in whose words.
 *
 * HP: a call that has left FieldEZ's open list is closed, and FieldEZ's closing report says
 * when and how. Acer has no file: brand_calls holds when it was closed. The rules are the
 * ones the Records page follows (closureDateEnricher, isCancelledClosure), so the two pages
 * do not disagree about a call.
 */

/** NOT_LISTED: missing from the newest report, and nothing says it was closed. */
export type CallState = "OPEN" | "CLOSED" | "CANCELLED" | "NOT_LISTED";

/** The parts of a report row the state is read from. */
export interface StatusRow {
  ticketId: string;
  caseId: string;
  serialNo: number;
  changeType: string | null;
  sameDayClosed: boolean;
  flexStatus: string | null;
  rtplStatus: string | null;
  eveningRtplStatus: string | null;
}

/** One work order's entry in FieldEZ's closing report. `closedOn` is YYYY-MM-DD. */
export interface ClosureEntry {
  woId: string;
  caseId: string;
  closedOn: string | null;
  status: string;
  statusRemarks: string;
  failureCode: string;
  resolution: string;
}

/** A row of the same report, as far as sharing out a case's closure needs it. */
export type CaseSibling = Pick<StatusRow, "ticketId" | "caseId" | "serialNo">;

export type AcerClosing = Pick<BrandCall, "closedAt" | "closedStatus" | "closedBy">;

export interface CallStatus {
  state: CallState;
  /** YYYY-MM-DD, or null when nobody has given a closing date. */
  closedOn: string | null;
  /** How it ended, in FieldEZ's (for Acer, our team's) words: "WO Closed". */
  closedAs: string;
  closedBy: string;
  closingRemarks: string;
  failureCode: string;
  resolution: string;
  /** What the call is waiting at, or was waiting at when it closed. Empty when nobody said. */
  currentStatus: string;
  /** BRAND: the status where the brand keeps its calls, FieldEZ for HP and its portal for Acer. */
  currentStatusFrom: "EVENING" | "MORNING" | "BRAND" | "";
  /** Plain sentences for anything the reader could otherwise misread. */
  notes: string[];
}

const upper = (value: string | null | undefined): string =>
  String(value ?? "").trim().toUpperCase();

export function isClosedRow(row: Pick<StatusRow, "changeType" | "sameDayClosed">): boolean {
  return row.changeType === "CLOSED" || row.sameDayClosed;
}

/**
 * The closing entry that belongs to this row: by WO first. By Case ID only when the case has
 * exactly one entry, no row in the report owns that entry's WO, and this is the case's first
 * row without an entry of its own. A case can hold several WOs, and giving one closure to
 * each of them would show an open call as closed.
 */
export function pickClosure(
  row: CaseSibling,
  closures: readonly ClosureEntry[],
  siblings: readonly CaseSibling[],
): ClosureEntry | null {
  const wo = upper(row.ticketId);
  const own = closures.find((entry) => entry.woId !== "" && entry.woId === wo);
  if (own) {
    return own;
  }

  const caseId = upper(row.caseId);
  const onCase = caseId ? closures.filter((entry) => entry.caseId === caseId) : [];
  const only = onCase[0];
  if (!only || onCase.length > 1) {
    return null;
  }
  if (only.woId && siblings.some((other) => upper(other.ticketId) === only.woId)) {
    return null;
  }
  const firstWithoutOwn = siblings
    .filter((other) => upper(other.caseId) === caseId)
    .filter((other) => !closures.some((entry) => entry.woId === upper(other.ticketId)))
    .sort((a, b) => a.serialNo - b.serialNo)[0];
  return firstWithoutOwn && upper(firstWithoutOwn.ticketId) === wo ? only : null;
}

/** What the Morning and Evening columns hold until somebody fills them. */
export const EMPTY_STATUS_TEXT = "manual entry required";

function currentStatusOf(row: StatusRow): Pick<CallStatus, "currentStatus" | "currentStatusFrom"> {
  const ours = eveningFirstStatus({
    rtplStatus: row.rtplStatus,
    eveningRtplStatus: row.eveningRtplStatus,
    // Yesterday's status is not today's: with both columns empty, the brand's is the answer.
    previousRtplStatus: null,
  }).trim();
  if (ours && ours.toLowerCase() !== EMPTY_STATUS_TEXT) {
    const fromEvening = ours === String(row.eveningRtplStatus ?? "").trim();
    return { currentStatus: ours, currentStatusFrom: fromEvening ? "EVENING" : "MORNING" };
  }
  const brands = String(row.flexStatus ?? "").trim();
  return { currentStatus: brands, currentStatusFrom: brands ? "BRAND" : "" };
}

const NOT_CLOSED = {
  closedOn: null,
  closedAs: "",
  closedBy: "",
  closingRemarks: "",
  failureCode: "",
  resolution: "",
} as const;

export interface CallStatusInput {
  row: StatusRow;
  closure: ClosureEntry | null;
  brand: CallBrand;
  /** The Acer call itself. Null for HP, or when it could not be read. */
  acer: AcerClosing | null;
  /** YYYY-MM-DD the row's report is for. */
  reportDate: string;
  /** False when the call is missing from the newest report and this is an older row of it. */
  inNewestReport: boolean;
}

export function resolveCallStatus(input: CallStatusInput): CallStatus {
  const { row, closure, brand, acer, reportDate, inNewestReport } = input;
  const current = currentStatusOf(row);

  if (brand !== "HP" && acer) {
    if (!acer.closedAt) {
      return { state: "OPEN", ...NOT_CLOSED, ...current, notes: [] };
    }
    const closedAs = acer.closedStatus?.trim() || "Closed";
    return {
      state: classifyClosureStatus(closedAs) === "cancelled" ? "CANCELLED" : "CLOSED",
      ...NOT_CLOSED,
      closedOn: istDay(acer.closedAt),
      closedAs,
      closedBy: acer.closedBy?.trim() ?? "",
      ...current,
      notes: [],
    };
  }

  const leftOpenList = isClosedRow(row);
  // FieldEZ can close a call after the file the report was made from was pulled. The entry
  // must be this WO's own and no older than the report: an older one is a call that was
  // closed once, came back and is being worked again.
  const closedSinceReport =
    !leftOpenList &&
    closure !== null &&
    closure.woId === upper(row.ticketId) &&
    closure.closedOn !== null &&
    closure.closedOn >= reportDate;

  if (leftOpenList || closedSinceReport) {
    // Until FieldEZ says how the call ended, our own column is the only sign of a cancellation.
    const ownWords = current.currentStatusFrom === "BRAND" ? "" : current.currentStatus;
    const outcome = classifyClosureStatus(closure?.status.trim() || ownWords);
    const notes: string[] = [];
    if (!closure) {
      notes.push(
        brand === "HP"
          ? "FieldEZ no longer lists this call as open, but its closing details have not been received."
          : "This call is closed, but its closing details could not be read.",
      );
    } else if (closedSinceReport && inNewestReport) {
      notes.push(
        "FieldEZ closed this call after the latest report was made, so the Records page still lists it as open.",
      );
    }
    return {
      state: outcome === "cancelled" ? "CANCELLED" : "CLOSED",
      closedOn: closure?.closedOn ?? null,
      closedAs: closure?.status.trim() ?? "",
      closedBy: "",
      closingRemarks: closure?.statusRemarks.trim() ?? "",
      failureCode: closure?.failureCode.trim() ?? "",
      resolution: closure?.resolution.trim() ?? "",
      ...current,
      notes,
    };
  }

  if (!inNewestReport) {
    return {
      state: "NOT_LISTED",
      ...NOT_CLOSED,
      ...current,
      notes: [
        "This call is not in the latest report, and no closing details were received for it. The details here are from the last report that had it.",
      ],
    };
  }

  return {
    state: "OPEN",
    ...NOT_CLOSED,
    ...current,
    notes:
      brand === "HP" &&
      current.currentStatusFrom !== "BRAND" &&
      isClosedHereStatus(current.currentStatus)
        ? ["Our team has marked this call as closed. FieldEZ still lists it as open."]
        : [],
  };
}

/** The IST calendar day (YYYY-MM-DD) an instant falls on. Null for anything unreadable. */
export function istDay(instant: string | null | undefined): string | null {
  const date = new Date(instant ?? "");
  return Number.isNaN(date.getTime()) ? null : istCalendarDateOf(date);
}

/** Whole days from one YYYY-MM-DD to another; never below zero. */
export function daysBetween(from: string | null, to: string | null): number | null {
  if (!from || !to) {
    return null;
  }
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  return Number.isNaN(days) ? null : Math.max(0, days);
}
