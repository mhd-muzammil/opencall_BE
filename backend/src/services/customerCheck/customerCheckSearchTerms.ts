/**
 * Reads what somebody typed into the Customer Check Status search box.
 *
 * One box takes a WO, a Case ID, a phone number, a name, an e-mail or a serial number, so
 * nobody has to say which it is. The same text can be more than one of them — ten digits
 * may be a phone number or a Case ID — so every reading that fits is searched and the
 * results say which one matched.
 */

export const MIN_SEARCH_LENGTH = 3;
const MAX_SEARCH_LENGTH = 100;

/** Fewer characters than this inside a WO, Case ID or serial matches half the report. */
const MIN_ID_LENGTH = 4;
const MIN_PHONE_DIGITS = 5;
/** An Indian mobile number without its country code or leading zero. */
export const PHONE_LENGTH = 10;

export interface CustomerCheckTerms {
  /** What was typed, trimmed and with single spaces. */
  text: string;
  /**
   * Letters and digits only, upper case: compared with WO, Case ID and serial stripped the
   * same way, so "wo 035252057" finds WO-035252057. Null when it cannot be one of them.
   */
  idKey: string | null;
  /** The number's last ten digits (fewer when fewer were typed). Null when not a phone. */
  phoneDigits: string | null;
  /** Lower-case words; a name matches when it holds every one, in any order. */
  nameWords: string[];
  /** Lower case. Null when the text cannot be part of an e-mail address. */
  email: string | null;
}

/** Null when there is too little to search for. */
export function parseCustomerCheckSearch(raw: unknown): CustomerCheckTerms | null {
  const text = String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, MAX_SEARCH_LENGTH);
  if (text.replace(/[^\p{L}\p{N}]/gu, "").length < MIN_SEARCH_LENGTH) {
    return null;
  }

  const lower = text.toLowerCase();
  const isEmail = lower.includes("@");
  const hasLetter = /\p{L}/u.test(text);

  const idKey = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const digits = text.replace(/\D/g, "");
  const looksLikePhone = /^[+\d][\d\s()./-]*$/.test(text) && digits.length >= MIN_PHONE_DIGITS;

  return {
    text,
    idKey: !isEmail && idKey.length >= MIN_ID_LENGTH && /\d/.test(idKey) ? idKey : null,
    phoneDigits: looksLikePhone ? digits.slice(-PHONE_LENGTH) : null,
    nameWords: hasLetter && !isEmail ? lower.split(" ").filter(Boolean) : [],
    email: hasLetter && !text.includes(" ") && text.length >= MIN_ID_LENGTH ? lower : null,
  };
}

/** `%text%` for LIKE, with the characters LIKE treats as wildcards taken literally. */
export function likeContains(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * The ways a typed id can be written as a stored WO or Acer ticket, for the exact lookup in
 * older reports: "WO035252057", "wo 035252057" and "035252057" are all WO-035252057.
 */
export function ticketSpellings(terms: CustomerCheckTerms): string[] {
  const typed = terms.text.toUpperCase();
  const spellings = new Set<string>([typed]);
  if (terms.idKey) {
    const wo = /^(?:WO)?(\d{6,})$/.exec(terms.idKey);
    if (wo) {
      spellings.add(`WO-${wo[1]}`);
    }
    spellings.add(`ACER-${terms.idKey.replace(/^ACER/, "")}`);
  }
  return [...spellings];
}
