import { describe, expect, it } from "vitest";
import { parseAcerCallsText } from "../brandCalls/acerCallParser.js";
import type { AcerCallPreview } from "../brandCalls/brandCallService.js";
import { decideAcerCase, type AcerCaseFacts } from "./acerWhatsappRules.js";

const T = "\t";
// Lines as the Renderways- Acer group had them on 22 Dec 2026: the short view of the portal
// (no Call Status / Service Type) and the full one.
const SHORT_VIEW = [
  "1931804C",
  "33030102801 KANCHEEPURAM PUMS, KALAKATTUR HITECH L",
  "Veriton M4670G",
  "DT COMMERCIAL",
  "UD33LSI00344106ADA0700",
  "CANT POWER ON SYSTEM",
  "In Warranty",
  "33030102801 KANCHEEPURAM PUMS, KALAKATTUR HITECH LAB 631502 9876500018 9876500019",
  "631502",
  "91-9876500018",
  "Spare Replace",
  "Engineer",
].join(T);
const FULL_VIEW = [
  "1963885C",
  "33030206501 KANCHEEPURAM PUMS, AYYAMPETTAI HITECH LAB",
  "Open",
  "On-Site",
  "Veriton M4670G",
  "DT COMMERCIAL",
  "UD33LSI00344106B8A0700",
  "NO DISPLAY",
  "In Warranty",
  "PUMS AYYAMPETTAI, KANCHEEPURAM 631601 9876543210",
  "631601",
  "",
  "91-9876500022",
].join(T);

const SENT = new Date("2026-12-22T06:30:00Z");
/** A minute after it was posted, as the job reads a case on a normal day. */
const NOW = new Date("2026-12-22T06:31:00Z");

/** As the job decides a case: now is a minute after it was posted, unless the test says. */
const decide = (call: AcerCallPreview, sentAt: Date, facts: AcerCaseFacts = {}) =>
  decideAcerCase(call, sentAt, { now: NOW, ...facts });

/** A line read as "+ Add Acer calls" reads it, with what the preview adds to it. */
function previewOf(
  line: string,
  more: Partial<Pick<AcerCallPreview, "regionCode" | "regionReason" | "existing">> = {},
): AcerCallPreview {
  const [call] = parseAcerCallsText(line).calls;
  return {
    ...call!,
    ticketId: `ACER-${call!.caseId}`,
    regionCode: "ASPS01489",
    regionReason: "District named in the customer name / address",
    existing: null,
    ...more,
  };
}

describe("a new case", () => {
  it.each([
    ["the short view", SHORT_VIEW],
    ["the full view", FULL_VIEW],
  ])("is added when %s is read for sure and its branch is known", (_view, line) => {
    expect(decide(previewOf(line), SENT)).toEqual({ kind: "add" });
  });

  it("is for a person when no branch could be picked", () => {
    expect(decide(previewOf(FULL_VIEW, { regionCode: "", regionReason: "Pick the branch" }), SENT)).toEqual({
      kind: "check",
      reason: "No branch could be picked from its address or pincode.",
    });
  });

  it("takes the nearest branch when it is near, and leaves a far one to a person", () => {
    const near = { regionCode: "ASPS01463", regionReason: "Nearest branch to pincode 631601 (~42 km)" };
    expect(decide(previewOf(FULL_VIEW, near), SENT)).toEqual({ kind: "add" });
    const far = { regionCode: "ASPS01465", regionReason: "Nearest branch to pincode 631601 (~180 km)" };
    expect(decide(previewOf(FULL_VIEW, far), SENT)).toEqual({
      kind: "check",
      reason: "No branch within 100 km of pincode 631601 (the nearest is ~180 km).",
    });
  });

  it("is for a person when its line may have been read into the wrong columns", () => {
    const garbled = ["1999999C", "SOME SCHOOL KANCHEEPURAM", "Veriton", "DT", "no serial here", "dead", "no warranty word", "address", "631502", "9876500018"].join(T);
    const decision = decide(previewOf(garbled), SENT);
    expect(decision.kind).toBe("check");
    expect(decision.kind === "check" && decision.reason).toMatch(/Could not recognise the Serial Number/);
  });

  it("is for a person when its customer is missing", () => {
    const decision = decide({ ...previewOf(FULL_VIEW), errors: ["Customer Name is missing."] }, SENT);
    expect(decision).toEqual({ kind: "check", reason: "Customer Name is missing." });
  });

  it("is decided once when a message gives it twice", () => {
    const [first, second] = parseAcerCallsText(`${FULL_VIEW}\n${FULL_VIEW}`).calls;
    const preview = (call: typeof first) => ({ ...previewOf(FULL_VIEW), ...call! });
    expect(decide(preview(first), SENT)).toEqual({ kind: "add" });
    expect(decide(preview(second), SENT)).toEqual({ kind: "skip" });
  });
});

