import { ASP_CODE_REGION_MAP } from "@opencall/shared";
import type { AcerCallPreview } from "../brandCalls/brandCallService.js";

/**
 * What becomes of a case posted in the Acer WhatsApp group, decided from the call as
 * "+ Add Acer calls" reads its line (previewAcerPaste) and from when it was posted. Asked for on
 * 22 Dec 2026: a new case is added by itself, its branch picked from its district or pincode;
 * what cannot be added for sure is left for a person to check; nothing is reopened by itself.
 * No person looks at a case before it is added, as one does on the paste's preview, so a doubt
 * sends it to a person: adding a case wrongly is worse than asking.
 */
export type AcerCaseDecision =
  /** A new case, read for sure, its branch known: add it. */
  | { kind: "add" }
  /** Nothing to do. open: it is an open call already; old: it was closed or deleted after. */
  | { kind: "none"; outcome: "open" | "old" }
  /** For a person, and why. */
  | { kind: "check"; reason: string }
  /** The same case again further down the message: the first line of it decides. */
  | { kind: "skip" };

/** What the job knows besides the line, to be sure of a case. */
export interface AcerCaseFacts {
  /** When the case is decided. Default: now. */
  now?: Date;
  /** The district of the case's pincode, when it is known. */
  pincodeDistrict?: string | null;
  /** How far the picked branch's office is from the pincode, when both places are known. */
  kmToBranch?: number | null;
}

/** A branch suggested as the nearest office to the pincode is taken up to so far away. */
export const NEAREST_BRANCH_KM = 100;

/** A case read later than this after it was posted (the reader was away) waits for a person. */
export const ADD_WITHIN_MS = 24 * 60 * 60 * 1000;

/** The parser's warnings that say a line may have been read into the wrong columns. */
const MISREAD = /out of line|could not recognise|no 6-digit pincode/i;

const SAME_CASE_AGAIN = /is already on line \d+ of this paste/;

/** Acer's case numbers: every one seen so far is 7 digits and a C, like 1931804C. */
const ACER_CASE_ID = /^\d{6,10}[A-Z]$/;
/** The same, at the start of a cell. */
const STARTS_WITH_CASE_ID = /^\d{6,10}[A-Z](?![A-Z0-9])/;

/**
 * The districts that name a branch, exactly as brandCallService.ts picks a branch from them
 * (REGION_KEYWORDS there, which is not exported and is kept as it is). Keep the two the same.
 */
const BRANCH_DISTRICTS: readonly [RegExp, string][] = [
  [/\bKANCH(?:EE|I)PURAM\b|\bKANCHI\b/, "ASPS01489"],
  [/\bCHENNAI\b/, "ASPS01461"],
  [/\bVELLORE\b/, "ASPS01463"],
  [/\bSALEM\b/, "ASPS01465"],
  [/\bHOSUR\b/, "ASPS01511"],
];

