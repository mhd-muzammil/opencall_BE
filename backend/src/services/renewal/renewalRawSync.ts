import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { env } from "../../config/env.js";
import {
  findWarrantySerialsMissingFromIndex,
  getRawSyncState,
  lookUpReportFacts,
  rebuildLeadIndex,
  recordSyncError,
  recordSyncUnchanged,
  renewalRawTablesPresent,
  replaceRawCalls,
  type LeadIndexBuildResult,
} from "../../repositories/renewalRawDataRepository.js";
import { pool } from "../../config/database.js";
import { mapRawWorkOrders, type RawWorkOrdersFile } from "./rawWorkOrders.js";

/**
 * Loads every machine in the HP raw data (rawdata.systimus.in) into the Renewal Pipeline.
 *
 * Source: the raw-data project's static per-call table, work_orders.json (~14 MB, ~14k calls).
 * It is fetched server-to-server with its ETag, so an unchanged file costs one 304 — the raw
 * data only changes when HP's monthly export lands. The thin /api/raw-records feed the
 * Closed Calls cards use is left exactly as it is.
 *
 * Everything runs in the background: a page view never waits for a fetch or an index build.
 */

export interface RenewalRawSyncResult {
  changed: boolean;
  totalRows: number;
  imported: number;
  skippedNoSerial: number;
  repairedLayout: number;
  index: LeadIndexBuildResult | null;
}

/** work_orders.json next to the raw-data API (or RENEWAL_RAW_DATA_URL when set). */
export function rawWorkOrdersUrl(): string {
  if (env.RENEWAL_RAW_DATA_URL) return env.RENEWAL_RAW_DATA_URL;
  if (!env.FLEX_RAW_API_URL) return "";
  try {
    return new URL("/work_orders.json", env.FLEX_RAW_API_URL).toString();
  } catch {
    return "";
  }
}

export function isRenewalRawSyncConfigured(): boolean {
  return rawWorkOrdersUrl() !== "";
}

