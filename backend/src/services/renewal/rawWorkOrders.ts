import { normalizeTicketId } from "../normalization/valueNormalizer.js";
import { isNoSerialValue, normalizeSerial } from "../warranty/serialExtractor.js";

/**
 * Maps the raw-data project's per-call table (`work_orders.json`: `{ cols, rows }`, one
 * array per call, 84 columns) to the machine facts the Renewal Pipeline needs.
 *
 * Pure and framework-free so it is unit-tested against the real column layout.
 *
 * About 1 in 5 rows of HP's export have their columns SHIFTED (the raw-data ETL flags them
 * "Corrupt Layout"). In those rows the "Warranty" cell holds a priority word ("Low", which the
 * dashboard shows as "Low/Contract"), "Customer Type" holds YES/NO, the pincode sits in
 * "Customer City", "Product Number" holds an OTC code and "Work Location" is often blank.
 * Those cells are repaired or dropped here so a shifted row never becomes a fake contract
 * customer or a lead with no region.
 */

export interface RawWorkOrdersFile {
  cols?: unknown;
  rows?: unknown;
}

export interface RawCallInput {
  serial: string;
  ticketNo: string;
  caseId: string;
  productName: string;
  productNumber: string;
  segment: string;
  warrantyClass: string;
  customerType: string;
  customerCity: string;
  customerState: string;
  customerPincode: string;
  workLocation: string;
  callStatus: string;
  /** ISO YYYY-MM-DD or null. */
  callDate: string | null;
  /** ISO YYYY-MM-DD or null. */
  closedOn: string | null;
}

export interface RawMapResult {
  calls: RawCallInput[];
  totalRows: number;
  skippedNoSerial: number;
  repairedLayout: number;
}

/** Branch suffix of "RENDERWAYS TECHNOLOGY PRIVATE LIMITED- Chennai" → ASP code. */
const BRANCH_ASP_CODES: ReadonlyArray<[RegExp, string]> = [
  [/chennai/i, "ASPS01461"],
  [/vellore/i, "ASPS01463"],
  [/salem/i, "ASPS01465"],
  [/kanchi|kancheep/i, "ASPS01489"],
  [/hosur/i, "ASPS01511"],
];

const ASP_CODE_RE = /^ASPS?\d{5}$/i;
const PINCODE_RE = /\b(\d{6})\b/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;
/** Excel's day 0 for serial dates (1900 system, with the leap-year bug folded in). */
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function yes(value: unknown): boolean {
  const v = text(value).toLowerCase();
  return v === "yes" || v === "true" || v === "1";
}

