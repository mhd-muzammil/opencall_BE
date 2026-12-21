import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcerClosedCall } from "../../repositories/acerClosedCallsRepository.js";
import type { Region } from "../../repositories/regionRepository.js";
import type { AuthenticatedUser } from "../../types/auth.js";
import { getAcerClosedCalls, MAX_CALLS } from "./acerClosedCallsService.js";

// Only the queries are stubbed; the access rules and the date checks run for real.
const mocks = vi.hoisted(() => ({
  countAcerClosedCalls: vi.fn(),
  findAcerClosedCalls: vi.fn(),
  findExistingTables: vi.fn(),
  findNewestReport: vi.fn(),
  findAllowedRegionsForUser: vi.fn(),
  connect: vi.fn(),
}));

vi.mock("../../config/database.js", () => ({ pool: { connect: mocks.connect } }));
vi.mock("../../repositories/acerClosedCallsRepository.js", () => mocks);
vi.mock("../../repositories/customerCheckRepository.js", () => mocks);
vi.mock("../rbac/regionAccessService.js", () => mocks);

const superAdmin: AuthenticatedUser = {
  id: "u-1",
  email: "admin@example.test",
  username: null,
  role: "SUPER_ADMIN",
  regionId: null,
  region_id: null,
  mustChangePassword: false,
  accessibleSections: null,
};
const salemAdmin: AuthenticatedUser = {
  ...superAdmin,
  id: "u-2",
  role: "REGION_ADMIN",
  regionId: "region-salem",
  region_id: "region-salem",
};
const region = (code: string, name: string): Region => ({
  id: `region-${name.toLowerCase()}`,
  code,
  name,
  isActive: true,
  createdAt: "2024-01-01T00:00:00.000Z",
});

const CALL = { caseId: "1877563C", ticketId: "ACER-1877563C" } as AcerClosedCall;
const TODAY = { from: "2026-12-21", to: "2026-12-21" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue({ query: vi.fn(), release: vi.fn() });
  mocks.findAllowedRegionsForUser.mockResolvedValue(null);
  mocks.findExistingTables.mockResolvedValue(new Set(["brand_calls"]));
  mocks.findNewestReport.mockResolvedValue({ id: "r-new", date: "2026-12-21", madeAt: "" });
  mocks.countAcerClosedCalls.mockResolvedValue([
    { regionCode: "ASPS01465", closed: 2, cancelled: 1, firstClosedOn: "2026-11-25" },
    { regionCode: "ASPS01461", closed: 0, cancelled: 0, firstClosedOn: "2026-11-19" },
  ]);
  mocks.findAcerClosedCalls.mockResolvedValue([CALL]);
});

describe("what a super admin gets", () => {
  it("counts every region, also the ones without a closed call", async () => {
    expect(await getAcerClosedCalls(superAdmin, TODAY)).toEqual({
      regions: [
        { code: "ASPS01461", closed: 0, cancelled: 0 },
        { code: "ASPS01463", closed: 0, cancelled: 0 },
        { code: "ASPS01465", closed: 2, cancelled: 1 },
        { code: "ASPS01489", closed: 0, cancelled: 0 },
        { code: "ASPS01511", closed: 0, cancelled: 0 },
      ],
      firstClosedOn: "2026-11-19",
      calls: [CALL],
    });
  });

  it("lists the period's calls with the newest report's details", async () => {
    await getAcerClosedCalls(superAdmin, TODAY);
    expect(mocks.findAcerClosedCalls).toHaveBeenCalledWith(expect.anything(), {
      ...TODAY,
      aspCodes: null,
      reportId: "r-new",
      limit: MAX_CALLS,
    });
  });

  it("gives a region that is not on the map its own line", async () => {
    mocks.countAcerClosedCalls.mockResolvedValue([
      { regionCode: "ASPS09999", closed: 1, cancelled: 0, firstClosedOn: "2026-12-01" },
    ]);
    const { regions } = await getAcerClosedCalls(superAdmin, TODAY);
    expect(regions.at(-1)).toEqual({ code: "ASPS09999", closed: 1, cancelled: 0 });
  });

  it("lists the calls of a period in which everything was cancelled", async () => {
    mocks.countAcerClosedCalls.mockResolvedValue([
      { regionCode: "ASPS01465", closed: 0, cancelled: 1, firstClosedOn: "2026-12-21" },
    ]);
    expect((await getAcerClosedCalls(superAdmin, TODAY)).calls).toEqual([CALL]);
  });
});

