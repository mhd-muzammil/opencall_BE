import { brandForTicketId, CALL_BRAND_LABELS, istTodayIso } from "@opencall/shared";
import type { PoolClient } from "pg";
import {
  findAcerCalls,
  findCallInReport,
  findCallsInOlderReports,
  findCaseSiblings,
  findClosures,
  findDayRows,
  findExistingTables,
  findFeedback,
  findFieldezFileRows,
  findLastListedAt,
  findLastReportOfEachDay,
  findMails,
  findNewestReport,
  findQuotations,
  findRelatedCalls,
  findSla,
  findVendors,
  findWaitingQuotations,
  findWarranty,
  reportHasId,
  searchReport,
  type AcerCall,
  type CallRow,
  type FeedbackInfo,
  type FieldezFileRow,
  type MailInfo,
  type QuotationInfo,
  type ReportRef,
  type SlaInfo,
} from "../../repositories/customerCheckRepository.js";
import type { AuthenticatedUser } from "../../types/auth.js";
import { badRequest, forbidden, HttpError, notFound } from "../../utils/httpError.js";
import { getCell } from "../excelParser/rowAccess.js";
import { selectAddress } from "../geo/addressSelector.js";
import {
  cleanRequiredString,
  normalizeTicketId,
  parseExcelDate,
} from "../normalization/valueNormalizer.js";
import { findAllowedRegionsForUser } from "../rbac/regionAccessService.js";
import { aspCodesForRegion } from "../rbac/regionRowAccess.js";
import { isNoSerialValue, normalizeSerial } from "../warranty/serialExtractor.js";
import {
  attempt,
  createLane,
  isStatementTimeout,
  setStatementTimeout,
  withReadOnlyConnection,
} from "./customerCheckConnection.js";
import {
  buildCallEvents,
  buildDayHistory,
  regionLabel,
  type DayRow,
  type HistoryEntry,
} from "./customerCheckHistory.js";
import {
  MIN_SEARCH_LENGTH,
  parseCustomerCheckSearch,
  PHONE_LENGTH,
  ticketSpellings,
} from "./customerCheckSearchTerms.js";
import {
  daysBetween,
  istDay,
  pickClosure,
  resolveCallStatus,
  type CallStatus,
} from "./customerCheckStatus.js";

/**
 * Customer Check Status: find a call by WO, Case ID, phone, name, e-mail or serial, and see
 * everything OpenCall knows about it in one place. Read only.
 */

/** The page's key in USER_SECTIONS; the Admin Console grants it like any other section. */
export const CUSTOMER_CHECK_SECTION = "customer-check-status";

const MAX_RESULTS = 50;
const MAX_MAILS = 20;
/** Any one statement of a search or of a call's details. */
const STATEMENT_TIMEOUT_MS = 8_000;
/** All the optional parts of a call together; the ones left when it runs out are skipped. */
const CALL_PARTS_BUDGET_MS = 15_000;

const MAX_HISTORY_REPORTS = 400;
const REPORTS_PER_READ = 20;
const HISTORY_BUDGET_MS = 12_000;
/** How far back to look when the call has no created date. */
const HISTORY_DAYS_WITHOUT_CREATED = 60;
/** A closed call shows up as closed a few days late when no report is made over a holiday. */
const DAYS_AFTER_CLOSING = 7;

// The day-by-day history is the one slow read, so it cannot hold up a search.
const lookupLane = createLane(3);
const historyLane = createLane(2);

// ---------------------------------------------------------------- who may see what

interface Scope {
  /**
   * The Quotations page is for super admins alone; region admins do not see it. This page
   * keeps to that instead of becoming a way round it.
   */
  seesQuotations: boolean;
  /** Null means every region. */
  aspCodes: string[] | null;
  /** The names region mailboxes are filed under; null means every region. */
  mailRegions: string[] | null;
}

