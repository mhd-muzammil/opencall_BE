import { query } from "../config/database.js";

/**
 * Page reads for the Renewal Pipeline, served from the pre-computed renewal_lead_index
 * (~13k rows) joined on primary keys to hp_warranty_cache (live warranty dates),
 * renewal_leads (follow-up state) and a small aggregate of warranty_job_items (queued
 * lookups). Filtering, counting, sorting and paging all happen here, so the browser only
 * ever receives one page — a few dozen KB — whatever the size of the pipeline.
 */

export type IndexedWindow =
  | "EXPIRING_30"
  | "EXPIRING_60"
  | "EXPIRING_90"
  | "EXPIRED"
  | "LATER"
  | "PENDING"
  | "ALL";

export interface IndexedPipelineParams {
  todayIso: string;
  /** Upper-cased ASP codes the user may see; null = unrestricted. */
  allowedAspCodes: readonly string[] | null;
  window: IndexedWindow;
  status: string | null;
  /** Lower-cased search needle, "" for none. */
  search: string;
  contact: "ALL" | "HAS" | "NONE";
  segment: string | null;
  coverage: string | null;
  /** ASP codes of the chosen region filter; null = any region. */
  regionAspCodes: readonly string[] | null;
  readyOnly: boolean;
  offset: number;
  limit: number;
}

export interface IndexedLeadRow {
  serial: string;
  source: string;
  customer_name: string;
  account_name: string;
  contact: string;
  customer_mail: string;
  contact_source: string;
  product: string;
  product_number: string;
  segment: string;
  warranty_class: string;
  customer_type: string;
  city: string;
  pincode: string;
  work_location: string;
  ticket_id: string;
  last_seen_date: string | null;
  raw_call_count: number;
  latest_raw_call: string | null;
  start_date: string | null;
  end_date: string | null;
  hp_product_number: string | null;
  days_left: number | null;
  warranty_state: "DATED" | "QUEUED" | "NOT_FOUND" | "PENDING";
  has_contact: boolean;
  ready_to_pitch: boolean;
  status: string;
  owner: string;
  remarks: string;
  updated_at: string | null;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
}

export interface IndexedSummaryRow {
  total: number;
  expiring30: number;
  expiring60: number;
  expiring90: number;
  expired: number;
  later: number;
  pending: number;
  ready_to_pitch: number;
  no_contact: number;
  s_new: number;
  s_contacted: number;
  s_quoted: number;
  s_won: number;
  s_lost: number;
  s_not_interested: number;
}

/**
 * The scoped universe, shared by the page and the summary. $1 = today (IST), $2 = allowed
 * ASP codes (NULL = all). warranty_job_items is aggregated once (it holds a few thousand
 * rows) instead of probed per lead.
 *
 * MATERIALIZED on purpose: the derived flags (has_contact, ready_to_pitch …) defeat the
 * planner's row estimates, and filtering on them inside an inlined CTE turned three hash
 * joins into per-row nested loops (~1s). Building the scoped set once (~11k rows, hash
 * joins, tens of ms) and filtering that keeps every filter combination equally fast.
 */
const BASE_CTE = `
  WITH queue AS (
    SELECT serial, BOOL_OR(state IN ('pending', 'processing')) AS queued
      FROM warranty_job_items
     GROUP BY serial
  ), base AS MATERIALIZED (
    SELECT
      i.*,
      CASE WHEN c.lookup_status = 'OK' THEN c.start_date::TEXT END AS start_date,
      CASE WHEN c.lookup_status = 'OK' THEN c.end_date::TEXT END AS end_date,
      CASE WHEN c.lookup_status = 'OK' THEN c.product_number END AS hp_product_number,
      CASE WHEN c.lookup_status = 'OK' AND c.end_date IS NOT NULL
           THEN (c.end_date - $1::DATE) END AS days_left,
      CASE
        WHEN c.lookup_status = 'OK' AND c.end_date IS NOT NULL THEN 'DATED'
        WHEN COALESCE(q.queued, FALSE) THEN 'QUEUED'
        WHEN c.lookup_status = 'NOT_FOUND' THEN 'NOT_FOUND'
        ELSE 'PENDING'
      END AS warranty_state,
      COALESCE(l.status, 'New') AS status,
      COALESCE(l.owner, '') AS owner,
      COALESCE(l.remarks, '') AS remarks,
      l.updated_at::TEXT AS updated_at,
      COALESCE(l.contact_name, '') AS contact_name,
      COALESCE(l.contact_phone, '') AS contact_phone,
      COALESCE(l.contact_email, '') AS contact_email,
      (
        COALESCE(l.contact_phone, '') <> '' OR COALESCE(l.contact_email, '') <> ''
        OR i.contact <> '' OR i.customer_mail <> ''
      ) AS has_contact,
      (
        (c.lookup_status = 'OK' AND c.end_date < $1::DATE)
        OR ((c.lookup_status IS DISTINCT FROM 'OK' OR c.end_date IS NULL)
            AND i.warranty_class = 'Out-of-Warranty')
      ) AS ready_to_pitch,
      LOWER(CONCAT_WS(' ', l.owner, l.contact_name, l.contact_phone, l.contact_email, l.remarks))
        AS state_text
    FROM renewal_lead_index i
    LEFT JOIN hp_warranty_cache c ON c.serial = i.serial
    LEFT JOIN queue q ON q.serial = i.serial
    LEFT JOIN renewal_leads l ON l.serial = i.serial
    WHERE ($2::TEXT[] IS NULL OR i.work_location = ANY($2::TEXT[]))
  )
`;