describe("a case OpenCall has", () => {
  const onFile = (closedAt: string | null, deletedAt: string | null = null) => ({
    existing: { createdAt: "2026-12-20T05:00:00Z", closedAt, deletedAt },
  });

  it("changes nothing while it is open, however its line reads", () => {
    const decision = decide(
      { ...previewOf(FULL_VIEW, onFile(null)), errors: ["Customer Name is missing."] },
      SENT,
    );
    expect(decision).toEqual({ kind: "none", outcome: "open" });
  });

  it("changes nothing when it was closed or deleted after it was posted", () => {
    expect(decide(previewOf(FULL_VIEW, onFile("2026-12-22T09:00:00Z")), SENT)).toEqual({
      kind: "none",
      outcome: "old",
    });
    expect(
      decide(previewOf(FULL_VIEW, onFile(null, "2026-12-22T09:00:00Z")), SENT),
    ).toEqual({ kind: "none", outcome: "old" });
  });

  it("is never reopened by itself when it is posted again after it was closed", () => {
    expect(decide(previewOf(FULL_VIEW, onFile("2026-12-21T12:00:00Z")), SENT)).toEqual({
      kind: "check",
      reason: "Closed on 21 Dec 2026, then posted again.",
    });
  });

  it("is never added back by itself when it is posted again after it was deleted", () => {
    expect(
      decide(previewOf(FULL_VIEW, onFile("2026-12-20T12:00:00Z", "2026-12-21T12:00:00Z")), SENT),
    ).toEqual({ kind: "check", reason: "Deleted in OpenCall on 21 Dec 2026, then posted again." });
  });
});

describe("what the parser makes of the group's lines", () => {
  it("reads the short view's columns, the 91 taken off the number", () => {
    expect(previewOf(SHORT_VIEW)).toMatchObject({
      caseId: "1931804C",
      model: "Veriton M4670G",
      serialNumber: "UD33LSI00344106ADA0700",
      issueDescription: "CANT POWER ON SYSTEM",
      warrantyStatus: "In Warranty",
      pincode: "631502",
      primaryContact: "9876500018",
      errors: [],
    });
  });

  it("skips the lines around the calls in a message", () => {
    const parsed = parseAcerCallsText(`KANCHIPURAM\nNEW CALL @919876543210\n${FULL_VIEW}\nPlease attend today`);
    expect(parsed.calls.map(({ caseId }) => caseId)).toEqual(["1963885C"]);
    expect(parsed.ignoredLines).toHaveLength(3);
  });
});

/** FULL_VIEW with some of its cells changed: 1 customer, 9 address, 10 pincode. */
const fullViewWith = (cells: Record<number, string>) =>
  FULL_VIEW.split(T)
    .map((cell, index) => cells[index] ?? cell)
    .join(T);