async function scopeFor(user: AuthenticatedUser): Promise<Scope> {
  if (
    user.role !== "SUPER_ADMIN" &&
    user.accessibleSections !== null &&
    !user.accessibleSections.includes(CUSTOMER_CHECK_SECTION)
  ) {
    throw forbidden("Customer Check Status is not switched on for this login");
  }
  const seesQuotations = user.role === "SUPER_ADMIN";
  const regions = await findAllowedRegionsForUser(user);
  if (regions === null) {
    return { seesQuotations, aspCodes: null, mailRegions: null };
  }
  return {
    seesQuotations,
    aspCodes: [...new Set(regions.flatMap((region) => [...aspCodesForRegion(region)]))],
    mailRegions: regions.map((region) => region.name.trim().toUpperCase()),
  };
}

// ---------------------------------------------------------------- open or closed

interface FoundCall {
  row: CallRow;
  /** The report the row was read from. */
  report: ReportRef;
}

const upper = (value: string): string => value.trim().toUpperCase();

interface CallState {
  status: CallStatus;
  acer: AcerCall | null;
}

/** The state of several calls at once, in the order given. */
async function readStates(
  client: PoolClient,
  newest: ReportRef,
  calls: readonly FoundCall[],
): Promise<CallState[]> {
  if (calls.length === 0) {
    return [];
  }
  const closures = await findClosures(
    client,
    calls.map((call) => upper(call.row.ticketId)),
    calls.map((call) => upper(call.row.caseId)).filter(Boolean),
  );

  // Only a call that could take a closure by its Case ID needs its case's other rows.
  const byCaseOnly = calls.filter(
    (call) =>
      call.report.id === newest.id &&
      !closures.some((entry) => entry.woId === upper(call.row.ticketId)) &&
      closures.some((entry) => entry.caseId !== "" && entry.caseId === upper(call.row.caseId)),
  );
  const siblings = byCaseOnly.length
    ? await findCaseSiblings(
        client,
        newest.id,
        byCaseOnly.map((call) => upper(call.row.caseId)),
        closures.map((entry) => entry.woId).filter(Boolean),
      )
    : [];

  const acerTickets = calls
    .map((call) => upper(call.row.ticketId))
    .filter((ticketId) => brandForTicketId(ticketId) === "ACER");
  const acerCalls =
    acerTickets.length && (await findExistingTables(client, ["brand_calls"])).has("brand_calls")
      ? await findAcerCalls(client, acerTickets)
      : [];

  return calls.map(({ row, report }) => {
    const acer = acerCalls.find((call) => upper(call.ticketId) === upper(row.ticketId)) ?? null;
    return {
      acer,
      status: resolveCallStatus({
        row,
        closure: pickClosure(row, closures, siblings),
        brand: brandForTicketId(row.ticketId),
        acer,
        reportDate: report.date,
        inNewestReport: report.id === newest.id,
      }),
    };
  });
}

// ---------------------------------------------------------------- search

export interface CustomerCheckListItem {
  ticketId: string;
  caseId: string;
  brand: string;
  region: string;
  customerName: string;
  accountName: string;
  phone: string;
  email: string;
  product: string;
  serial: string;
  createdAt: string | null;
  status: Pick<
    CallStatus,
    "state" | "closedOn" | "closedAs" | "currentStatus" | "currentStatusFrom"
  >;
  /** What the search text matched, or what this call shares with the one on screen. */
  matchedOn: string[];
  /** YYYY-MM-DD of the last report that had the call; null when it is in the newest one. */
  lastSeen: string | null;
}

export interface CustomerCheckSearchResult {
  /** The report the answer comes from. Null when no report exists yet. */
  report: Pick<ReportRef, "date" | "madeAt"> | null;
  results: CustomerCheckListItem[];
  /** Every match, of which `results` holds the first ones. */
  total: number;
  /** True when older reports should have been searched too but took too long. */
  olderReportsSkipped: boolean;
}