function windowClause(window: IndexedWindow): string {
  switch (window) {
    case "EXPIRING_30":
      return "days_left BETWEEN 0 AND 30";
    case "EXPIRING_60":
      return "days_left BETWEEN 0 AND 60";
    case "EXPIRING_90":
      return "days_left BETWEEN 0 AND 90";
    case "EXPIRED":
      return "days_left < 0";
    case "LATER":
      return "days_left > 90";
    case "PENDING":
      return "days_left IS NULL";
    case "ALL":
    default:
      return "TRUE";
  }
}

/** Most urgent first. Expired: most recently lapsed first. Pending: newest HP call first. */
function orderClause(window: IndexedWindow): string {
  switch (window) {
    case "EXPIRED":
      return "days_left DESC, latest_raw_call DESC NULLS LAST, serial";
    case "PENDING":
      return "ready_to_pitch DESC, latest_raw_call DESC NULLS LAST, serial";
    case "ALL":
      return `CASE WHEN days_left >= 0 THEN 0 WHEN days_left < 0 THEN 1 ELSE 2 END,
              CASE WHEN days_left >= 0 THEN days_left END ASC,
              CASE WHEN days_left < 0 THEN days_left END DESC,
              latest_raw_call DESC NULLS LAST, serial`;
    default:
      return "days_left ASC, latest_raw_call DESC NULLS LAST, serial";
  }
}

export async function findIndexedLeads(
  params: IndexedPipelineParams,
): Promise<{ rows: IndexedLeadRow[]; matching: number }> {
  const values: unknown[] = [params.todayIso, params.allowedAspCodes ? [...params.allowedAspCodes] : null];
  const where: string[] = [windowClause(params.window)];
  const bind = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  if (params.status) where.push(`status = ${bind(params.status)}`);
  if (params.contact === "HAS") where.push("has_contact");
  if (params.contact === "NONE") where.push("NOT has_contact");
  if (params.segment) where.push(`segment = ${bind(params.segment)}`);
  if (params.coverage) where.push(`warranty_class = ${bind(params.coverage)}`);
  if (params.regionAspCodes) where.push(`work_location = ANY(${bind([...params.regionAspCodes])}::TEXT[])`);
  if (params.readyOnly) where.push("ready_to_pitch");
  if (params.search) {
    const needle = bind(params.search);
    where.push(`(POSITION(${needle} IN search_text) > 0 OR POSITION(${needle} IN state_text) > 0)`);
  }

  const limit = bind(params.limit);
  const offset = bind(params.offset);
  const result = await query<IndexedLeadRow & { matching: string }>(
    `
      ${BASE_CTE}
      SELECT
        serial, source, customer_name, account_name, contact, customer_mail, contact_source,
        product, product_number, segment, warranty_class, customer_type, city, pincode,
        work_location, ticket_id, last_seen_date::TEXT AS last_seen_date, raw_call_count,
        latest_raw_call::TEXT AS latest_raw_call, start_date, end_date, hp_product_number,
        days_left, warranty_state, has_contact, ready_to_pitch, status, owner, remarks,
        updated_at, contact_name, contact_phone, contact_email,
        COUNT(*) OVER () AS matching
      FROM base
      WHERE ${where.join(" AND ")}
      ORDER BY ${orderClause(params.window)}
      LIMIT ${limit} OFFSET ${offset}
    `,
    values,
  );

  let matching = Number(result.rows[0]?.matching ?? 0);
  if (result.rows.length === 0 && params.offset > 0) {
    // Paged past the end: still report the true total.
    const count = await query<{ n: string }>(
      `${BASE_CTE} SELECT COUNT(*) AS n FROM base WHERE ${where.join(" AND ")}`,
      values.slice(0, values.length - 2),
    );
    matching = Number(count.rows[0]?.n ?? 0);
  }
  return { rows: result.rows, matching };
}