/** Excel serial (45833) or ISO text ("2025-06-26…") → "YYYY-MM-DD"; anything else → null. */
export function toIsoDate(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    // A real call date: 2015 … 2040. Small numbers are shifted cells, not dates.
    if (value < 42005 || value > 51500) return null;
    return new Date(EXCEL_EPOCH_MS + Math.floor(value) * MS_PER_DAY).toISOString().slice(0, 10);
  }
  const match = ISO_DATE_RE.exec(text(value));
  if (!match) return null;
  const [, y, m, d] = match;
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}-${m}-${d}`;
}

function pincodeOf(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const match = PINCODE_RE.exec(text(candidate));
    if (match) return match[1]!;
  }
  return "";
}

function aspCodeOf(workLocation: unknown, ...branchHints: unknown[]): string {
  const direct = text(workLocation).toUpperCase();
  if (ASP_CODE_RE.test(direct)) return direct;
  for (const hint of branchHints) {
    const value = text(hint);
    if (!value) continue;
    if (ASP_CODE_RE.test(value)) return value.toUpperCase();
    for (const [pattern, code] of BRANCH_ASP_CODES) {
      if (pattern.test(value)) return code;
    }
  }
  return "";
}

/** A product number, not an OTC / call-type code (HP_Break_Fix, CONS_PRINT_IW …). */
function productNumberOf(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const value = text(candidate).toUpperCase();
    if (value && !value.includes("_") && value.length <= 24) return value;
  }
  return "";
}

/** In-Warranty / Out-of-Warranty / Unknown — never the shifted-layout "Low/Contract". */
function warrantyClassOf(normalised: unknown, raw: unknown, shifted: boolean): string {
  const rawValue = text(raw).toUpperCase();
  if (rawValue.startsWith("OOW")) return "Out-of-Warranty";
  if (shifted) return "Unknown";
  const value = text(normalised);
  if (value === "In-Warranty" || value === "Out-of-Warranty") return value;
  if (rawValue === "IW") return "In-Warranty";
  return "Unknown";
}

function customerTypeOf(value: unknown): string {
  const v = text(value);
  return v === "Consumer" || v === "Commercial" ? v : "";
}

function cityOf(value: unknown): string {
  const v = text(value);
  // A shifted row carries the pincode here.
  if (!v || /^\d+$/.test(v)) return "";
  return v.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function mapRawWorkOrders(file: RawWorkOrdersFile): RawMapResult {
  const cols = Array.isArray(file.cols) ? (file.cols as unknown[]).map((c) => text(c)) : [];
  const rows = Array.isArray(file.rows) ? (file.rows as unknown[]) : [];
  if (cols.length === 0) {
    throw new Error("The raw data file has no column list (expected { cols, rows }).");
  }

  const at = (name: string): number => cols.indexOf(name);
  const iSerial = at("Product Serial No");
  if (iSerial < 0) {
    throw new Error('The raw data file has no "Product Serial No" column.');
  }
  const idx = {
    ticket: at("Ticket No"),
    caseId: at("Case Id"),
    product: at("Product Name"),
    productNumber: at("Product Number"),
    productNumber2: at("Product Number #2"),
    segment: at("Segment"),
    warranty: at("Warranty"),
    warrantyRaw: at("Warranty (raw)"),
    customerType: at("Customer Type"),
    city: at("Customer City"),
    state: at("Customer State"),
    pincode: at("Customer Pincode"),
    workLocation: at("Work Location"),
    aspName: at("ASP Name"),
    bpCode: at("BP CODE"),
    bpName: at("BP NAME"),
    fileName: at("File name"),
    status: at("Call Status"),
    start: at("StartDate"),
    closed: at("WO Closed"),
    corrupt: at("Corrupt Layout"),
  };

  const calls: RawCallInput[] = [];
  let skippedNoSerial = 0;
  let repairedLayout = 0;

  for (const entry of rows) {
    if (!Array.isArray(entry)) continue;
    const row = entry as unknown[];
    const get = (i: number): unknown => (i >= 0 ? row[i] : undefined);

    const serial = normalizeSerial(get(iSerial));
    if (!serial || isNoSerialValue(serial)) {
      skippedNoSerial += 1;
      continue;
    }

    const shifted = yes(get(idx.corrupt));
    if (shifted) repairedLayout += 1;

    calls.push({
      serial,
      ticketNo: normalizeTicketId(get(idx.ticket)),
      caseId: text(get(idx.caseId)).toUpperCase(),
      productName: text(get(idx.product)),
      productNumber: shifted
        ? productNumberOf(get(idx.productNumber2), get(idx.productNumber))
        : productNumberOf(get(idx.productNumber), get(idx.productNumber2)),
      segment: text(get(idx.segment)),
      warrantyClass: warrantyClassOf(get(idx.warranty), get(idx.warrantyRaw), shifted),
      customerType: shifted ? "" : customerTypeOf(get(idx.customerType)),
      customerCity: cityOf(get(idx.city)),
      customerState: text(get(idx.state)),
      customerPincode: pincodeOf(get(idx.pincode), get(idx.city)),
      workLocation: aspCodeOf(
        get(idx.workLocation),
        get(idx.aspName),
        get(idx.bpName),
        get(idx.bpCode),
        get(idx.fileName),
      ),
      callStatus: text(get(idx.status)),
      callDate: toIsoDate(get(idx.start)),
      closedOn: toIsoDate(get(idx.closed)),
    });
  }

  return { calls, totalRows: rows.length, skippedNoSerial, repairedLayout };
}
