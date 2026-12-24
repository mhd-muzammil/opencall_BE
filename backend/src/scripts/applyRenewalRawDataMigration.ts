import { closeDatabasePool, pool } from "../config/database.js";

// Migration 077_renewal_raw_data.sql — the Renewal Pipeline lists every machine in the HP
// raw data, not only the serials already looked up on HP's site. See the .sql file.
// Inlined because the deploy image does not ship infra/. Additive and idempotent.
const sql = `
-- 077 Renewal Pipeline ← HP raw data (rawdata.systimus.in).
--
-- The HP Flex raw export lists every call HP has paid or is paying for (~14k calls, ~11k
-- machines). Every one of those machines is an AMC / renewal prospect, so the Renewal
-- Pipeline now lists them all — not only the serials whose warranty has already been looked
-- up on HP's site.
--
-- Fully ADDITIVE. Four new tables and three new columns on renewal_leads (all with
-- defaults, so existing rows and the code reading them are unaffected). No existing table's
-- rows, constraints or indexes are touched, and nothing here scans a large table — this is
-- safe to run on every container start.
--
--   renewal_raw_calls       one row per raw-data call, replaced as a whole on each sync.
--   renewal_lead_index      one row per serial: the customer facts the pipeline shows,
--                           PRE-COMPUTED (report rows → FieldEZ WIP → raw call) so the page
--                           reads one 13k-row table instead of probing 30M report rows on
--                           every visit. Warranty dates and follow-up state are NOT copied —
--                           they are joined live, so a fresh HP lookup or a save shows at once.
--   renewal_raw_sync_state  when the raw data was last fetched, its ETag and any error.
--   renewal_serial_facts    the newest report row per serial, looked up in small batches.

CREATE TABLE IF NOT EXISTS renewal_raw_calls (
  id                BIGSERIAL PRIMARY KEY,
  -- Normalised (trimmed, upper-cased) serial: the hp_warranty_cache / renewal_leads key.
  serial            TEXT NOT NULL,
  -- normalizeTicketId form, so it joins flex_wip_records.normalized_ticket_id directly.
  ticket_no         TEXT NOT NULL DEFAULT '',
  case_id           TEXT NOT NULL DEFAULT '',
  product_name      TEXT NOT NULL DEFAULT '',
  product_number    TEXT NOT NULL DEFAULT '',
  -- Print / PC / dMPS / pMPS / DaaS / Other, as the raw-data dashboard derives it.
  segment           TEXT NOT NULL DEFAULT '',
  -- In-Warranty / Low/Contract / Out-of-Warranty / Unknown, at the time of the call.
  warranty_class    TEXT NOT NULL DEFAULT '',
  customer_type     TEXT NOT NULL DEFAULT '',
  customer_city     TEXT NOT NULL DEFAULT '',
  customer_state    TEXT NOT NULL DEFAULT '',
  customer_pincode  TEXT NOT NULL DEFAULT '',
  -- ASP work-location code (ASPS01461 …) — drives region scoping.
  work_location     TEXT NOT NULL DEFAULT '',
  call_status       TEXT NOT NULL DEFAULT '',
  call_date         DATE,
  closed_on         DATE
);

CREATE INDEX IF NOT EXISTS renewal_raw_calls_serial_idx ON renewal_raw_calls (serial);
CREATE INDEX IF NOT EXISTS renewal_raw_calls_ticket_idx ON renewal_raw_calls (ticket_no);

CREATE TABLE IF NOT EXISTS renewal_lead_index (
  serial            TEXT PRIMARY KEY,
  -- RAW (only in the raw data), WARRANTY (only looked up from a call), BOTH.
  source            TEXT NOT NULL DEFAULT 'RAW',
  customer_name     TEXT NOT NULL DEFAULT '',
  account_name      TEXT NOT NULL DEFAULT '',
  contact           TEXT NOT NULL DEFAULT '',
  customer_mail     TEXT NOT NULL DEFAULT '',
  -- Where the contact came from: CALL (a report row), FIELDEZ (WIP export) or '' (none).
  contact_source    TEXT NOT NULL DEFAULT '',
  product           TEXT NOT NULL DEFAULT '',
  product_number    TEXT NOT NULL DEFAULT '',
  segment           TEXT NOT NULL DEFAULT '',
  warranty_class    TEXT NOT NULL DEFAULT '',
  customer_type     TEXT NOT NULL DEFAULT '',
  city              TEXT NOT NULL DEFAULT '',
  state             TEXT NOT NULL DEFAULT '',
  pincode           TEXT NOT NULL DEFAULT '',
  work_location     TEXT NOT NULL DEFAULT '',
  ticket_id         TEXT NOT NULL DEFAULT '',
  last_seen_date    DATE,
  raw_call_count    INTEGER NOT NULL DEFAULT 0,
  latest_raw_call   DATE,
  -- Lower-cased text the search box matches against.
  search_text       TEXT NOT NULL DEFAULT '',
  built_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS renewal_lead_index_work_location_idx
  ON renewal_lead_index (work_location);

CREATE TABLE IF NOT EXISTS renewal_raw_sync_state (
  id                SMALLINT PRIMARY KEY DEFAULT 1,
  etag              TEXT NOT NULL DEFAULT '',
  generated_at      TEXT NOT NULL DEFAULT '',
  row_count         INTEGER NOT NULL DEFAULT 0,
  synced_at         TIMESTAMPTZ,
  index_built_at    TIMESTAMPTZ,
  last_error        TEXT NOT NULL DEFAULT '',
  CONSTRAINT renewal_raw_sync_state_singleton CHECK (id = 1)
);

-- The newest REPORT ROW seen for a serial — customer, contact, product, region. Report rows
-- repeat every open call in every daily report (~30M rows, some serials in thousands of
-- them), so these are looked up in small background batches and cached here rather than
-- scanned on every index build. checked_at is set even when nothing was found.
CREATE TABLE IF NOT EXISTS renewal_serial_facts (
  serial            TEXT PRIMARY KEY,
  ticket_id         TEXT NOT NULL DEFAULT '',
  customer_name     TEXT NOT NULL DEFAULT '',
  account_name      TEXT NOT NULL DEFAULT '',
  contact           TEXT NOT NULL DEFAULT '',
  customer_mail     TEXT NOT NULL DEFAULT '',
  product           TEXT NOT NULL DEFAULT '',
  work_location     TEXT NOT NULL DEFAULT '',
  report_date       DATE,
  checked_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A contact the team types in on a lead (most raw-data calls carry none). Shown in place of
-- the derived contact when filled. Defaults keep every existing row and writer valid.
ALTER TABLE renewal_leads ADD COLUMN IF NOT EXISTS contact_name  TEXT NOT NULL DEFAULT '';
ALTER TABLE renewal_leads ADD COLUMN IF NOT EXISTS contact_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE renewal_leads ADD COLUMN IF NOT EXISTS contact_email TEXT NOT NULL DEFAULT '';
`;

async function run(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(sql);
    console.log("Applied migration 077_renewal_raw_data.sql");
  } catch (error) {
    console.error("Migration failed:", error);
    throw error;
  } finally {
    client.release();
  }
}

run()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void closeDatabasePool();
  });