export function decideAcerCase(
  call: AcerCallPreview,
  sentAt: Date,
  facts: AcerCaseFacts = {},
): AcerCaseDecision {
  if (call.errors.some((error) => SAME_CASE_AGAIN.test(error))) {
    return { kind: "skip" };
  }

  // A line with a column more in front (a serial number, a date) is read with that cell as the
  // case: before it is taken for an old call or added, a person sees it.
  if (!ACER_CASE_ID.test(call.caseId)) {
    return {
      kind: "check",
      reason: `Case ID "${call.caseId}" does not look like an Acer case number (like 1931804C): the columns may be shifted.`,
    };
  }
  if (STARTS_WITH_CASE_ID.test(call.customerName.trim().toUpperCase())) {
    return {
      kind: "check",
      reason: `The Customer Name starts with a case number ("${call.customerName}"): the columns may be shifted.`,
    };
  }

  const { existing } = call;
  if (existing) {
    const endedAt = existing.deletedAt ?? existing.closedAt;
    if (!endedAt) {
      return { kind: "none", outcome: "open" };
    }
    if (sentAt.getTime() <= new Date(endedAt).getTime()) {
      return { kind: "none", outcome: "old" };
    }
    return {
      kind: "check",
      reason: existing.deletedAt
        ? `Deleted in OpenCall on ${dayOf(existing.deletedAt)}, then posted again.`
        : `Closed on ${dayOf(endedAt)}, then posted again.`,
    };
  }

  if (call.errors.length > 0) {
    return { kind: "check", reason: call.errors.join(" ") };
  }
  const misread = call.warnings.find((warning) => MISREAD.test(warning));
  if (misread) {
    return { kind: "check", reason: misread };
  }
  if (!call.regionCode) {
    return { kind: "check", reason: "No branch could be picked from its address or pincode." };
  }
  if (/^nearest branch/i.test(call.regionReason)) {
    const km = Number(/\(~(\d+) km\)/.exec(call.regionReason)?.[1] ?? Number.NaN);
    if (!(km <= NEAREST_BRANCH_KM)) {
      return {
        kind: "check",
        reason: Number.isNaN(km)
          ? `The branch is not sure: ${call.regionReason}.`
          : `No branch within ${NEAREST_BRANCH_KM} km of pincode ${call.pincode} (the nearest is ~${km} km).`,
      };
    }
  }
  if (/^district named/i.test(call.regionReason)) {
    const doubt = districtDoubt(call, facts);
    if (doubt) {
      return { kind: "check", reason: doubt };
    }
  }

  const now = facts.now ?? new Date();
  if (now.getTime() - sentAt.getTime() > ADD_WITHIN_MS) {
    return {
      kind: "check",
      reason: `Posted on ${dayOf(sentAt.toISOString())} at ${timeOf(sentAt)}, more than a day before OpenCall read it: check that it is still needed.`,
    };
  }
  return { kind: "add" };
}

/**
 * Why a branch picked from a district's name in the customer name or address is not sure, or
 * "" when it is. The first district found is taken there, so a road or a shop named after
 * another town ("CHENNAI-BANGALORE HIGHWAY, VELLORE") can pick the wrong branch.
 */
function districtDoubt(call: AcerCallPreview, facts: AcerCaseFacts): string {
  const picked = branchName(call.regionCode);
  const named = branchesNamedIn(`${call.customerName} ${call.fullAddress}`);
  if (named.length > 1) {
    return `The customer name and address name more than one branch (${named.map(branchName).join(", ")}): pick the branch.`;
  }
  const district = facts.pincodeDistrict?.trim() ?? "";
  const fromPincode = district ? branchesNamedIn(district)[0] : undefined;
  if (fromPincode && fromPincode !== call.regionCode) {
    return `The address names ${picked}, but pincode ${call.pincode} is in ${district} district (${branchName(fromPincode)}): pick the branch.`;
  }
  const km = facts.kmToBranch;
  if (typeof km === "number" && Number.isFinite(km) && km > NEAREST_BRANCH_KM) {
    return `The address names ${picked}, but that office is ~${Math.round(km)} km from pincode ${call.pincode}: pick the branch.`;
  }
  return "";
}

/** The branches a text names by their districts, each once, in the order they are tried. */
export function branchesNamedIn(text: string): string[] {
  const upper = text.toUpperCase();
  return [
    ...new Set(BRANCH_DISTRICTS.filter(([pattern]) => pattern.test(upper)).map(([, code]) => code)),
  ];
}

/** "Kanchipuram" for ASPS01489. */
function branchName(code: string): string {
  const name = ASP_CODE_REGION_MAP[code] ?? code;
  return name.charAt(0) + name.slice(1).toLowerCase();
}

/** "22 Dec 2026", as the office reads a date. */
function dayOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      });
}

/** "12:00", in India. */
function timeOf(date: Date): string {
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}
