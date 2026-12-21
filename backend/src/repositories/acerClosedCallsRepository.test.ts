import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { countAcerClosedCalls, findAcerClosedCalls } from "./acerClosedCallsRepository.js";

const query = vi.fn();
const client = { query } as unknown as PoolClient;

/** Whitespace-collapsed SQL, so assertions read the statement rather than its layout. */
const sql = (): string => String(query.mock.calls[0]?.[0]).replace(/\s+/g, " ");
const params = (): unknown[] => query.mock.calls[0]?.[1] as unknown[];

const DECEMBER = { from: "2026-12-01", to: "2026-12-21", aspCodes: ["ASPS01465"] };
const EVERYTHING = { from: null, to: null, aspCodes: null };

const dbRow = (overrides: Record<string, unknown> = {}) => ({
  case_id: "1877563C",
  ticket_id: "ACER-1877563C",
  region_code: "ASPS01465",
  closed_status: " Case-closed ",
  closed_by: "USER:u-1",
  closed_by_name: "divya",
  engineer: " Suresh ",
  remarks: null,
  ...overrides,
});

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [] });
});

describe("which calls count as closed", () => {
  const statements = [
    ["the counts", () => countAcerClosedCalls(client, DECEMBER)],
    ["the list", () => findAcerClosedCalls(client, { ...DECEMBER, reportId: "r-1", limit: 10 })],
  ] as const;

  it.each(statements)("%s: Acer calls that are closed and not deleted", async (_name, run) => {
    await run();
    expect(sql()).toContain(
      "b.brand = 'ACER' AND b.deleted_at IS NULL AND b.closed_at IS NOT NULL",
    );
    expect(params().slice(0, 3)).toEqual(["2026-12-01", "2026-12-21", ["ASPS01465"]]);
  });

  it.each(statements)("%s: go by the Indian calendar day, both ends included", async (_name, run) => {
    await run();
    const day = "(b.closed_at AT TIME ZONE 'Asia/Kolkata')::date";
    expect(sql()).toContain(`($1::date IS NULL OR ${day} >= $1::date)`);
    expect(sql()).toContain(`($2::date IS NULL OR ${day} <= $2::date)`);
  });
});

describe("countAcerClosedCalls", () => {
  it("finds the first closing outside the period too", async () => {
    query.mockResolvedValue({
      rows: [
        { region_code: "ASPS01465", closed: 3, cancelled: 1, first_closed_on: "2026-11-19" },
      ],
    });
    expect(await countAcerClosedCalls(client, DECEMBER)).toEqual([
      { regionCode: "ASPS01465", closed: 3, cancelled: 1, firstClosedOn: "2026-11-19" },
    ]);
    const [, conditions = ""] = sql().split("FROM brand_calls b");
    expect(conditions).not.toContain("$1");
  });

  it("passes a null limit for every region and an empty one for none", async () => {
    await countAcerClosedCalls(client, EVERYTHING);
    expect(params()).toEqual([null, null, null]);
    query.mockClear();
    await countAcerClosedCalls(client, { ...EVERYTHING, aspCodes: [] });
    expect(params()[2]).toEqual([]);
  });
});

describe("findAcerClosedCalls", () => {
  const find = async (row: Record<string, unknown>) => {
    query.mockResolvedValue({ rows: [row] });
    const [call] = await findAcerClosedCalls(client, { ...EVERYTHING, reportId: "r-1", limit: 10 });
    return call;
  };

  it("reads the engineer and the remarks from one report", async () => {
    await findAcerClosedCalls(client, { ...EVERYTHING, reportId: "r-1", limit: 10 });
    expect(sql()).toContain("WHERE r.report_id = $4::uuid");
    // With the || '' the index on the ticket, which spans every report, cannot be picked.
    expect(sql()).toContain("UPPER(TRIM(r.ticket_id)) || '' LIKE 'ACER-%'");
    expect(params().slice(3)).toEqual(["r-1", 10]);
  });

  it("names the login that closed the call", async () => {
    expect(await find(dbRow())).toMatchObject({
      closedStatus: "Case-closed",
      closedBy: "divya",
      engineer: "Suresh",
      remarks: "",
    });
    for (const kind of ["USER", "SPECIAL_ACCESS", "VENDOR_ACCESS"]) {
      expect(sql()).toContain(`b.closed_by = '${kind}:' ||`);
    }
  });

  it("says so when that login has been deleted, and never shows its id", async () => {
    const call = await find(dbRow({ closed_by_name: null }));
    expect(call?.closedBy).toBe("Deleted login");
    expect((await find(dbRow({ closed_by: null, closed_by_name: null })))?.closedBy).toBe("");
  });

  it("treats the report's placeholder as nothing filled in", async () => {
    const call = await find(
      dbRow({ engineer: "Manual Entry Required", remarks: "manual entry required" }),
    );
    expect(call).toMatchObject({ engineer: "", remarks: "" });
  });
});