describe("a branch picked from a district's name", () => {
  it("is for a person when the customer name and address name two branches", () => {
    // brandCallService tries Chennai before Vellore, so the road's name picked Chennai.
    const line = fullViewWith({
      1: "33040100101 VELLORE GHSS, PALLIKONDA HITECH L",
      9: "GHSS PALLIKONDA, CHENNAI-BANGALORE HIGHWAY, VELLORE 635809",
      10: "635809",
    });
    expect(decide(previewOf(line, { regionCode: "ASPS01461" }), SENT)).toEqual({
      kind: "check",
      reason: "The customer name and address name more than one branch (Chennai, Vellore): pick the branch.",
    });
  });

  it("is for a person when the pincode is in another branch's district", () => {
    const line = fullViewWith({
      1: "SRI KANCHI VIDYALAYA, NUNGAMBAKKAM",
      9: "12 LAKE ROAD, NUNGAMBAKKAM 600034",
      10: "600034",
    });
    expect(decide(previewOf(line), SENT, { pincodeDistrict: "Chennai", kmToBranch: 62 })).toEqual({
      kind: "check",
      reason: "The address names Kanchipuram, but pincode 600034 is in Chennai district (Chennai): pick the branch.",
    });
  });

  it("is for a person when that branch's office is far from the pincode", () => {
    const line = fullViewWith({
      1: "33240100101 GHS KRISHNAGIRI HITECH L",
      9: "GHS, SALEM MAIN ROAD, KRISHNAGIRI 635001",
      10: "635001",
    });
    // Krishnagiri names no branch, so only the distance shows the doubt.
    const preview = previewOf(line, { regionCode: "ASPS01465" });
    expect(decide(preview, SENT, { pincodeDistrict: "Krishnagiri", kmToBranch: 112.4 })).toEqual({
      kind: "check",
      reason: "The address names Salem, but that office is ~112 km from pincode 635001: pick the branch.",
    });
  });

  it("is added when the pincode agrees and the office is near, or nothing more is known", () => {
    expect(decide(previewOf(SHORT_VIEW), SENT, { pincodeDistrict: "Kancheepuram", kmToBranch: 18 })).toEqual({ kind: "add" });
    // A district that names no branch, as Chengalpattu, is no doubt by itself.
    expect(decide(previewOf(SHORT_VIEW), SENT, { pincodeDistrict: "Chengalpattu", kmToBranch: 30 })).toEqual({ kind: "add" });
    expect(decide(previewOf(SHORT_VIEW), SENT, { pincodeDistrict: null, kmToBranch: null })).toEqual({ kind: "add" });
  });

  it("is not looked at again when the branch came from the pincode", () => {
    const fromPincode = { regionCode: "ASPS01463", regionReason: "Pincode 631601 is in Vellore district" };
    expect(decide(previewOf(FULL_VIEW, fromPincode), SENT, { pincodeDistrict: "Vellore", kmToBranch: 300 })).toEqual({ kind: "add" });
  });
});

describe("a line whose columns may be shifted", () => {
  it("is for a person when a column more stands in front of the case", () => {
    const shifted = previewOf(`1${T}${SHORT_VIEW}`);
    expect(shifted.caseId).toBe("1");
    expect(decide(shifted, SENT)).toEqual({
      kind: "check",
      reason: 'Case ID "1" does not look like an Acer case number (like 1931804C): the columns may be shifted.',
    });
  });

  it("reaches a person even when an old call has that id", () => {
    const onFile = { existing: { createdAt: "2026-12-20T05:00:00Z", closedAt: null, deletedAt: null } };
    expect(decide(previewOf(`1${T}${SHORT_VIEW}`, onFile), SENT).kind).toBe("check");
  });

  it("is for a person when a date stands in front", () => {
    const decision = decide(previewOf(`22-12-2026${T}${SHORT_VIEW}`), SENT);
    expect(decision).toMatchObject({ kind: "check" });
    expect(decision.kind === "check" && decision.reason).toMatch(/^Case ID "22-12-2026" does not look like/);
  });

  it("is for a person when the customer name starts with a case number", () => {
    const call = { ...previewOf(FULL_VIEW), customerName: "1963885C KANCHEEPURAM PUMS" };
    expect(decide(call, SENT)).toEqual({
      kind: "check",
      reason: 'The Customer Name starts with a case number ("1963885C KANCHEEPURAM PUMS"): the columns may be shifted.',
    });
  });

  it("takes a school's number before its name for a name, not a case", () => {
    // "33030102801 KANCHEEPURAM …": eleven digits and no letter after them.
    expect(decide(previewOf(SHORT_VIEW), SENT)).toEqual({ kind: "add" });
  });
});

describe("a case read more than a day after it was posted", () => {
  const hoursLater = (hours: number) => new Date(SENT.getTime() + hours * 60 * 60 * 1000);

  it("waits for a person instead of going on today's report", () => {
    expect(decide(previewOf(FULL_VIEW), SENT, { now: hoursLater(25) })).toEqual({
      kind: "check",
      reason: "Posted on 22 Dec 2026 at 12:00, more than a day before OpenCall read it: check that it is still needed.",
    });
  });

  it("is still added within the day", () => {
    expect(decide(previewOf(FULL_VIEW), SENT, { now: hoursLater(23) })).toEqual({ kind: "add" });
  });

  it("changes nothing for a case OpenCall has, however old", () => {
    const open = { existing: { createdAt: "2026-12-20T05:00:00Z", closedAt: null, deletedAt: null } };
    expect(decide(previewOf(FULL_VIEW, open), SENT, { now: hoursLater(72) })).toEqual({ kind: "none", outcome: "open" });
  });
});