async function fetchWorkOrders(
  url: string,
  etag: string,
  force: boolean,
): Promise<{ notModified: true } | { notModified: false; file: RawWorkOrdersFile; etag: string }> {
  if (url.startsWith("file:")) {
    const body = await readFile(fileURLToPath(url), "utf8");
    return { notModified: false, file: JSON.parse(body) as RawWorkOrdersFile, etag: "" };
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (etag && !force) headers["If-None-Match"] = etag;
  if (env.FLEX_RAW_API_KEY) headers["X-API-Key"] = env.FLEX_RAW_API_KEY;

  const response = await fetch(url, { headers, signal: AbortSignal.timeout(120_000) });
  if (response.status === 304) return { notModified: true };
  if (!response.ok) {
    throw new Error(`The raw data file returned ${response.status} ${response.statusText} (${url}).`);
  }
  const file = (await response.json()) as RawWorkOrdersFile;
  return { notModified: false, file, etag: response.headers.get("etag") ?? "" };
}

let running: Promise<RenewalRawSyncResult> | null = null;

/**
 * Fetch → map → replace the raw calls → rebuild the lead index. Concurrent callers share
 * one run; across API instances a Postgres advisory lock keeps it to one at a time.
 */
export function syncRenewalRawData(options: { force?: boolean } = {}): Promise<RenewalRawSyncResult> {
  running ??= runSync(Boolean(options.force)).finally(() => {
    running = null;
  });
  return running;
}

const ADVISORY_LOCK_KEY = 750_077; // migration 077

async function withAdvisoryLock<T>(work: () => Promise<T>): Promise<T | null> {
  const client = await pool.connect();
  try {
    const got = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1) AS ok`, [
      ADVISORY_LOCK_KEY,
    ]);
    if (!got.rows[0]?.ok) return null;
    try {
      return await work();
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [ADVISORY_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

async function runSync(force: boolean): Promise<RenewalRawSyncResult> {
  if (!(await renewalRawTablesPresent())) {
    throw new Error("The renewal raw-data tables are missing — run pnpm migrate:renewal-raw-data.");
  }
  const url = rawWorkOrdersUrl();
  if (!url) {
    throw new Error("The raw data source is not configured (FLEX_RAW_API_URL or RENEWAL_RAW_DATA_URL).");
  }

  const outcome = await withAdvisoryLock(async () => {
    const state = await getRawSyncState();
    try {
      const fetched = await fetchWorkOrders(url, state.etag, force || state.rowCount === 0);
      if (fetched.notModified) {
        await recordSyncUnchanged();
        // Contacts still move as new reports arrive, so refresh the index anyway.
        const index = await rebuildLeadIndex({ mode: "full" });
        return {
          changed: false,
          totalRows: state.rowCount,
          imported: state.rowCount,
          skippedNoSerial: 0,
          repairedLayout: 0,
          index,
        };
      }

      const mapped = mapRawWorkOrders(fetched.file);
      if (mapped.calls.length === 0) {
        throw new Error("The raw data file had no calls with a serial number — kept the previous data.");
      }
      const generatedAt =
        typeof (fetched.file as { generatedAt?: unknown }).generatedAt === "string"
          ? String((fetched.file as { generatedAt?: unknown }).generatedAt)
          : new Date().toISOString();
      const imported = await replaceRawCalls(mapped.calls, { etag: fetched.etag, generatedAt });
      const index = await rebuildLeadIndex({ mode: "full" });
      return {
        changed: true,
        totalRows: mapped.totalRows,
        imported,
        skippedNoSerial: mapped.skippedNoSerial,
        repairedLayout: mapped.repairedLayout,
        index,
      };
    } catch (error) {
      await recordSyncError(error instanceof Error ? error.message : String(error)).catch(() => {});
      throw error;
    }
  });

  if (outcome === null) {
    // Another instance holds the lock and is doing exactly this.
    return { changed: false, totalRows: 0, imported: 0, skippedNoSerial: 0, repairedLayout: 0, index: null };
  }
  return outcome;
}

/** Report-row lookups per 10-minute tick (each serial can sit in thousands of rows). */
const REPORT_FACTS_BATCH = 25;

/**
 * The 10-minute tick: list serials the warranty worker dated since the last build, then
 * look up report-row facts for the next small batch and refresh those leads. Every step is
 * bounded, so a tick stays a few seconds of database time.
 */
export async function refreshRenewalLeads(): Promise<{ added: number; enriched: number } | null> {
  if (!(await renewalRawTablesPresent())) return null;
  return withAdvisoryLock(async () => {
    const missing = await findWarrantySerialsMissingFromIndex(500);
    if (missing.length > 0) {
      await rebuildLeadIndex({ mode: "serials", serials: missing });
    }
    const looked = await lookUpReportFacts(REPORT_FACTS_BATCH);
    if (looked.length > 0) {
      await rebuildLeadIndex({ mode: "serials", serials: looked });
    }
    return { added: missing.length, enriched: looked.length };
  });
}

// ─────────────────────────────────────────────────────────── background schedule

const FULL_INTERVAL_MS = 6 * 60 * 60 * 1000; // raw data changes monthly; contacts daily
const TOP_UP_INTERVAL_MS = 10 * 60 * 1000;
const INITIAL_DELAY_MS = 90 * 1000; // well after boot and the migration run

/**
 * Keep the pipeline fresh with no button to press: a full sync shortly after boot and every
 * 6 hours (an unchanged file is a 304), and a bounded refresh every 10 minutes (newly dated
 * serials, plus the next small batch of report-row lookups). Failures are logged
 * and recorded on renewal_raw_sync_state; the page keeps serving the last good index.
 */
export function startRenewalRawScheduler(): void {
  if (env.RENEWAL_RAW_AUTO_SYNC.toLowerCase() === "false") return;
  if (!isRenewalRawSyncConfigured()) return;

  const full = async () => {
    try {
      const result = await syncRenewalRawData();
      if (result.index) {
        console.log(
          `[renewal] raw data ${result.changed ? `loaded ${result.imported} calls` : "unchanged"}; ` +
            `index ${result.index.serials} machines (${result.index.withContact} with contact) in ${result.index.ms}ms`,
        );
      }
    } catch (error) {
      console.error("[renewal] raw data sync failed:", error instanceof Error ? error.message : error);
    }
  };
  const topUp = async () => {
    try {
      const result = await refreshRenewalLeads();
      if (result && result.added > 0) {
        console.log(`[renewal] listed ${result.added} newly dated machine(s)`);
      }
    } catch (error) {
      console.error("[renewal] lead refresh failed:", error instanceof Error ? error.message : error);
    }
  };

  setTimeout(() => {
    void full();
    setInterval(() => void full(), FULL_INTERVAL_MS).unref();
    setInterval(() => void topUp(), TOP_UP_INTERVAL_MS).unref();
  }, INITIAL_DELAY_MS).unref();
}