function toListItem(
  call: FoundCall,
  status: CallStatus,
  matchedOn: string[],
  newest: ReportRef,
): CustomerCheckListItem {
  const { row, report } = call;
  return {
    ticketId: row.ticketId,
    caseId: row.caseId,
    brand: CALL_BRAND_LABELS[brandForTicketId(row.ticketId)],
    region: regionLabel(row.workLocation),
    customerName: row.customerName || row.accountName,
    accountName: row.accountName,
    phone: row.phone,
    email: row.email,
    product: row.product,
    serial: row.serial,
    createdAt: row.createdAt,
    status: {
      state: status.state,
      closedOn: status.closedOn,
      closedAs: status.closedAs,
      currentStatus: status.currentStatus,
      currentStatusFrom: status.currentStatusFrom,
    },
    matchedOn,
    lastSeen: report.id === newest.id ? null : report.date,
  };
}

export async function searchCustomerCheck(
  user: AuthenticatedUser,
  rawText: unknown,
): Promise<CustomerCheckSearchResult> {
  const scope = await scopeFor(user);
  const terms = parseCustomerCheckSearch(rawText);
  if (!terms) {
    throw badRequest(`Type at least ${MIN_SEARCH_LENGTH} letters or numbers`);
  }

  return lookupLane(() =>
    withReadOnlyConnection(STATEMENT_TIMEOUT_MS, async (client) => {
      const newest = await findNewestReport(client);
      if (!newest) {
        return { report: null, results: [], total: 0, olderReportsSkipped: false };
      }

      const found = await searchReport(client, {
        reportId: newest.id,
        terms,
        aspCodes: scope.aspCodes,
        limit: MAX_RESULTS,
      });
      let calls = found.hits.map((hit) => ({
        row: hit.row,
        report: newest,
        matchedOn: [hit.matchedOn],
      }));
      let total = found.total;
      let olderReportsSkipped = false;

      // The newest report carries nearly every call ever seen, closed ones too. The few it
      // lacks can only be looked up by exact WO, Case ID or serial. A call it does have, but
      // which this login may not see, stays unseen.
      const { idKey } = terms;
      if (calls.length === 0 && idKey && !(await reportHasId(client, newest.id, idKey))) {
        const older = await attempt(client, () =>
          findCallsInOlderReports(client, {
            ticketIds: ticketSpellings(terms),
            caseId: idKey,
            serial: terms.text.toUpperCase(),
            aspCodes: scope.aspCodes,
            limit: MAX_RESULTS,
          }),
        );
        if (older.ok) {
          calls = older.value.map((call) => ({
            ...call,
            matchedOn: [
              upper(call.row.caseId) === idKey
                ? "Case ID"
                : upper(call.row.serial) === terms.text.toUpperCase()
                  ? "Serial No"
                  : "WO",
            ],
          }));
          total = calls.length;
        } else if (isStatementTimeout(older.error)) {
          olderReportsSkipped = true;
        } else {
          throw older.error;
        }
      }

      const states = await readStates(client, newest, calls);
      return {
        report: { date: newest.date, madeAt: newest.madeAt },
        results: calls.flatMap((call, index) => {
          const state = states[index];
          return state ? [toListItem(call, state.status, call.matchedOn, newest)] : [];
        }),
        total,
        olderReportsSkipped,
      };
    }),
  );
}

// ---------------------------------------------------------------- one call

export interface CustomerCheckPart {
  description: string;
  partNumber: string;
  orderNumber: string;
  shipmentStatus: string;
  installedStatus: string;
  awb: string;
  /** YYYY-MM-DD. */
  expectedOn: string | null;
}

export type WarrantyState = "IN_WARRANTY" | "EXPIRED" | "NOT_FOUND" | "NOT_CHECKED" | "NO_SERIAL";

