import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IndexedLeadRow } from "../../repositories/renewalLeadIndexRepository.js";
import type { Region } from "../../repositories/regionRepository.js";
import type { AuthenticatedUser } from "../../types/auth.js";
import { getRenewalPipeline, saveRenewalLead } from "./renewalService.js";

// Migration 077 applied: the indexed read path. The SQL itself is exercised against a real
// database; here the service's scoping, mapping and save rules run for real.
const mocks = vi.hoisted(() => ({
  findIndexedLeads: vi.fn(),
  summarizeIndexedLeads: vi.fn(),
  findIndexedFacets: vi.fn(),
  findIndexedLead: vi.fn(),
  upsertLeadStateWithContact: vi.fn(),
  serialHasWarrantyEntitlement: vi.fn(),
  findWorkLocationForSerial: vi.fn(),
  upsertLeadState: vi.fn(),
  findAllowedRegionsForUser: vi.fn(),
}));

vi.mock("../../repositories/renewalLeadIndexRepository.js", () => ({
  findIndexedLeads: mocks.findIndexedLeads,
  summarizeIndexedLeads: mocks.summarizeIndexedLeads,
  findIndexedFacets: mocks.findIndexedFacets,
  findIndexedLead: mocks.findIndexedLead,
  upsertLeadStateWithContact: mocks.upsertLeadStateWithContact,
}));
vi.mock("../../repositories/renewalRawDataRepository.js", () => ({
  renewalRawTablesPresent: vi.fn(async () => true),
  getRawSyncState: vi.fn(async () => ({
    etag: '"abc"',
    generatedAt: "2026-09-28 16:36",
    rowCount: 14008,
    syncedAt: "2026-12-24 10:00:00+05:30",
    indexBuiltAt: "2026-12-24 10:00:05+05:30",
    lastError: "",
  })),
}));
vi.mock("../../repositories/closedCallWarrantyRepository.js", () => ({
  warrantyTablesPresent: vi.fn(async () => true),
}));
vi.mock("../../repositories/renewalLeadRepository.js", () => ({
  renewalTablesPresent: vi.fn(async () => true),
  findExpiringWarranties: vi.fn(),
  findLatestRowsForSerials: vi.fn(),
  findLeadStates: vi.fn(),
  upsertLeadState: mocks.upsertLeadState,
  serialHasWarrantyEntitlement: mocks.serialHasWarrantyEntitlement,
  findWorkLocationForSerial: mocks.findWorkLocationForSerial,
}));
vi.mock("../rbac/regionAccessService.js", () => ({
  findAllowedRegionsForUser: mocks.findAllowedRegionsForUser,
}));

const SUPER_ADMIN = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@opencall.com",
  username: null,
  role: "SUPER_ADMIN",
  regionId: null,
  region_id: null,
  mustChangePassword: false,
  accessibleSections: null,
} as AuthenticatedUser;

const REGION_ADMIN = {
  ...SUPER_ADMIN,
  id: "00000000-0000-4000-8000-000000000002",
  role: "REGION_ADMIN",
  regionId: "00000000-0000-4000-8000-0000000000aa",
  region_id: "00000000-0000-4000-8000-0000000000aa",
} as AuthenticatedUser;

const SALEM: Region = {
  id: "00000000-0000-4000-8000-0000000000aa",
  code: "ASPS01465",
  name: "SALEM",
  isActive: true,
  createdAt: "2024-01-01T00:00:00.000Z",
};

function indexed(overrides: Partial<IndexedLeadRow> = {}): IndexedLeadRow {
  return {
    serial: "CN123",
    source: "RAW",
    customer_name: "",
    account_name: "",
    contact: "",
    customer_mail: "",
    contact_source: "",
    product: "HP Smart Tank 585",
    product_number: "1F3Y4A",
    segment: "Print",
    warranty_class: "In-Warranty",
    customer_type: "Consumer",
    city: "Salem",
    pincode: "636004",
    work_location: "ASPS01465",
    ticket_id: "WO030712821",
    last_seen_date: "2026-08-20",
    raw_call_count: 2,
    latest_raw_call: "2026-08-20",
    start_date: null,
    end_date: null,
    hp_product_number: null,
    days_left: null,
    warranty_state: "PENDING",
    has_contact: false,
    ready_to_pitch: false,
    status: "New",
    owner: "",
    remarks: "",
    updated_at: null,
    contact_name: "",
    contact_phone: "",
    contact_email: "",
    ...overrides,
  };
}

const SUMMARY = {
  total: 1,
  expiring30: 0,
  expiring60: 0,
  expiring90: 0,
  expired: 0,
  later: 0,
  pending: 1,
  ready_to_pitch: 0,
  no_contact: 1,
  s_new: 1,
  s_contacted: 0,
  s_quoted: 0,
  s_won: 0,
  s_lost: 0,
  s_not_interested: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findAllowedRegionsForUser.mockImplementation(async (user: AuthenticatedUser) =>
    user.role === "SUPER_ADMIN" ? null : [SALEM],
  );
  mocks.findIndexedLeads.mockResolvedValue({ rows: [indexed()], matching: 1 });
  mocks.summarizeIndexedLeads.mockResolvedValue(SUMMARY);
  mocks.findIndexedFacets.mockResolvedValue({ segments: ["PC", "Print"], coverages: ["In-Warranty"] });
});

