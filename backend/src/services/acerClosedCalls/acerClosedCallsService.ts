import { ASP_CODE_REGION_MAP } from "@opencall/shared";
import {
  countAcerClosedCalls,
  findAcerClosedCalls,
  type AcerClosedCall,
} from "../../repositories/acerClosedCallsRepository.js";
import {
  findExistingTables,
  findNewestReport,
} from "../../repositories/customerCheckRepository.js";
import type { AuthenticatedUser } from "../../types/auth.js";
import { badRequest, forbidden } from "../../utils/httpError.js";
import { createLane, withReadOnlyConnection } from "../customerCheck/customerCheckConnection.js";
import { findAllowedRegionsForUser } from "../rbac/regionAccessService.js";
import { aspCodesForRegion } from "../rbac/regionRowAccess.js";

/** The Acer tab of the Closed Calls page: the Acer calls closed in a period. Read only. */

/** The page's key in USER_SECTIONS. */
const CLOSED_CALLS_SECTION = "closed-calls";

/** The counts are always complete; this only bounds the list that is sent. */
export const MAX_CALLS = 5_000;
const STATEMENT_TIMEOUT_MS = 8_000;

// The page asks for this each time it opens, so many logins at once wait their turn here
// instead of taking the connections the rest of OpenCall needs.
const lane = createLane(2);

export interface AcerClosedCalls {
  /**
   * Every closed call of the period, by region: all the regions this login may see, also
   * the ones without a closed call.
   */
  regions: { code: string; closed: number; cancelled: number }[];
  /** YYYY-MM-DD of the first closing ever; null when nothing has closed yet. */
  firstClosedOn: string | null;
  /** The last one closed first, MAX_CALLS at most. */
  calls: AcerClosedCall[];
}

export async function getAcerClosedCalls(
  user: AuthenticatedUser,
  period: { from: unknown; to: unknown },
): Promise<AcerClosedCalls> {
  if (
    user.role !== "SUPER_ADMIN" &&
    user.accessibleSections !== null &&
    !user.accessibleSections.includes(CLOSED_CALLS_SECTION)
  ) {
    throw forbidden("Closed Calls is not switched on for this login");
  }
  const from = readDay(period.from, "from");
  const to = readDay(period.to, "to");
  if (from && to && from > to) {
    throw badRequest("The from date is after the to date");
  }

  const regions = await findAllowedRegionsForUser(user);
  const aspCodes =
    regions && [...new Set(regions.flatMap((region) => [...aspCodesForRegion(region)]))];
  const filter = { from, to, aspCodes };

  const { counts, calls } = await lane(() =>
    withReadOnlyConnection(STATEMENT_TIMEOUT_MS, async (client) => {
      // A deploy can run before its migration: no table then means no Acer calls.
      if (!(await findExistingTables(client, ["brand_calls"])).has("brand_calls")) {
        return { counts: [], calls: [] };
      }
      const counts = await countAcerClosedCalls(client, filter);
      if (!counts.some((region) => region.closed + region.cancelled > 0)) {
        return { counts, calls: [] };
      }
      const report = await findNewestReport(client);
      const reportId = report?.id ?? null;
      return {
        counts,
        calls: await findAcerClosedCalls(client, { ...filter, reportId, limit: MAX_CALLS }),
      };
    }),
  );

  const countsOf = new Map(counts.map((region) => [region.regionCode, region]));
  const visible = Object.keys(ASP_CODE_REGION_MAP).filter(
    (code) => aspCodes === null || aspCodes.includes(code),
  );
  // A code outside the map still gets its line, so that no closed call goes uncounted.
  const codes = new Set([...visible, ...countsOf.keys()]);
  return {
    regions: [...codes].map((code) => ({
      code,
      closed: countsOf.get(code)?.closed ?? 0,
      cancelled: countsOf.get(code)?.cancelled ?? 0,
    })),
    firstClosedOn: counts.map((region) => region.firstClosedOn).sort()[0] ?? null,
    calls,
  };
}

/** A YYYY-MM-DD day, or null when it was left empty. */
function readDay(value: unknown, name: string): string | null {
  if (value === undefined || value === "") {
    return null;
  }
  const day = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
  const date = new Date(`${day}T00:00:00Z`);
  // 2026-02-31 reads as 3 March, so the day must also come back out as it went in.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw badRequest(`The ${name} date must be a real day, written YYYY-MM-DD`);
  }
  return day;
}