export interface CustomerCheckCall {
  ticketId: string;
  caseId: string;
  brand: string;
  region: string;
  customerName: string;
  accountName: string;
  /** The report these details come from. */
  report: Pick<ReportRef, "date" | "madeAt"> & { newest: boolean };
  status: CallStatus & {
    /** The status where the brand keeps the call: FieldEZ for HP, its portal for Acer. */
    brandStatus: string;
    /** Days that status has not moved. */
    brandStatusDays: number | null;
    /** To today for an open call, to the closing date for a closed one. */
    daysOpen: number | null;
  };
  customer: {
    type: string;
    phone: string;
    alternatePhone: string;
    email: string;
    location: string;
    address: string;
    city: string;
    state: string;
    pincode: string;
  };
  call: {
    createdAt: string | null;
    product: string;
    productLine: string;
    productNumber: string;
    serial: string;
    problem: string;
    /** WO OTC code for HP, the portal's service type for Acer. */
    serviceType: string;
    segment: string;
    priority: string;
    engineer: string;
    fieldezEngineer: string;
    fieldezRemarks: string;
    part: string;
    parts: CustomerCheckPart[];
    remarks: string;
    notes: string;
    rca: string;
    vendors: { name: string; assignedAt: string }[];
  };
  sla: SlaInfo | null;
  warranty: {
    state: WarrantyState | null;
    startDate: string | null;
    endDate: string | null;
    checkedAt: string | null;
    /** The Acer portal's own words. */
    text: string;
  };
  feedback: FeedbackInfo | null;
  /** Null when this login may not see quotations. */
  quotations: (QuotationInfo & { forThisCall: boolean })[] | null;
  waitingQuotations: { kind: string; since: string }[];
  mails: MailInfo[];
  mailTotal: number;
  otherCalls: CustomerCheckListItem[];
  otherCallTotal: number;
  events: HistoryEntry[];
  /** Parts of the page that could not be read this time. */
  unavailable: string[];
}

interface VisibleCall extends FoundCall {
  newest: ReportRef;
}

/** The call, if this login may see it. The same 404 whether it is missing or not theirs. */
async function findVisibleCall(
  client: PoolClient,
  ticketId: string,
  scope: Scope,
): Promise<VisibleCall> {
  const missing = notFound("Call not found", { ticketId });
  const newest = await findNewestReport(client);
  if (!newest) {
    throw missing;
  }

  let call: FoundCall | undefined;
  const current = await findCallInReport(client, newest.id, ticketId);
  if (current.found === "ROW") {
    call = { row: current.row, report: newest };
  } else if (current.found === "NOTHING") {
    [call] = await findCallsInOlderReports(client, {
      ticketIds: [ticketId],
      aspCodes: scope.aspCodes,
      limit: 1,
    });
  }

  if (!call || (scope.aspCodes && !scope.aspCodes.includes(upper(call.row.workLocation)))) {
    throw missing;
  }
  return { ...call, newest };
}

function readTicketId(raw: unknown): string {
  const ticketId = typeof raw === "string" ? upper(raw) : "";
  if (!ticketId) {
    throw badRequest("ticketId is required");
  }
  return ticketId;
}

const PART_CELLS = {
  partNumber: ["Good Part No", "Good Part Number"],
  orderNumber: ["Part Order No", "Part Order Number"],
  shipmentStatus: ["Part Shipment Status(EEG)", "Part Shipment Status"],
  installedStatus: ["Good Part Installed Status"],
  awb: ["Good Part AWB"],
} as const;

function readParts(rows: readonly FieldezFileRow[]): CustomerCheckPart[] {
  return rows
    .map((row) => {
      const cell = (names: readonly string[]) => cleanRequiredString(getCell(row.cells, names));
      const expected = parseExcelDate(getCell(row.cells, ["Good Part Expected Delivery Date"]));
      return {
        description: cleanRequiredString(row.partDescription),
        partNumber: cell(PART_CELLS.partNumber),
        orderNumber: cell(PART_CELLS.orderNumber),
        shipmentStatus: cell(PART_CELLS.shipmentStatus),
        installedStatus: cell(PART_CELLS.installedStatus),
        awb: cell(PART_CELLS.awb),
        expectedOn: expected ? istDay(expected.toISOString()) : null,
      };
    })
    .filter((part) => part.description || part.partNumber || part.orderNumber);
}

const lastDigits = (phone: string): string => phone.replace(/\D/g, "").slice(-PHONE_LENGTH);

