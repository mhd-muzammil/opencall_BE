import type pg from "pg";
import { query, withTransaction } from "../config/database.js";
import type { RawCallInput } from "../services/renewal/rawWorkOrders.js";

/**
 * Storage for the Renewal Pipeline's raw-data machines (migration 077):
 *   - renewal_raw_calls: the raw-data calls, replaced as a whole on each sync;
 *   - renewal_lead_index: one PRE-COMPUTED row of customer facts per serial;
 *   - renewal_serial_facts: the newest report row per serial, cached in small batches;
 *   - renewal_raw_sync_state: the last fetch (ETag, time, error).
 *
 * Every heavy read (report rows, FieldEZ WIP) happens here, in background jobs — never on a
 * page view. A page view reads renewal_lead_index plus three primary-key joins.
 */

export async function renewalRawTablesPresent(): Promise<boolean> {
  const result = await query<{ present: boolean }>(
    `SELECT (
        to_regclass('public.renewal_raw_calls') IS NOT NULL
        AND to_regclass('public.renewal_lead_index') IS NOT NULL
        AND to_regclass('public.renewal_raw_sync_state') IS NOT NULL
        AND to_regclass('public.renewal_serial_facts') IS NOT NULL
        AND to_regclass('public.renewal_leads') IS NOT NULL
      ) AS present`,
  );
  return result.rows[0]?.present ?? false;
}

export interface RenewalRawSyncState {
  etag: string;
  generatedAt: string;
  rowCount: number;
  syncedAt: string | null;
  indexBuiltAt: string | null;
  lastError: string;
}

export async function getRawSyncState(): Promise<RenewalRawSyncState> {
  const result = await query<{
    etag: string;
    generated_at: string;
    row_count: number;
    synced_at: string | null;
    index_built_at: string | null;
    last_error: string;
  }>(
    `SELECT etag, generated_at, row_count,
            synced_at::TEXT AS synced_at, index_built_at::TEXT AS index_built_at, last_error
       FROM renewal_raw_sync_state WHERE id = 1`,
  );
  const row = result.rows[0];
  return {
    etag: row?.etag ?? "",
    generatedAt: row?.generated_at ?? "",
    rowCount: row?.row_count ?? 0,
    syncedAt: row?.synced_at ?? null,
    indexBuiltAt: row?.index_built_at ?? null,
    lastError: row?.last_error ?? "",
  };
}

async function upsertSyncState(
  client: pg.PoolClient | null,
  fields: Partial<{
    etag: string;
    generatedAt: string;
    rowCount: number;
    synced: boolean;
    indexBuilt: boolean;
    lastError: string;
  }>,
): Promise<void> {
  const sql = `
    INSERT INTO renewal_raw_sync_state (id, etag, generated_at, row_count, synced_at, index_built_at, last_error)
    VALUES (1, COALESCE($1, ''), COALESCE($2, ''), COALESCE($3, 0),
            CASE WHEN $4 THEN NOW() END, CASE WHEN $5 THEN NOW() END, COALESCE($6, ''))
    ON CONFLICT (id) DO UPDATE SET
      etag           = COALESCE($1, renewal_raw_sync_state.etag),
      generated_at   = COALESCE($2, renewal_raw_sync_state.generated_at),
      row_count      = COALESCE($3, renewal_raw_sync_state.row_count),
      synced_at      = CASE WHEN $4 THEN NOW() ELSE renewal_raw_sync_state.synced_at END,
      index_built_at = CASE WHEN $5 THEN NOW() ELSE renewal_raw_sync_state.index_built_at END,
      last_error     = COALESCE($6, renewal_raw_sync_state.last_error)
  `;
  const params = [
    fields.etag ?? null,
    fields.generatedAt ?? null,
    fields.rowCount ?? null,
    fields.synced ?? false,
    fields.indexBuilt ?? false,
    fields.lastError ?? null,
  ];
  if (client) {
    await client.query(sql, params);
  } else {
    await query(sql, params);
  }
}

export async function recordSyncError(message: string): Promise<void> {
  await upsertSyncState(null, { lastError: message.slice(0, 1000) });
}

/** The fetched file had not changed (HTTP 304): only the check time moves. */
export async function recordSyncUnchanged(): Promise<void> {
  await upsertSyncState(null, { synced: true, lastError: "" });
}

const INSERT_CHUNK = 2000;

/**
 * Replace every raw call in one transaction. Readers keep seeing the previous set until
 * COMMIT (DELETE, not TRUNCATE, so nobody waits on an exclusive lock). ~14k rows.
 */
