import type { RequestHandler } from "express";
import {
  isRenewalLeadStatus,
  isRenewalWindow,
  type RenewalLeadStatus,
  type RenewalWindow,
} from "@opencall/shared";
import {
  getRenewalPipeline,
  MAX_EXPORT_SIZE,
  MAX_PAGE_SIZE,
  saveRenewalLead,
  type RenewalPipelineOptions,
} from "../services/renewal/renewalService.js";
import {
  isRenewalRawSyncConfigured,
  syncRenewalRawData,
} from "../services/renewal/renewalRawSync.js";
import { requireCurrentUser } from "../services/rbac/regionAccessService.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { unprocessableEntity } from "../utils/httpError.js";

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readInt(value: unknown): number | undefined {
  const text = readString(value).trim();
  if (!text) return undefined;
  const parsed = Number.parseInt(text, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * The AMC / warranty renewal pipeline for the caller: leads whose HP warranty ends inside
 * the requested window, region-scoped, with their saved follow-up state.
 */
export const getRenewalPipelineController: RequestHandler = asyncHandler(
  async (request, response) => {
    const user = requireCurrentUser(request.currentUser);

    // Build the options object key-by-key: `exactOptionalPropertyTypes` forbids passing an
    // explicit `undefined` for an optional property.
    const options: RenewalPipelineOptions = {
      search: readString(request.query.search),
    };

    const windowParam = readString(request.query.window).trim().toUpperCase();
    if (windowParam) {
      if (!isRenewalWindow(windowParam)) {
        throw unprocessableEntity("window is not a valid renewal window", {
          window: windowParam,
        });
      }
      options.window = windowParam satisfies RenewalWindow;
    }

    const statusParam = readString(request.query.status).trim();
    if (statusParam && statusParam.toUpperCase() !== "ALL") {
      if (!isRenewalLeadStatus(statusParam)) {
        throw unprocessableEntity("status is not a valid renewal lead status", {
          status: statusParam,
        });
      }
      options.status = statusParam satisfies RenewalLeadStatus;
    }

    const contactParam = readString(request.query.contact).trim().toUpperCase();
    if (contactParam === "HAS" || contactParam === "NONE") {
      options.contact = contactParam;
    }
    const segment = readString(request.query.segment).trim();
    if (segment) options.segment = segment.slice(0, 40);
    const coverage = readString(request.query.coverage).trim();
    if (coverage) options.coverage = coverage.slice(0, 40);
    const region = readString(request.query.region).trim();
    if (region) options.region = region.slice(0, 20);
    if (readString(request.query.ready) === "1") options.readyOnly = true;

    // One page by default; the CSV export asks for everything with export=1.
    const isExport = readString(request.query.export) === "1";
    const offset = readInt(request.query.offset);
    const limit = readInt(request.query.limit);
    if (offset !== undefined) options.offset = offset;
    options.limit = isExport
      ? MAX_EXPORT_SIZE
      : Math.min(limit ?? 100, MAX_PAGE_SIZE);

    response.json({ data: await getRenewalPipeline(user, options) });
  },
);

/** Save the follow-up state (status / owner / remarks) of one renewal lead. */
export const saveRenewalLeadController: RequestHandler = asyncHandler(
  async (request, response) => {
    const user = requireCurrentUser(request.currentUser);
    const body = (request.body ?? {}) as Record<string, unknown>;

    const status = readString(body.status).trim();
    if (!isRenewalLeadStatus(status)) {
      throw unprocessableEntity("status is not a valid renewal lead status", { status });
    }

    response.json({
      data: await saveRenewalLead(user, {
        serial: readString(body.serial),
        status,
        owner: readString(body.owner),
        remarks: readString(body.remarks),
        // Optional: an older client that sends no contact fields keeps what is saved.
        ...(typeof body.contactName === "string" ? { contactName: body.contactName } : {}),
        ...(typeof body.contactPhone === "string" ? { contactPhone: body.contactPhone } : {}),
        ...(typeof body.contactEmail === "string" ? { contactEmail: body.contactEmail } : {}),
      }),
    });
  },
);

/**
 * SUPER_ADMIN: fetch the HP raw data now (instead of waiting for the 6-hourly refresh) and
 * rebuild the pipeline. Unchanged data is a cheap 304 plus an index rebuild.
 */
export const syncRenewalRawDataController: RequestHandler = asyncHandler(
  async (_request, response) => {
    if (!isRenewalRawSyncConfigured()) {
      throw unprocessableEntity(
        "The raw data source is not configured. Set FLEX_RAW_API_URL (or RENEWAL_RAW_DATA_URL).",
      );
    }
    response.json({ data: await syncRenewalRawData({ force: true }) });
  },
);