/** Header counts over everything this user may see (filters do not move them). */
export async function summarizeIndexedLeads(params: {
  todayIso: string;
  allowedAspCodes: readonly string[] | null;
}): Promise<IndexedSummaryRow> {
  const result = await query<Record<keyof IndexedSummaryRow, string>>(
    `
      ${BASE_CTE}
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE days_left BETWEEN 0 AND 30) AS expiring30,
        COUNT(*) FILTER (WHERE days_left BETWEEN 0 AND 60) AS expiring60,
        COUNT(*) FILTER (WHERE days_left BETWEEN 0 AND 90) AS expiring90,
        COUNT(*) FILTER (WHERE days_left < 0) AS expired,
        COUNT(*) FILTER (WHERE days_left > 90) AS later,
        COUNT(*) FILTER (WHERE days_left IS NULL) AS pending,
        COUNT(*) FILTER (WHERE ready_to_pitch) AS ready_to_pitch,
        COUNT(*) FILTER (WHERE NOT has_contact) AS no_contact,
        COUNT(*) FILTER (WHERE status = 'New') AS s_new,
        COUNT(*) FILTER (WHERE status = 'Contacted') AS s_contacted,
        COUNT(*) FILTER (WHERE status = 'Quoted') AS s_quoted,
        COUNT(*) FILTER (WHERE status = 'Won') AS s_won,
        COUNT(*) FILTER (WHERE status = 'Lost') AS s_lost,
        COUNT(*) FILTER (WHERE status = 'Not Interested') AS s_not_interested
      FROM base
    `,
    [params.todayIso, params.allowedAspCodes ? [...params.allowedAspCodes] : null],
  );
  const row = result.rows[0];
  const n = (key: keyof IndexedSummaryRow) => Number(row?.[key] ?? 0);
  return {
    total: n("total"),
    expiring30: n("expiring30"),
    expiring60: n("expiring60"),
    expiring90: n("expiring90"),
    expired: n("expired"),
    later: n("later"),
    pending: n("pending"),
    ready_to_pitch: n("ready_to_pitch"),
    no_contact: n("no_contact"),
    s_new: n("s_new"),
    s_contacted: n("s_contacted"),
    s_quoted: n("s_quoted"),
    s_won: n("s_won"),
    s_lost: n("s_lost"),
    s_not_interested: n("s_not_interested"),
  };
}

/** The index row for one serial (null when it is not a lead). */
export async function findIndexedLead(
  serial: string,
): Promise<{ serial: string; workLocation: string } | null> {
  const result = await query<{ serial: string; work_location: string }>(
    `SELECT serial, work_location FROM renewal_lead_index WHERE serial = $1`,
    [serial],
  );
  const row = result.rows[0];
  return row ? { serial: row.serial, workLocation: row.work_location } : null;
}

/** Distinct segments and coverage values for the filter menus. */
export async function findIndexedFacets(): Promise<{ segments: string[]; coverages: string[] }> {
  const result = await query<{ kind: string; value: string }>(
    `
      SELECT 'segment' AS kind, segment AS value FROM renewal_lead_index WHERE segment <> '' GROUP BY segment
      UNION ALL
      SELECT 'coverage', warranty_class FROM renewal_lead_index WHERE warranty_class <> '' GROUP BY warranty_class
    `,
  );
  const segments: string[] = [];
  const coverages: string[] = [];
  for (const row of result.rows) {
    (row.kind === "segment" ? segments : coverages).push(row.value);
  }
  return { segments: segments.sort(), coverages: coverages.sort() };
}

export interface UpsertLeadWithContactInput {
  serial: string;
  status: string;
  owner: string;
  remarks: string;
  /** null = keep the saved value. */
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  updatedBy: string | null;
}

export interface SavedLeadWithContact {
  serial: string;
  status: string;
  owner: string;
  remarks: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  updatedAt: string;
}

/** Save the follow-up state plus the typed-in contact (migration 077's columns). */
export async function upsertLeadStateWithContact(
  input: UpsertLeadWithContactInput,
): Promise<SavedLeadWithContact> {
  const result = await query<{
    serial: string;
    status: string;
    owner: string;
    remarks: string;
    contact_name: string;
    contact_phone: string;
    contact_email: string;
    updated_at: string;
  }>(
    `
      INSERT INTO renewal_leads (
        serial, status, owner, remarks, contact_name, contact_phone, contact_email,
        updated_by, updated_at
      )
      VALUES ($1, $2, $3, $4, COALESCE($5, ''), COALESCE($6, ''), COALESCE($7, ''), $8, NOW())
      ON CONFLICT (serial) DO UPDATE
      SET
        status = EXCLUDED.status,
        owner = EXCLUDED.owner,
        remarks = EXCLUDED.remarks,
        contact_name = COALESCE($5, renewal_leads.contact_name),
        contact_phone = COALESCE($6, renewal_leads.contact_phone),
        contact_email = COALESCE($7, renewal_leads.contact_email),
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING serial, status, owner, remarks, contact_name, contact_phone, contact_email,
                updated_at::TEXT AS updated_at
    `,
    [
      input.serial,
      input.status,
      input.owner,
      input.remarks,
      input.contactName,
      input.contactPhone,
      input.contactEmail,
      input.updatedBy,
    ],
  );
  const row = result.rows[0]!;
  return {
    serial: row.serial,
    status: row.status,
    owner: row.owner,
    remarks: row.remarks,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
    updatedAt: row.updated_at,
  };
}