/** A number other calls can be found by; null when it is too short or made up (9999999999). */
function phoneToMatch(phone: string): string | null {
  const digits = lastDigits(phone);
  return digits.length === PHONE_LENGTH && new Set(digits).size > 1 ? digits : null;
}

export async function getCustomerCheckCall(
  user: AuthenticatedUser,
  rawTicketId: unknown,
): Promise<CustomerCheckCall> {
  const scope = await scopeFor(user);
  const ticketId = readTicketId(rawTicketId);

  return lookupLane(() =>
    withReadOnlyConnection(STATEMENT_TIMEOUT_MS, async (client) => {
      const { row, report, newest } = await findVisibleCall(client, ticketId, scope);
      const [state] = await readStates(client, newest, [{ row, report }]);
      if (!state) {
        throw notFound("Call not found", { ticketId });
      }
      const { status, acer } = state;
      const brand = brandForTicketId(ticketId);
      const ticketKey = normalizeTicketId(ticketId);
      const caseId = upper(row.caseId);

      const tables = await findExistingTables(client, [
        "flex_wip_records",
        "fieldez_sla",
        "case_customer_feedback",
        "quotations",
        "quotation_drafts",
        "vendor_case_assignments",
        "vendor_access",
        "inbound_emails",
        "email_replies",
        "outbound_emails",
        "hp_warranty_cache",
      ]);
      const unavailable: string[] = [];
      const partsDeadline = Date.now() + CALL_PARTS_BUDGET_MS;
      /** One part of the page: nothing when its tables do not exist, a notice when it fails. */
      const read = async <T>(
        label: string,
        needs: readonly string[],
        otherwise: T,
        work: () => Promise<T>,
      ): Promise<T> => {
        if (!needs.every((name) => tables.has(name))) {
          return otherwise;
        }
        const timeLeft = partsDeadline - Date.now();
        if (timeLeft <= 0) {
          unavailable.push(label);
          return otherwise;
        }
        await setStatementTimeout(client, Math.min(timeLeft, STATEMENT_TIMEOUT_MS));
        const result = await attempt(client, work);
        if (result.ok) {
          return result.value;
        }
        console.error(
          `[CustomerCheck] ${label} could not be read:`,
          result.error instanceof Error ? result.error.message : result.error,
        );
        unavailable.push(label);
        return otherwise;
      };

      const fileRows =
        brand === "HP"
          ? await read("FieldEZ details", ["flex_wip_records"], [], () =>
              findFieldezFileRows(client, ticketKey),
            )
          : [];
      const file = fileRows[0];
      const cell = (...names: string[]): string =>
        file ? cleanRequiredString(getCell(file.cells, names)) : "";
      const address = file ? selectAddress(file) : null;
      const serial = row.serial || cell("Product Serial No");
      const alternatePhone = acer?.altContact || cell("Alternate Phone Number");

      const sla =
        brand === "HP"
          ? await read("SLA", ["fieldez_sla"], null, () => findSla(client, ticketKey))
          : null;
      const vendors = await read(
        "Vendor",
        ["vendor_case_assignments", "vendor_access"],
        [],
        () => findVendors(client, ticketKey),
      );
      const feedback = await read("Customer feedback", ["case_customer_feedback"], null, () =>
        findFeedback(client, ticketId, caseId),
      );
      const quotations = scope.seesQuotations
        ? await read("Quotations", ["quotations"], [], () =>
            findQuotations(client, ticketKey, caseId),
          )
        : null;
      const waitingQuotations = scope.seesQuotations
        ? await read("Quotations waiting for approval", ["quotation_drafts"], [], () =>
            findWaitingQuotations(client, ticketKey),
          )
        : [];
      const { mails, total: mailTotal } = await read(
        "Mails",
        ["inbound_emails", "email_replies", "outbound_emails"],
        { mails: [], total: 0 },
        () =>
          findMails(client, {
            ticketIds: [...new Set([row.ticketId, ticketId])],
            regionCodes: scope.mailRegions,
            limit: MAX_MAILS,
          }),
      );
      const warranty = await read("Warranty", ["hp_warranty_cache"], null, async () =>
        brand === "HP" && !isNoSerialValue(serial)
          ? findWarranty(client, normalizeSerial(serial))
          : null,
      );
      const related = await read("Other calls", [], { items: [], total: 0 }, async () => {
        const { calls, total } = await findRelatedCalls(client, {
          reportId: newest.id,
          ticketId,
          caseId: caseId || null,
          serialKey: isNoSerialValue(serial) ? null : normalizeTicketId(serial),
          phoneDigits: phoneToMatch(row.phone),
          email: row.email.includes("@") ? row.email.toLowerCase() : null,
          aspCodes: scope.aspCodes,
          limit: MAX_RESULTS,
        });
        const found = calls.map((call) => ({ ...call, report: newest }));
        const states = await readStates(client, newest, found);
        return {
          items: found.flatMap((call, index) => {
            const other = states[index];
            return other ? [toListItem(call, other.status, call.matchedOn, newest)] : [];
          }),
          total,
        };
      });

      const today = istTodayIso();
      const closed = status.state === "CLOSED" || status.state === "CANCELLED";
      const createdDay = istDay(row.createdAt);
      const markedQuotations =
        quotations?.map((quotation) => ({
          ...quotation,
          forThisCall:
            quotation.orderNumber === "" || normalizeTicketId(quotation.orderNumber) === ticketKey,
        })) ?? null;

      return {
        ticketId: row.ticketId,
        caseId: row.caseId,
        brand: CALL_BRAND_LABELS[brand],
        region: regionLabel(row.workLocation),
        customerName: row.customerName || row.accountName,
        accountName: row.accountName,
        report: { date: report.date, madeAt: report.madeAt, newest: report.id === newest.id },
        status: {
          ...status,
          brandStatus: (row.flexStatus ?? "").trim(),
          brandStatusDays: row.flexStatusDays,
          daysOpen:
            status.state === "NOT_LISTED"
              ? null
              : daysBetween(createdDay, closed ? status.closedOn : today),
        },
        customer: {
          type: row.customerType,
          phone: row.phone,
          alternatePhone:
            lastDigits(alternatePhone) === lastDigits(row.phone) ? "" : alternatePhone,
          email: row.email,
          location: row.location,
          address: acer?.fullAddress || (address?.text ?? ""),
          city: cleanRequiredString(file?.customerCity),
          state: cleanRequiredString(file?.customerState),
          pincode: acer?.pincode || (address?.pincode ?? ""),
        },
        call: {
          createdAt: row.createdAt,
          product: row.product,
          productLine: row.productLine,
          productNumber: cell("Product Number"),
          serial,
          problem: acer?.issueDescription || cell("Problem Description") || cell("Subject"),
          serviceType: row.otcCode,
          segment: row.segment,
          priority: cell("WO Priority"),
          engineer: row.engineer,
          fieldezEngineer: cell("FSE"),
          fieldezRemarks: cell("Status Remarks"),
          part: row.part,
          parts: readParts(fileRows),
          remarks: row.remarks,
          notes: row.notes,
          rca: row.rca,
          vendors,
        },
        sla,
        warranty: {
          state: unavailable.includes("Warranty")
            ? null
            : warrantyState(brand === "HP", serial, warranty, today),
          startDate: warranty?.startDate ?? null,
          endDate: warranty?.endDate ?? null,
          checkedAt: warranty?.checkedAt ?? null,
          text: acer?.warrantyStatus ?? "",
        },
        feedback,
        quotations: markedQuotations,
        waitingQuotations,
        mails,
        mailTotal,
        otherCalls: related.items,
        otherCallTotal: related.total,
        events: buildCallEvents({
          createdAt: row.createdAt,
          closing: closed
            ? {
                day: status.closedOn,
                cancelled: status.state === "CANCELLED",
                words: status.closedAs,
                by: status.closedBy,
              }
            : null,
          reopenedAt: acer?.reopenedAt ?? null,
          vendors,
          quotations: (markedQuotations ?? []).filter((quotation) => quotation.forThisCall),
          mails,
          feedback,
        }),
        unavailable,
      };
    }),
  );
}