export async function replaceRawCalls(
  calls: readonly RawCallInput[],
  meta: { etag: string; generatedAt: string },
): Promise<number> {
  return withTransaction(async (client) => {
    await client.query("DELETE FROM renewal_raw_calls");
    let inserted = 0;
    for (let start = 0; start < calls.length; start += INSERT_CHUNK) {
      const chunk = calls.slice(start, start + INSERT_CHUNK);
      const column = <K extends keyof RawCallInput>(key: K) => chunk.map((c) => c[key]);
      const result = await client.query(
        `
          INSERT INTO renewal_raw_calls (
            serial, ticket_no, case_id, product_name, product_number, segment,
            warranty_class, customer_type, customer_city, customer_state, customer_pincode,
            work_location, call_status, call_date, closed_on
          )
          SELECT * FROM unnest(
            $1::TEXT[], $2::TEXT[], $3::TEXT[], $4::TEXT[], $5::TEXT[], $6::TEXT[],
            $7::TEXT[], $8::TEXT[], $9::TEXT[], $10::TEXT[], $11::TEXT[],
            $12::TEXT[], $13::TEXT[], $14::DATE[], $15::DATE[]
          )
        `,
        [
          column("serial"),
          column("ticketNo"),
          column("caseId"),
          column("productName"),
          column("productNumber"),
          column("segment"),
          column("warrantyClass"),
          column("customerType"),
          column("customerCity"),
          column("customerState"),
          column("customerPincode"),
          column("workLocation"),
          column("callStatus"),
          column("callDate"),
          column("closedOn"),
        ],
      );
      inserted += result.rowCount ?? 0;
    }
    await upsertSyncState(client, {
      etag: meta.etag,
      generatedAt: meta.generatedAt,
      rowCount: inserted,
      synced: true,
      lastError: "",
    });
    return inserted;
  });
}

async function tableExists(client: pg.PoolClient, name: string): Promise<boolean> {
  const result = await client.query<{ present: boolean }>(
    `SELECT to_regclass($1) IS NOT NULL AS present`,
    [`public.${name}`],
  );
  return result.rows[0]?.present ?? false;
}

export interface LeadIndexBuildResult {
  mode: "full" | "serials";
  serials: number;
  withContact: number;
  ms: number;
}

/**
 * (Re)build renewal_lead_index.
 *
 *   full    — every raw-data serial plus every serial HP has a warranty end date for. Run
 *             after a raw sync and every few hours.
 *   serials — just the given serials (new HP lookups, or serials whose report facts were
 *             just looked up). Cheap; run every few minutes.
 *
 * Customer facts, best first:
 *   1. renewal_serial_facts — the newest REPORT ROW for the serial (what the team last saw
 *      on a call), filled in small background batches by lookUpReportFacts();
 *   2. the newest FieldEZ WIP row of one of the serial's raw tickets — one probe per ticket
 *      on idx_flex_wip_ticket_created (migration 066), ~1s for all ~14k tickets on prod;
 *   3. the raw call itself (product, city, pincode — HP's export carries no name or phone).
 *
 * Nothing here scans daily_call_plan_report_rows: on production that table is ~30M rows and
 * a serial-wide scan of it is minutes of I/O. One transaction, so readers see the old index
 * until COMMIT.
 */