describe("what a region admin gets", () => {
  it("is limited to their regions, in the counts and in the list", async () => {
    mocks.findAllowedRegionsForUser.mockResolvedValue([
      region("ASPS01465", "Salem"),
      region("ASPS01511", "Hosur"),
    ]);
    mocks.countAcerClosedCalls.mockResolvedValue([
      { regionCode: "ASPS01465", closed: 2, cancelled: 0, firstClosedOn: "2026-11-25" },
    ]);
    const { regions } = await getAcerClosedCalls(salemAdmin, TODAY);
    expect(regions.map((entry) => entry.code)).toEqual(["ASPS01465", "ASPS01511"]);
    const limits = [mocks.countAcerClosedCalls, mocks.findAcerClosedCalls].map(
      (stub) => stub.mock.calls[0]?.[1].aspCodes,
    );
    expect(limits).toEqual([
      ["ASPS01465", "ASPS01511"],
      ["ASPS01465", "ASPS01511"],
    ]);
  });

  it("needs the Closed Calls page switched on when their pages were chosen", async () => {
    mocks.findAllowedRegionsForUser.mockResolvedValue([region("ASPS01465", "Salem")]);
    await expect(
      getAcerClosedCalls({ ...salemAdmin, accessibleSections: ["records"] }, TODAY),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.connect).not.toHaveBeenCalled();

    await expect(
      getAcerClosedCalls({ ...salemAdmin, accessibleSections: ["closed-calls"] }, TODAY),
    ).resolves.toMatchObject({ calls: [CALL] });
  });
});

describe("when there is nothing to list", () => {
  it("does not read a report", async () => {
    mocks.countAcerClosedCalls.mockResolvedValue([
      { regionCode: "ASPS01465", closed: 0, cancelled: 0, firstClosedOn: "2026-11-25" },
    ]);
    const answer = await getAcerClosedCalls(superAdmin, TODAY);
    expect(answer).toMatchObject({ calls: [], firstClosedOn: "2026-11-25" });
    expect(mocks.findNewestReport).not.toHaveBeenCalled();
    expect(mocks.findAcerClosedCalls).not.toHaveBeenCalled();
  });

  it("answers with zeros before the Acer table exists", async () => {
    mocks.findExistingTables.mockResolvedValue(new Set());
    const answer = await getAcerClosedCalls(superAdmin, TODAY);
    expect(answer).toMatchObject({ calls: [], firstClosedOn: null });
    expect(answer.regions.map((entry) => entry.closed)).toEqual([0, 0, 0, 0, 0]);
    expect(mocks.countAcerClosedCalls).not.toHaveBeenCalled();
  });

  it("still lists the calls when no report was made yet", async () => {
    mocks.findNewestReport.mockResolvedValue(null);
    expect((await getAcerClosedCalls(superAdmin, TODAY)).calls).toEqual([CALL]);
    expect(mocks.findAcerClosedCalls.mock.calls[0]?.[1].reportId).toBeNull();
  });
});

describe("the period", () => {
  const boundsFor = async (from: unknown, to: unknown) => {
    await getAcerClosedCalls(superAdmin, { from, to });
    const filter = mocks.countAcerClosedCalls.mock.calls.at(-1)?.[1];
    return [filter.from, filter.to];
  };

  it("may be open at either end", async () => {
    expect(await boundsFor(undefined, undefined)).toEqual([null, null]);
    expect(await boundsFor("", "")).toEqual([null, null]);
    expect(await boundsFor("2026-12-01", undefined)).toEqual(["2026-12-01", null]);
    expect(await boundsFor("", "2026-12-21")).toEqual([null, "2026-12-21"]);
  });

  it.each([
    ["21-12-2026", ""],
    ["", "yesterday"],
    ["2026-02-31", ""],
    ["2026-13-01", ""],
    ["2026-12-01T00:00", ""],
    [["2026-12-01", "2026-12-02"], ""],
    ["2026-12-21", "2026-12-20"],
  ])("refuses %j to %j without touching the database", async (from, to) => {
    await expect(getAcerClosedCalls(superAdmin, { from, to })).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
