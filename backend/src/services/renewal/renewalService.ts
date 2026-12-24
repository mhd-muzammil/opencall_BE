import {
  isRenewalLeadStatus,
  regionNameForAspCode,
  type RenewalContactFilter,
  type RenewalDataFreshness,
  type RenewalLeadRow,
  type RenewalLeadSource,
  type RenewalLeadStatus,
  type RenewalPipelineResponse,
  type RenewalPipelineSummary,
  type RenewalWindow,
  type SaveRenewalLeadInput,
  type SaveRenewalLeadResponse,
} from "@opencall/shared";
import {
  findExpiringWarranties,
  findLatestRowsForSerials,
  findLeadStates,
  findWorkLocationForSerial,
  renewalTablesPresent,
  serialHasWarrantyEntitlement,
  upsertLeadState,
  type SerialCustomerRow,
} from "../../repositories/renewalLeadRepository.js";
import {
  findIndexedFacets,
  findIndexedLead,
  findIndexedLeads,
  summarizeIndexedLeads,
  upsertLeadStateWithContact,
  type IndexedLeadRow,
} from "../../repositories/renewalLeadIndexRepository.js";
import {
  getRawSyncState,
  renewalRawTablesPresent,
} from "../../repositories/renewalRawDataRepository.js";
import { warrantyTablesPresent } from "../../repositories/closedCallWarrantyRepository.js";
import type { AuthenticatedUser } from "../../types/auth.js";
import { forbidden, notFound, unprocessableEntity } from "../../utils/httpError.js";
import { findAllowedRegionsForUser } from "../rbac/regionAccessService.js";
import { aspCodesForRegion } from "../rbac/regionRowAccess.js";

/**
 * AMC / Warranty Renewal Pipeline.
 *
 * Two read paths:
 *
 *   INDEXED (migration 077 applied) — every machine in the HP raw data plus every serial HP
 *   has returned a warranty end date for, read from the pre-computed renewal_lead_index.
 *   Filtering, counting and paging happen in one SQL statement each, so a page view costs a
 *   few milliseconds whatever the size of the pipeline. Warranty dates and follow-up state
 *   are joined live, so they are never stale.
 *
 *   LEGACY (077 not applied yet) — the original derivation: hp_warranty_cache rows ending
 *   inside the window, joined at read time to the latest report row. Kept so a deploy whose
 *   migration has not run still serves exactly what it served before.
 *
 * Reads never enqueue an HP lookup; the warranty worker's daily budget is spent by the worker
 * itself (closed calls first, then raw-data machines with the spare).
 */

/** Legacy path: how far ahead a warranty may end and still count as a lead. */
const MAX_DAYS_AHEAD = 90;
/** Legacy path: how far back an already-expired warranty stays a lead. */
const EXPIRED_LOOKBACK_DAYS = 180;

export const DEFAULT_PAGE_SIZE = 100;
export const MAX_PAGE_SIZE = 500;
/** The CSV export asks for everything matching in one go. */
export const MAX_EXPORT_SIZE = 25_000;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Today's date in IST (YYYY-MM-DD) — the same clock the warranty views use. */
function todayIstIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Whole days from `fromIso` to `toIso`; negative when `toIso` is in the past. */
function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) {
    return 0;
  }
  return Math.round((to - from) / MS_PER_DAY);
}

function emptyStatusCounts(): Record<RenewalLeadStatus, number> {
  return {
    New: 0,
    Contacted: 0,
    Quoted: 0,
    Won: 0,
    Lost: 0,
    "Not Interested": 0,
  };
}

function emptySummary(): RenewalPipelineSummary {
  return {
    total: 0,
    expiring30: 0,
    expiring60: 0,
    expiring90: 0,
    expired: 0,
    later: 0,
    pending: 0,
    readyToPitch: 0,
    noContact: 0,
    byStatus: emptyStatusCounts(),
  };
}

/**
 * The ASP work-location codes this user may see, or null when unrestricted (SUPER_ADMIN).
 * Mirrors how every other region-scoped read resolves visibility.
 */