export async function rebuildLeadIndex(
  target: { mode: "full" } | { mode: "serials"; serials: readonly string[] },
): Promise<LeadIndexBuildResult> {
  const started = Date.now();
  const mode = target.mode;
  return withTransaction(async (client) => {
    await client.query(`SET LOCAL statement_timeout = '300s'`);

    const hasWarranty = await tableExists(client, "hp_warranty_cache");
    const hasWip = await tableExists(client, "flex_wip_records");

    if (target.mode === "full") {
      const warrantySerials = hasWarranty
        ? `UNION SELECT serial FROM hp_warranty_cache WHERE lookup_status = 'OK' AND end_date IS NOT NULL`
        : "";
      await client.query(`
        CREATE TEMP TABLE _u ON COMMIT DROP AS
          SELECT serial FROM renewal_raw_calls WHERE serial <> ''
          ${warrantySerials}
      `);
    } else {
      await client.query(
        `CREATE TEMP TABLE _u ON COMMIT DROP AS
           SELECT DISTINCT s AS serial FROM unnest($1::TEXT[]) AS s WHERE s <> ''`,
        [[...target.serials]],
      );
    }
    await client.query(`ALTER TABLE _u ADD PRIMARY KEY (serial)`);
    await client.query(`ANALYZE _u`);

    const universe = await client.query<{ n: string }>(`SELECT COUNT(*) AS n FROM _u`);
    if (Number(universe.rows[0]?.n ?? 0) === 0) {
      if (mode === "full") {
        await client.query(`DELETE FROM renewal_lead_index`);
        await upsertSyncState(client, { indexBuilt: true });
      }
      return { mode, serials: 0, withContact: 0, ms: Date.now() - started };
    }

    // Raw-data facts per serial: the latest call's product/place, plus how often HP sent us.
    await client.query(`
      CREATE TEMP TABLE _raw ON COMMIT DROP AS
      SELECT DISTINCT ON (rc.serial)
        rc.serial, rc.ticket_no, rc.product_name, rc.product_number, rc.segment,
        rc.warranty_class, rc.customer_type, rc.customer_city, rc.customer_state,
        rc.customer_pincode, rc.work_location,
        COUNT(*) OVER (PARTITION BY rc.serial)::INT AS call_count,
        MAX(rc.call_date) OVER (PARTITION BY rc.serial) AS latest_call
      FROM renewal_raw_calls rc
      JOIN _u ON _u.serial = rc.serial
      ORDER BY rc.serial, rc.call_date DESC NULLS LAST, rc.id DESC
    `);
    await client.query(`ALTER TABLE _raw ADD PRIMARY KEY (serial)`);

    if (hasWip) {
      // Newest WIP row per raw ticket (an index walk that stops at the first row), then per
      // serial the newest of those that names a customer.
      await client.query(`
        CREATE TEMP TABLE _wip ON COMMIT DROP AS
        SELECT DISTINCT ON (t.serial)
          t.serial, f.customer_name, f.account_name, f.contact, f.customer_email,
          f.work_location
        FROM (
          SELECT DISTINCT rc.serial, rc.ticket_no
            FROM renewal_raw_calls rc
            JOIN _u ON _u.serial = rc.serial
           WHERE rc.ticket_no <> ''
        ) t
        CROSS JOIN LATERAL (
          SELECT w.customer_name, w.account_name, w.contact, w.customer_email,
                 w.work_location, w.created_at
            FROM flex_wip_records w
           WHERE w.normalized_ticket_id = t.ticket_no
           ORDER BY w.created_at DESC
           LIMIT 1
        ) f
        ORDER BY
          t.serial,
          (COALESCE(TRIM(f.contact), '') <> '' OR COALESCE(TRIM(f.customer_email), '') <> '') DESC,
          f.created_at DESC
      `);
    } else {
      await client.query(`
        CREATE TEMP TABLE _wip (
          serial TEXT, customer_name TEXT, account_name TEXT, contact TEXT,
          customer_email TEXT, work_location TEXT
        ) ON COMMIT DROP
      `);
    }
    await client.query(`ALTER TABLE _wip ADD PRIMARY KEY (serial)`);

    if (mode === "full") {
      await client.query(`DELETE FROM renewal_lead_index`);
    }

    const inserted = await client.query<{ with_contact: string; n: string }>(`
      WITH facts AS (
        SELECT
          _u.serial,
          CASE
            WHEN raw.serial IS NOT NULL AND (
              ${hasWarranty ? `EXISTS (SELECT 1 FROM hp_warranty_cache c WHERE c.serial = _u.serial)` : "FALSE"}
              OR rep.report_date IS NOT NULL
            ) THEN 'BOTH'
            WHEN raw.serial IS NOT NULL THEN 'RAW'
            ELSE 'WARRANTY'
          END AS source,
          COALESCE(NULLIF(TRIM(rep.customer_name), ''), NULLIF(TRIM(wip.customer_name), ''), '') AS customer_name,
          COALESCE(NULLIF(TRIM(rep.account_name), ''), NULLIF(TRIM(wip.account_name), ''), '') AS account_name,
          COALESCE(NULLIF(TRIM(rep.contact), ''), NULLIF(TRIM(wip.contact), ''), '') AS contact,
          COALESCE(NULLIF(TRIM(rep.customer_mail), ''), NULLIF(TRIM(wip.customer_email), ''), '') AS customer_mail,
          CASE
            WHEN COALESCE(TRIM(rep.contact), '') <> '' OR COALESCE(TRIM(rep.customer_mail), '') <> '' THEN 'CALL'
            WHEN COALESCE(TRIM(wip.contact), '') <> '' OR COALESCE(TRIM(wip.customer_email), '') <> '' THEN 'FIELDEZ'
            ELSE ''
          END AS contact_source,
          COALESCE(NULLIF(TRIM(rep.product), ''), NULLIF(raw.product_name, ''), '') AS product,
          COALESCE(raw.product_number, '') AS product_number,
          COALESCE(raw.segment, '') AS segment,
          COALESCE(raw.warranty_class, '') AS warranty_class,
          COALESCE(raw.customer_type, '') AS customer_type,
          COALESCE(raw.customer_city, '') AS city,
          COALESCE(raw.customer_state, '') AS state,
          COALESCE(raw.customer_pincode, '') AS pincode,
          UPPER(COALESCE(
            NULLIF(TRIM(rep.work_location), ''),
            NULLIF(raw.work_location, ''),
            NULLIF(TRIM(wip.work_location), ''),
            ''
          )) AS work_location,
          COALESCE(NULLIF(TRIM(rep.ticket_id), ''), NULLIF(raw.ticket_no, ''), '') AS ticket_id,
          GREATEST(rep.report_date, raw.latest_call) AS last_seen_date,
          COALESCE(raw.call_count, 0) AS raw_call_count,
          raw.latest_call AS latest_raw_call
        FROM _u
        LEFT JOIN _raw raw ON raw.serial = _u.serial
        LEFT JOIN renewal_serial_facts rep ON rep.serial = _u.serial
        LEFT JOIN _wip wip ON wip.serial = _u.serial
      ), ins AS (
        INSERT INTO renewal_lead_index (
          serial, source, customer_name, account_name, contact, customer_mail, contact_source,
          product, product_number, segment, warranty_class, customer_type, city, state,
          pincode, work_location, ticket_id, last_seen_date, raw_call_count, latest_raw_call,
          search_text, built_at
        )
        SELECT
          serial, source, customer_name, account_name, contact, customer_mail, contact_source,
          product, product_number, segment, warranty_class, customer_type, city, state,
          pincode, work_location, ticket_id, last_seen_date, raw_call_count, latest_raw_call,
          LOWER(CONCAT_WS(' ', serial, customer_name, account_name, contact, customer_mail,
                          product, product_number, ticket_id, city, pincode, segment)),
          NOW()
        FROM facts
        ON CONFLICT (serial) DO UPDATE SET
          source = EXCLUDED.source, customer_name = EXCLUDED.customer_name,
          account_name = EXCLUDED.account_name, contact = EXCLUDED.contact,
          customer_mail = EXCLUDED.customer_mail, contact_source = EXCLUDED.contact_source,
          product = EXCLUDED.product, product_number = EXCLUDED.product_number,
          segment = EXCLUDED.segment, warranty_class = EXCLUDED.warranty_class,
          customer_type = EXCLUDED.customer_type, city = EXCLUDED.city, state = EXCLUDED.state,
          pincode = EXCLUDED.pincode, work_location = EXCLUDED.work_location,
          ticket_id = EXCLUDED.ticket_id, last_seen_date = EXCLUDED.last_seen_date,
          raw_call_count = EXCLUDED.raw_call_count, latest_raw_call = EXCLUDED.latest_raw_call,
          search_text = EXCLUDED.search_text, built_at = NOW()
        RETURNING contact_source
      )
      SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE contact_source <> '') AS with_contact FROM ins
    `);

    if (mode === "full") {
      await upsertSyncState(client, { indexBuilt: true });
    }

    return {
      mode,
      serials: Number(inserted.rows[0]?.n ?? 0),
      withContact: Number(inserted.rows[0]?.with_contact ?? 0),
      ms: Date.now() - started,
    };
  });
}