function warrantyState(
  isHp: boolean,
  serial: string,
  lookup: { lookupStatus: string; endDate: string | null } | null,
  today: string,
): WarrantyState | null {
  if (!isHp) {
    return null;
  }
  if (isNoSerialValue(serial)) {
    return "NO_SERIAL";
  }
  if (!lookup) {
    return "NOT_CHECKED";
  }
  if (!lookup.endDate) {
    return "NOT_FOUND";
  }
  return lookup.endDate >= today ? "IN_WARRANTY" : "EXPIRED";
}

// ---------------------------------------------------------------- day by day

export interface CustomerCheckHistory {
  /** Oldest first within a day; the days in no promised order. */
  entries: HistoryEntry[];
  /** The earliest day read, when the call goes back further than that. */
  since: string | null;
}

const addDays = (day: string, days: number): string =>
  new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

const later = (a: string | null, b: string | null): string | null =>
  a && b ? (a > b ? a : b) : (a ?? b);

/** How the call changed from one day to the next, read from each day's last report. */
export async function getCustomerCheckHistory(
  user: AuthenticatedUser,
  rawTicketId: unknown,
): Promise<CustomerCheckHistory> {
  const scope = await scopeFor(user);
  const ticketId = readTicketId(rawTicketId);

  return historyLane(() =>
    withReadOnlyConnection(STATEMENT_TIMEOUT_MS, async (client) => {
      const { row, report, newest } = await findVisibleCall(client, ticketId, scope);
      const [state] = await readStates(client, newest, [{ row, report }]);

      // A closed call goes on being copied into every report; nothing happens to it there.
      let toDay = report.date;
      if (state?.status.state === "CLOSED" || state?.status.state === "CANCELLED") {
        const lastListed =
          brandForTicketId(ticketId) === "HP"
            ? istDay(await findLastListedAt(client, normalizeTicketId(ticketId)))
            : null;
        const ended = later(state.status.closedOn, lastListed);
        if (ended && addDays(ended, DAYS_AFTER_CLOSING) < toDay) {
          toDay = addDays(ended, DAYS_AFTER_CLOSING);
        }
      }
      const createdDay = istDay(row.createdAt);
      const reports = await findLastReportOfEachDay(client, {
        // A report made just after midnight can still be for the day before.
        fromDay: createdDay ? addDays(createdDay, -1) : addDays(toDay, -HISTORY_DAYS_WITHOUT_CREATED),
        toDay,
        limit: MAX_HISTORY_REPORTS + 1,
      });
      // A call that dropped out during a day is in none of that day's last reports.
      if (report.date <= toDay && !reports.some((other) => other.id === report.id)) {
        reports.unshift(report);
      }
      let complete = reports.length <= MAX_HISTORY_REPORTS;
      const wanted = reports.slice(0, MAX_HISTORY_REPORTS);

      // Newest days first and a few at a time, so that running out of time costs the oldest.
      const rows: DayRow[] = [];
      let since: string | null = null;
      const deadline = Date.now() + HISTORY_BUDGET_MS;
      for (let start = 0; start < wanted.length; start += REPORTS_PER_READ) {
        const batch = wanted.slice(start, start + REPORTS_PER_READ);
        const timeLeft = deadline - Date.now();
        if (timeLeft <= 0) {
          complete = false;
          break;
        }
        await setStatementTimeout(client, timeLeft);
        const result = await attempt(client, () => findDayRows(client, ticketId, batch));
        if (!result.ok) {
          if (!isStatementTimeout(result.error)) {
            throw result.error;
          }
          complete = false;
          break;
        }
        rows.push(...result.value);
        since = batch.at(-1)?.date ?? since;
      }
      if (!complete && since === null) {
        throw new HttpError(503, "The day by day history took too long to load. Please try again.");
      }
      return {
        entries: buildDayHistory(rows, brandForTicketId(ticketId)),
        since: complete ? null : since,
      };
    }),
  );
}