async function allowedAspCodesForUser(
  user: AuthenticatedUser,
): Promise<Set<string> | null> {
  const regions = await findAllowedRegionsForUser(user);
  if (regions === null) {
    return null;
  }

  const allowed = new Set<string>();
  for (const region of regions) {
    for (const code of aspCodesForRegion(region)) {
      allowed.add(code.toUpperCase());
    }
  }
  return allowed;
}

function matchesWindow(daysLeft: number | null, window: RenewalWindow): boolean {
  switch (window) {
    case "EXPIRING_30":
      return daysLeft !== null && daysLeft >= 0 && daysLeft <= 30;
    case "EXPIRING_60":
      return daysLeft !== null && daysLeft >= 0 && daysLeft <= 60;
    case "EXPIRING_90":
      return daysLeft !== null && daysLeft >= 0 && daysLeft <= 90;
    case "EXPIRED":
      return daysLeft !== null && daysLeft < 0;
    case "LATER":
      return daysLeft !== null && daysLeft > 90;
    case "PENDING":
      return daysLeft === null;
    case "ALL":
    default:
      return true;
  }
}

function matchesSearch(row: RenewalLeadRow, needle: string): boolean {
  if (!needle) {
    return true;
  }
  const haystack = [
    row.serial,
    row.customerName,
    row.accountName,
    row.contact,
    row.customerMail,
    row.product,
    row.ticketId,
    row.regionName,
    row.owner,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

export interface RenewalPipelineOptions {
  window?: RenewalWindow;
  status?: RenewalLeadStatus | "ALL";
  search?: string;
  contact?: RenewalContactFilter;
  segment?: string;
  coverage?: string;
  /** An ASP work-location code (ASPS01461 …). */
  region?: string;
  readyOnly?: boolean;
  offset?: number;
  limit?: number;
}

function clampPage(options: RenewalPipelineOptions): { offset: number; limit: number } {
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const requested = Math.floor(options.limit ?? DEFAULT_PAGE_SIZE);
  const limit = Math.min(Math.max(1, Number.isFinite(requested) ? requested : DEFAULT_PAGE_SIZE), MAX_EXPORT_SIZE);
  return { offset, limit };
}

function regionNameOf(workLocation: string): string {
  return workLocation ? regionNameForAspCode(workLocation.toUpperCase()) : "";
}

function toLeadRow(row: IndexedLeadRow): RenewalLeadRow {
  const status: RenewalLeadStatus = isRenewalLeadStatus(row.status) ? row.status : "New";
  const manualContact = row.contact_phone !== "" || row.contact_email !== "";
  return {
    serial: row.serial,
    startDate: row.start_date,
    endDate: row.end_date,
    daysLeft: row.days_left === null ? null : Number(row.days_left),
    warrantyState: row.warranty_state,
    productNumber: row.hp_product_number || row.product_number || null,
    customerName: row.contact_name || row.customer_name,
    accountName: row.account_name,
    contact: row.contact_phone || row.contact,
    customerMail: row.contact_email || row.customer_mail,
    product: row.product,
    workLocation: row.work_location,
    regionName: regionNameOf(row.work_location),
    ticketId: row.ticket_id,
    lastSeenDate: row.last_seen_date,
    status,
    owner: row.owner,
    remarks: row.remarks,
    updatedAt: row.updated_at,
    source: (["RAW", "WARRANTY", "BOTH"].includes(row.source) ? row.source : "RAW") as RenewalLeadSource,
    segment: row.segment,
    coverageAtLastCall: row.warranty_class,
    customerType: row.customer_type,
    city: row.city,
    pincode: row.pincode,
    rawCallCount: Number(row.raw_call_count ?? 0),
    latestRawCall: row.latest_raw_call,
    hasContact: Boolean(row.has_contact),
    contactSource: manualContact ? "MANUAL" : row.contact_source,
    readyToPitch: Boolean(row.ready_to_pitch),
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
  };
}

async function indexedPathAvailable(): Promise<boolean> {
  const [raw, renewal, warranty] = await Promise.all([
    renewalRawTablesPresent(),
    renewalTablesPresent(),
    warrantyTablesPresent(),
  ]);
  return raw && renewal && warranty;
}

/**
 * The renewal pipeline for this user: one page of leads plus whole-pipeline counts,
 * region-scoped.
 */
export async function getRenewalPipeline(
  user: AuthenticatedUser,
  options: RenewalPipelineOptions = {},
): Promise<RenewalPipelineResponse> {
  if (await indexedPathAvailable()) {
    return getIndexedPipeline(user, options);
  }
  return getLegacyPipeline(user, options);
}

async function getIndexedPipeline(
  user: AuthenticatedUser,
  options: RenewalPipelineOptions,
): Promise<RenewalPipelineResponse> {
  const today = todayIstIso();
  const allowed = await allowedAspCodesForUser(user);
  const allowedList = allowed ? [...allowed] : null;
  const { offset, limit } = clampPage(options);

  let regionAspCodes: string[] | null = null;
  if (options.region) {
    const code = options.region.trim().toUpperCase();
    // A region the user cannot see simply yields nothing (the scope still applies).
    regionAspCodes = [code];
  }

  const [page, summaryRow, facets, state] = await Promise.all([
    findIndexedLeads({
      todayIso: today,
      allowedAspCodes: allowedList,
      window: options.window ?? "EXPIRING_90",
      status: options.status && options.status !== "ALL" ? options.status : null,
      search: (options.search ?? "").trim().toLowerCase(),
      contact: options.contact ?? "ALL",
      segment: options.segment?.trim() || null,
      coverage: options.coverage?.trim() || null,
      regionAspCodes,
      readyOnly: Boolean(options.readyOnly),
      offset,
      limit,
    }),
    summarizeIndexedLeads({ todayIso: today, allowedAspCodes: allowedList }),
    findIndexedFacets(),
    getRawSyncState(),
  ]);

  const summary: RenewalPipelineSummary = {
    total: summaryRow.total,
    expiring30: summaryRow.expiring30,
    expiring60: summaryRow.expiring60,
    expiring90: summaryRow.expiring90,
    expired: summaryRow.expired,
    later: summaryRow.later,
    pending: summaryRow.pending,
    readyToPitch: summaryRow.ready_to_pitch,
    noContact: summaryRow.no_contact,
    byStatus: {
      New: summaryRow.s_new,
      Contacted: summaryRow.s_contacted,
      Quoted: summaryRow.s_quoted,
      Won: summaryRow.s_won,
      Lost: summaryRow.s_lost,
      "Not Interested": summaryRow.s_not_interested,
    },
  };

  const freshness: RenewalDataFreshness = {
    rawCalls: state.rowCount,
    rawSyncedAt: state.syncedAt,
    rawGeneratedAt: state.generatedAt || null,
    indexBuiltAt: state.indexBuiltAt,
    lastError: state.lastError,
  };

  return {
    rows: page.rows.map(toLeadRow),
    summary,
    matching: page.matching,
    offset,
    limit,
    freshness,
    facets,
    available: true,
  };
}

/** The original read path, for a deploy whose migration 077 has not run yet. */
async function getLegacyPipeline(
  user: AuthenticatedUser,
  options: RenewalPipelineOptions,
): Promise<RenewalPipelineResponse> {
  const { offset, limit } = clampPage(options);
  const empty = (available: boolean): RenewalPipelineResponse => ({
    rows: [],
    summary: emptySummary(),
    matching: 0,
    offset,
    limit,
    freshness: null,
    facets: { segments: [], coverages: [] },
    available,
  });

  if (!(await renewalTablesPresent())) {
    return empty(false);
  }

  const today = todayIstIso();
  const warranties = await findExpiringWarranties({
    todayIso: today,
    aheadDays: MAX_DAYS_AHEAD,
    expiredLookbackDays: EXPIRED_LOOKBACK_DAYS,
  });
  if (warranties.length === 0) {
    return empty(true);
  }

  const serials = warranties.map((w) => w.serial);
  const [customerRows, leadStates] = await Promise.all([
    findLatestRowsForSerials(serials),
    findLeadStates(serials),
  ]);

  const customerBySerial = new Map<string, SerialCustomerRow>(
    customerRows.map((row) => [row.serial, row]),
  );
  const stateBySerial = new Map(leadStates.map((state) => [state.serial, state]));
  const allowedAspCodes = await allowedAspCodesForUser(user);

  const allRows: RenewalLeadRow[] = [];
  for (const warranty of warranties) {
    const customer = customerBySerial.get(warranty.serial);
    const workLocation = customer?.workLocation ?? "";

    // Region scoping: a REGION_ADMIN sees only serials whose latest call sat in one of
    // their ASP codes. A serial we have no report row for has no region, so it stays
    // SUPER_ADMIN-only rather than leaking into an arbitrary region's list.
    if (allowedAspCodes && !allowedAspCodes.has(workLocation.toUpperCase())) {
      continue;
    }

    const state = stateBySerial.get(warranty.serial);
    const status: RenewalLeadStatus =
      state && isRenewalLeadStatus(state.status) ? state.status : "New";
    const daysLeft = daysBetweenIso(today, warranty.endDate);
    const contact = customer?.contact ?? "";
    const customerMail = customer?.customerMail ?? "";

    allRows.push({
      serial: warranty.serial,
      startDate: warranty.startDate,
      endDate: warranty.endDate,
      daysLeft,
      warrantyState: "DATED",
      productNumber: warranty.productNumber,
      customerName: customer?.customerName ?? "",
      accountName: customer?.accountName ?? "",
      contact,
      customerMail,
      product: customer?.product ?? "",
      workLocation,
      regionName: regionNameOf(workLocation),
      ticketId: customer?.ticketId ?? "",
      lastSeenDate: customer?.reportDate ?? null,
      status,
      owner: state?.owner ?? "",
      remarks: state?.remarks ?? "",
      updatedAt: state?.updatedAt ?? null,
      source: "WARRANTY",
      segment: "",
      coverageAtLastCall: "",
      customerType: "",
      city: "",
      pincode: "",
      rawCallCount: 0,
      latestRawCall: null,
      hasContact: contact !== "" || customerMail !== "",
      contactSource: contact !== "" || customerMail !== "" ? "CALL" : "",
      readyToPitch: daysLeft < 0,
      contactName: "",
      contactPhone: "",
      contactEmail: "",
    });
  }

  // Summary counts describe everything this user may see, so the header chips stay stable
  // while the user narrows the list with the window / status / search filters.
  const summary: RenewalPipelineSummary = {
    ...emptySummary(),
    total: allRows.length,
    expiring30: allRows.filter((r) => matchesWindow(r.daysLeft, "EXPIRING_30")).length,
    expiring60: allRows.filter((r) => matchesWindow(r.daysLeft, "EXPIRING_60")).length,
    expiring90: allRows.filter((r) => matchesWindow(r.daysLeft, "EXPIRING_90")).length,
    expired: allRows.filter((r) => (r.daysLeft ?? 0) < 0).length,
    readyToPitch: allRows.filter((r) => r.readyToPitch).length,
    noContact: allRows.filter((r) => !r.hasContact).length,
    byStatus: allRows.reduce((counts, row) => {
      counts[row.status] += 1;
      return counts;
    }, emptyStatusCounts()),
  };

  const window = options.window ?? "EXPIRING_90";
  const statusFilter = options.status ?? "ALL";
  const needle = (options.search ?? "").trim().toLowerCase();
  const contactFilter = options.contact ?? "ALL";

  const filtered = allRows
    .filter((row) => matchesWindow(row.daysLeft, window))
    .filter((row) => statusFilter === "ALL" || row.status === statusFilter)
    .filter((row) => matchesSearch(row, needle))
    .filter(
      (row) =>
        contactFilter === "ALL" || (contactFilter === "HAS" ? row.hasContact : !row.hasContact),
    )
    .filter((row) => !options.readyOnly || row.readyToPitch)
    // Soonest to expire first; already-expired (most negative) last.
    .sort((a, b) => {
      const da = a.daysLeft ?? 0;
      const db = b.daysLeft ?? 0;
      if (da < 0 && db >= 0) return 1;
      if (db < 0 && da >= 0) return -1;
      return da - db;
    });

  return {
    rows: filtered.slice(offset, offset + limit),
    summary,
    matching: filtered.length,
    offset,
    limit,
    freshness: null,
    facets: { segments: [], coverages: [] },
    available: true,
  };
}

function cleanOptional(value: string | undefined, max: number): string | null {
  if (value === undefined) return null;
  return value.trim().slice(0, max);
}

/**
 * Save the follow-up state of one lead. Only real leads can be saved — a machine in the
 * pipeline, or (legacy path) a serial HP resolved with an end date — and a REGION_ADMIN may
 * only save leads inside their own regions.
 */
export async function saveRenewalLead(
  user: AuthenticatedUser,
  input: SaveRenewalLeadInput,
): Promise<SaveRenewalLeadResponse> {
  if (!(await renewalTablesPresent())) {
    throw unprocessableEntity(
      "Renewal pipeline is not available — run the renewal-leads migration first",
    );
  }

  const serial = (input.serial ?? "").trim().toUpperCase();
  if (!serial) {
    throw unprocessableEntity("serial is required");
  }
  if (!isRenewalLeadStatus(input.status)) {
    throw unprocessableEntity("status is not a valid renewal lead status", {
      status: input.status,
    });
  }

  const owner = (input.owner ?? "").trim().slice(0, 200);
  const remarks = (input.remarks ?? "").trim().slice(0, 2000);
  const allowedAspCodes = await allowedAspCodesForUser(user);

  if (await renewalRawTablesPresent()) {
    const lead = await findIndexedLead(serial);
    let workLocation = lead?.workLocation ?? "";
    if (!lead) {
      if (!(await serialHasWarrantyEntitlement(serial))) {
        throw notFound("This serial is not in the renewal pipeline", { serial });
      }
      workLocation = await findWorkLocationForSerial(serial);
    }
    if (allowedAspCodes) {
      const code = workLocation.toUpperCase();
      if (!code || !allowedAspCodes.has(code)) {
        throw forbidden("This renewal lead is outside your region");
      }
    }

    const contactEmail = cleanOptional(input.contactEmail, 200);
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
      throw unprocessableEntity("contactEmail is not a valid email address", { contactEmail });
    }

    const saved = await upsertLeadStateWithContact({
      serial,
      status: input.status,
      owner,
      remarks,
      contactName: cleanOptional(input.contactName, 200),
      contactPhone: cleanOptional(input.contactPhone, 40),
      contactEmail,
      updatedBy: user.id,
    });
    return {
      serial: saved.serial,
      status: isRenewalLeadStatus(saved.status) ? saved.status : "New",
      owner: saved.owner,
      remarks: saved.remarks,
      contactName: saved.contactName,
      contactPhone: saved.contactPhone,
      contactEmail: saved.contactEmail,
      updatedAt: saved.updatedAt,
    };
  }

  if (!(await serialHasWarrantyEntitlement(serial))) {
    throw notFound("No HP warranty entitlement is cached for this serial", { serial });
  }

  if (allowedAspCodes) {
    const workLocation = (await findWorkLocationForSerial(serial)).toUpperCase();
    if (!workLocation || !allowedAspCodes.has(workLocation)) {
      throw forbidden("This renewal lead is outside your region");
    }
  }

  const saved = await upsertLeadState({
    serial,
    status: input.status,
    owner,
    remarks,
    updatedBy: user.id,
  });

  return {
    serial: saved.serial,
    status: isRenewalLeadStatus(saved.status) ? saved.status : "New",
    owner: saved.owner,
    remarks: saved.remarks,
    contactName: "",
    contactPhone: "",
    contactEmail: "",
    updatedAt: saved.updatedAt,
  };
}