/** Warranty serials HP has dated that are not in the index yet (the closed-call sweep adds some daily). */
export async function findWarrantySerialsMissingFromIndex(limit: number): Promise<string[]> {
  if (!(await tableExistsPublic("hp_warranty_cache"))) return [];
  const result = await query<{ serial: string }>(
    `
      SELECT c.serial FROM hp_warranty_cache c
       WHERE c.lookup_status = 'OK' AND c.end_date IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM renewal_lead_index i WHERE i.serial = c.serial)
       LIMIT $1
    `,
    [limit],
  );
  return result.rows.map((row) => row.serial);
}

async function tableExistsPublic(name: string): Promise<boolean> {
  const result = await query<{ present: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS present`, [
    `public.${name}`,
  ]);
  return result.rows[0]?.present ?? false;
}

/** How long a report-row lookup stays good before the serial is looked up again. */
const REPORT_FACTS_TTL_DAYS = 30;

/**
 * Look up the newest report row for a small batch of serials and cache it in
 * renewal_serial_facts. Order: leads HP has dated (actionable now) before the rest, those
 * with no contact yet first, newest raw call first. A serial with no report row is still
 * marked checked, so the trickle moves on. Returns the serials it looked at.
 *
 * Fetches the serial's rows through daily_call_plan_report_rows_serial_upper_idx FIRST
 * (MATERIALIZED), then joins the reports — the planner otherwise walks every report by date
 * and probes each one (18s for a single serial on production).
 */
export async function lookUpReportFacts(batchSize: number): Promise<string[]> {
  if (batchSize <= 0) return [];
  const hasWarranty = await tableExistsPublic("hp_warranty_cache");
  const pick = await query<{ serial: string }>(
    `
      SELECT i.serial
        FROM renewal_lead_index i
        LEFT JOIN renewal_serial_facts f ON f.serial = i.serial
        ${hasWarranty ? "LEFT JOIN hp_warranty_cache c ON c.serial = i.serial AND c.lookup_status = 'OK'" : ""}
       WHERE f.serial IS NULL OR f.checked_at < NOW() - ($2::INT * INTERVAL '1 day')
       ORDER BY
         ${hasWarranty ? "(c.end_date IS NOT NULL) DESC," : ""}
         (i.contact_source = '') DESC,
         (f.serial IS NULL) DESC,
         i.latest_raw_call DESC NULLS LAST,
         i.serial
       LIMIT $1
    `,
    [batchSize, REPORT_FACTS_TTL_DAYS],
  );
  const serials = pick.rows.map((row) => row.serial);
  if (serials.length === 0) return [];

  await withTransaction(async (client) => {
    await client.query(`SET LOCAL statement_timeout = '120s'`);
    await client.query(
      `
        WITH r AS MATERIALIZED (
          SELECT
            rows.id, rows.report_id, UPPER(TRIM(rows.product_serial_no)) AS serial,
            rows.ticket_id, rows.customer_name, rows.account_name, rows.contact,
            rows.customer_mail, rows.product, rows.work_location
          FROM daily_call_plan_report_rows rows
          WHERE rows.product_serial_no IS NOT NULL
            AND TRIM(rows.product_serial_no) <> ''
            AND UPPER(TRIM(rows.product_serial_no)) = ANY($1::TEXT[])
            AND NOT rows.is_excluded
        ), newest AS (
          SELECT DISTINCT ON (r.serial)
            r.serial, r.ticket_id, r.customer_name, r.account_name, r.contact,
            r.customer_mail, r.product, r.work_location, reports.report_date
          FROM r
          JOIN daily_call_plan_reports reports ON reports.id = r.report_id
          ORDER BY r.serial, reports.report_date DESC, r.id DESC
        )
        INSERT INTO renewal_serial_facts (
          serial, ticket_id, customer_name, account_name, contact, customer_mail, product,
          work_location, report_date, checked_at
        )
        SELECT
          s.serial,
          COALESCE(TRIM(n.ticket_id), ''), COALESCE(TRIM(n.customer_name), ''),
          COALESCE(TRIM(n.account_name), ''), COALESCE(TRIM(n.contact), ''),
          COALESCE(TRIM(n.customer_mail), ''), COALESCE(TRIM(n.product), ''),
          COALESCE(UPPER(TRIM(n.work_location)), ''), n.report_date, NOW()
        FROM unnest($1::TEXT[]) AS s(serial)
        LEFT JOIN newest n ON n.serial = s.serial
        ON CONFLICT (serial) DO UPDATE SET
          ticket_id = EXCLUDED.ticket_id, customer_name = EXCLUDED.customer_name,
          account_name = EXCLUDED.account_name, contact = EXCLUDED.contact,
          customer_mail = EXCLUDED.customer_mail, product = EXCLUDED.product,
          work_location = EXCLUDED.work_location, report_date = EXCLUDED.report_date,
          checked_at = NOW()
      `,
      [serials],
    );
  });
  return serials;
}

/**
 * Raw-data serials HP has never been asked about and that are not already queued, newest
 * call first — the order the spare daily lookup budget is spent in.
 */
export async function findRawSerialsNeedingLookup(limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  const result = await query<{ serial: string }>(
    `
      SELECT rc.serial
        FROM renewal_raw_calls rc
       WHERE rc.serial <> ''
         AND NOT EXISTS (SELECT 1 FROM hp_warranty_cache c WHERE c.serial = rc.serial)
         AND NOT EXISTS (SELECT 1 FROM warranty_job_items i WHERE i.serial = rc.serial)
       GROUP BY rc.serial
       ORDER BY MAX(rc.call_date) DESC NULLS LAST, rc.serial
       LIMIT $1
    `,
    [limit],
  );
  return result.rows.map((row) => row.serial);
}
