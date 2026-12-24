/**
 * Shared types for the AMC / Warranty Renewal Pipeline.
 *
 * A "renewal lead" is one machine (serial): every machine in the HP raw data, plus every
 * serial HP's warranty site has returned an end date for. Its customer facts are
 * pre-computed into `renewal_lead_index` (latest call → FieldEZ → raw data); its warranty
 * dates come live from `hp_warranty_cache`; the human follow-up state — status / owner /
 * remarks / a typed-in contact — lives in `renewal_leads`.
 *
 * Consumed by the Express API (`@opencall/api`) and the Next.js frontend so both agree on
 * the shape. Framework-free by design.
 */

/** Follow-up stage of a lead. A lead with no saved row is implicitly `New`. */
export type RenewalLeadStatus =
  | "New"
  | "Contacted"
  | "Quoted"
  | "Won"
  | "Lost"
  | "Not Interested";

export const RENEWAL_LEAD_STATUSES: readonly RenewalLeadStatus[] = [
  "New",
  "Contacted",
  "Quoted",
  "Won",
  "Lost",
  "Not Interested",
] as const;

export function isRenewalLeadStatus(value: string): value is RenewalLeadStatus {
  return (RENEWAL_LEAD_STATUSES as readonly string[]).includes(value);
}

/**
 * Which slice of the pipeline to show. `EXPIRING_30/60/90` are CUMULATIVE (60 includes 30)
 * so they read the way the UI chips are labelled — "expiring in the next 60 days".
 * `EXPIRED` is warranties that already lapsed; `LATER` still has more than 90 days;
 * `PENDING` has no HP end date yet (the lookup is queued, or HP has no record).
 */
export type RenewalWindow =
  | "EXPIRING_30"
  | "EXPIRING_60"
  | "EXPIRING_90"
  | "EXPIRED"
  | "LATER"
  | "PENDING"
  | "ALL";

export const RENEWAL_WINDOWS: readonly RenewalWindow[] = [
  "EXPIRING_30",
  "EXPIRING_60",
  "EXPIRING_90",
  "EXPIRED",
  "LATER",
  "PENDING",
  "ALL",
] as const;

/** Narrow the list to leads with / without a phone or email. */
export type RenewalContactFilter = "ALL" | "HAS" | "NONE";

/**
 * Where a lead's warranty date stands. `DATED` has an HP end date; `QUEUED` is waiting for
 * the HP lookup worker; `NOT_FOUND` — HP has no entitlement on record; `PENDING` — not
 * looked up yet (it will be, newest calls first, within the daily lookup budget).
 */
export type RenewalWarrantyState = "DATED" | "QUEUED" | "NOT_FOUND" | "PENDING";

/** RAW — only in the HP raw data; WARRANTY — only from OpenCall's calls; BOTH. */
export type RenewalLeadSource = "RAW" | "WARRANTY" | "BOTH";

export function isRenewalWindow(value: string): value is RenewalWindow {
  return (RENEWAL_WINDOWS as readonly string[]).includes(value);
}

/** One renewal lead: derived warranty + customer facts, plus the saved follow-up state. */
export interface RenewalLeadRow {
  /** Normalised serial — the hp_warranty_cache key and the renewal_leads key. */
  serial: string;
  /** ISO `YYYY-MM-DD` warranty start date, or null when HP did not report one. */
  startDate: string | null;
  /** ISO `YYYY-MM-DD` warranty end date, or null while the HP lookup is pending. */
  endDate: string | null;
  /**
   * Whole days from today (IST) until `endDate`. Negative = already expired,
   * 0 = expires today, null = no end date yet.
   */
  daysLeft: number | null;
  warrantyState: RenewalWarrantyState;
  /** HP's product number for the serial, when known. */
  productNumber: string | null;

  /** Customer facts from the most recent report row carrying this serial (may be blank). */
  customerName: string;
  accountName: string;
  contact: string;
  customerMail: string;
  product: string;
  /** The ASP work-location code the call sat under (used for region scoping). */
  workLocation: string;
  /** Friendly region name resolved from `workLocation`, or "" when unmapped. */
  regionName: string;
  /** Most recent ticket seen for this serial, for traceability back to the call. */
  ticketId: string;
  /** ISO `YYYY-MM-DD` report date of that most recent row — "when we last saw them". */
  lastSeenDate: string | null;

  /** Saved follow-up state. `New` when nothing has been saved yet. */
  status: RenewalLeadStatus;
  owner: string;
  remarks: string;
  /** ISO timestamp of the last save, or null when never touched. */
  updatedAt: string | null;

  /** Where this machine is known from. */
  source: RenewalLeadSource;
  /** Print / PC / dMPS … from the raw data ("" when unknown). */
  segment: string;
  /** In-Warranty / Out-of-Warranty / Unknown — the coverage on HP's last call. */
  coverageAtLastCall: string;
  /** Consumer / Commercial, from the raw data ("" when unknown). */
  customerType: string;
  city: string;
  pincode: string;
  /** How many HP raw-data calls this machine had. */
  rawCallCount: number;
  /** ISO date of the latest HP raw-data call, or null. */
  latestRawCall: string | null;
  /** True when a phone or email is known (derived or typed in). */
  hasContact: boolean;
  /** CALL / FIELDEZ / MANUAL / "" — where the shown contact came from. */
  contactSource: string;
  /** Expired, or out of warranty on HP's last call: pitch an AMC now. */
  readyToPitch: boolean;
  /** Contact typed in by the team (shown instead of the derived one when filled). */
  contactName: string;
  contactPhone: string;
  contactEmail: string;
}

/** Counts for the header chips. The expiring buckets are cumulative. */
export interface RenewalPipelineSummary {
  total: number;
  expiring30: number;
  expiring60: number;
  expiring90: number;
  expired: number;
  /** Warranty ends more than 90 days out. */
  later: number;
  /** No HP end date yet. */
  pending: number;
  readyToPitch: number;
  noContact: number;
  /** Lead count per follow-up status, across everything this user may see. */
  byStatus: Record<RenewalLeadStatus, number>;
}

/** Where the list came from and how fresh it is. */
export interface RenewalDataFreshness {
  rawCalls: number;
  rawSyncedAt: string | null;
  rawGeneratedAt: string | null;
  indexBuiltAt: string | null;
  lastError: string;
}

export interface RenewalPipelineResponse {
  /** One page of the filtered list. */
  rows: RenewalLeadRow[];
  summary: RenewalPipelineSummary;
  /** Rows matching the filters (all pages), and the page returned. */
  matching: number;
  offset: number;
  limit: number;
  freshness: RenewalDataFreshness | null;
  /** Values for the filter menus (segments, coverage on last call), across the pipeline. */
  facets: { segments: string[]; coverages: string[] };
  /**
   * False when the warranty tables have not been migrated yet (the warranty subsystem is
   * applied by a script, not a numbered migration) — the UI then shows a setup hint
   * instead of an empty table.
   */
  available: boolean;
}

/** Payload for saving the follow-up state of one lead. */
export interface SaveRenewalLeadInput {
  serial: string;
  status: RenewalLeadStatus;
  owner: string;
  remarks: string;
  /** Omitted = keep what is saved (older clients send no contact fields). */
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
}

export interface SaveRenewalLeadResponse {
  serial: string;
  status: RenewalLeadStatus;
  owner: string;
  remarks: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  updatedAt: string;
}