describe("getRenewalPipeline (indexed)", () => {
  it("maps a raw-data machine with no HP date to a pending lead", async () => {
    const result = await getRenewalPipeline(SUPER_ADMIN, { window: "PENDING" });

    expect(result.available).toBe(true);
    expect(result.matching).toBe(1);
    expect(result.summary.pending).toBe(1);
    expect(result.summary.noContact).toBe(1);
    expect(result.freshness?.rawCalls).toBe(14008);
    expect(result.facets.segments).toEqual(["PC", "Print"]);
    expect(result.rows[0]).toMatchObject({
      serial: "CN123",
      endDate: null,
      daysLeft: null,
      warrantyState: "PENDING",
      regionName: "SALEM",
      coverageAtLastCall: "In-Warranty",
      hasContact: false,
      source: "RAW",
    });
  });

  it("shows a typed-in contact in place of the derived one", async () => {
    mocks.findIndexedLeads.mockResolvedValue({
      rows: [
        indexed({
          contact: "9000000001",
          contact_source: "FIELDEZ",
          contact_phone: "9000000002",
          contact_name: "Priya",
          customer_name: "P R",
          has_contact: true,
        }),
      ],
      matching: 1,
    });
    const { rows } = await getRenewalPipeline(SUPER_ADMIN);
    expect(rows[0]).toMatchObject({
      contact: "9000000002",
      customerName: "Priya",
      contactSource: "MANUAL",
      hasContact: true,
    });
  });

  it("scopes a REGION_ADMIN to their ASP codes, for both the page and the counts", async () => {
    await getRenewalPipeline(REGION_ADMIN, {});
    const pageParams = mocks.findIndexedLeads.mock.calls[0]![0];
    const summaryParams = mocks.summarizeIndexedLeads.mock.calls[0]![0];
    expect(pageParams.allowedAspCodes).toEqual(["ASPS01465"]);
    expect(summaryParams.allowedAspCodes).toEqual(["ASPS01465"]);
  });

  it("passes the filters and paging through, defaulting to the next 90 days", async () => {
    await getRenewalPipeline(SUPER_ADMIN, {
      search: "  Smart TANK ",
      contact: "NONE",
      segment: "Print",
      region: "asps01461",
      readyOnly: true,
      offset: 200,
      limit: 100,
    });
    expect(mocks.findIndexedLeads.mock.calls[0]![0]).toMatchObject({
      window: "EXPIRING_90",
      search: "smart tank",
      contact: "NONE",
      segment: "Print",
      regionAspCodes: ["ASPS01461"],
      readyOnly: true,
      offset: 200,
      limit: 100,
      allowedAspCodes: null,
    });
  });
});

describe("saveRenewalLead (indexed)", () => {
  const saved = {
    serial: "CN123",
    status: "Contacted",
    owner: "Ravi",
    remarks: "Call back Monday",
    contactName: "",
    contactPhone: "9000000002",
    contactEmail: "",
    updatedAt: "2026-12-24 11:00:00+05:30",
  };

  it("saves a raw-data machine (no HP date needed) with a typed-in phone", async () => {
    mocks.findIndexedLead.mockResolvedValue({ serial: "CN123", workLocation: "ASPS01465" });
    mocks.upsertLeadStateWithContact.mockResolvedValue(saved);

    const result = await saveRenewalLead(REGION_ADMIN, {
      serial: " cn123 ",
      status: "Contacted",
      owner: " Ravi ",
      remarks: "Call back Monday",
      contactPhone: " 9000000002 ",
    });

    expect(mocks.serialHasWarrantyEntitlement).not.toHaveBeenCalled();
    expect(mocks.upsertLeadStateWithContact).toHaveBeenCalledWith({
      serial: "CN123",
      status: "Contacted",
      owner: "Ravi",
      remarks: "Call back Monday",
      contactName: null,
      contactPhone: "9000000002",
      contactEmail: null,
      updatedBy: REGION_ADMIN.id,
    });
    expect(result.contactPhone).toBe("9000000002");
  });

  it("refuses a serial that is neither in the pipeline nor dated by HP", async () => {
    mocks.findIndexedLead.mockResolvedValue(null);
    mocks.serialHasWarrantyEntitlement.mockResolvedValue(false);
    await expect(
      saveRenewalLead(SUPER_ADMIN, { serial: "NOPE", status: "New", owner: "", remarks: "" }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("stops a REGION_ADMIN saving another region's machine", async () => {
    mocks.findIndexedLead.mockResolvedValue({ serial: "CN123", workLocation: "ASPS01461" });
    await expect(
      saveRenewalLead(REGION_ADMIN, { serial: "CN123", status: "Won", owner: "", remarks: "" }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.upsertLeadStateWithContact).not.toHaveBeenCalled();
  });

  it("rejects a malformed email", async () => {
    mocks.findIndexedLead.mockResolvedValue({ serial: "CN123", workLocation: "ASPS01465" });
    await expect(
      saveRenewalLead(SUPER_ADMIN, {
        serial: "CN123",
        status: "New",
        owner: "",
        remarks: "",
        contactEmail: "not-an-email",
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });
});
