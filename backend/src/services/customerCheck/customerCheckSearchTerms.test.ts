import { describe, expect, it } from "vitest";
import {
  likeContains,
  parseCustomerCheckSearch,
  ticketSpellings,
} from "./customerCheckSearchTerms.js";

const parse = (text: unknown) => {
  const terms = parseCustomerCheckSearch(text);
  if (!terms) {
    throw new Error("expected something to search for");
  }
  return terms;
};

describe("parseCustomerCheckSearch", () => {
  it.each(["", "  ", "ab", "--- --", "1 2", undefined, null])("finds nothing to search in %j", (text) => {
    expect(parseCustomerCheckSearch(text)).toBeNull();
  });

  it.each(["WO-035252057", "wo 035252057", "  Wo035252057 "])("reads %j as the same WO", (text) => {
    expect(parse(text)).toMatchObject({ idKey: "WO035252057", phoneDigits: null });
  });

  it("reads ten digits as a phone number and as an id, because it may be either", () => {
    expect(parse("9876543210")).toMatchObject({
      idKey: "9876543210",
      phoneDigits: "9876543210",
      nameWords: [],
      email: null,
    });
  });

  it.each(["+91 98765 43210", "098765-43210", "(+91) 9876543210"])(
    "drops the country code or leading zero of %j",
    (text) => {
      // An opening bracket is not how a phone number starts, so the last one is only an id.
      expect(parse(text).phoneDigits).toBe(text.startsWith("(") ? null : "9876543210");
    },
  );

  it("does not take a short number for a phone number", () => {
    expect(parse("1234").phoneDigits).toBeNull();
    expect(parse("43210").phoneDigits).toBe("43210");
  });

  it("splits a name into words and does not take it for an id", () => {
    expect(parse("  Ravi   KUMAR ")).toMatchObject({
      text: "Ravi KUMAR",
      idKey: null,
      phoneDigits: null,
      nameWords: ["ravi", "kumar"],
      email: null,
    });
  });

  it("reads a name with letters outside A to Z", () => {
    expect(parse("José Ávila").nameWords).toEqual(["josé", "ávila"]);
  });

  it("reads an e-mail address as an e-mail address only", () => {
    expect(parse("Ravi.Kumar@Example.test")).toMatchObject({
      idKey: null,
      nameWords: [],
      email: "ravi.kumar@example.test",
    });
  });

  it("reads a serial number as an id", () => {
    expect(parse("cnd1234xyz").idKey).toBe("CND1234XYZ");
  });

  it("does not search ids for so few characters that half the report would match", () => {
    expect(parse("123").idKey).toBeNull();
  });
});

describe("likeContains", () => {
  it("takes the characters LIKE treats as wildcards literally", () => {
    expect(likeContains("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
});

describe("ticketSpellings", () => {
  it.each(["WO-035252057", "wo 035252057", "035252057"])("finds the stored WO for %j", (text) => {
    expect(ticketSpellings(parse(text))).toContain("WO-035252057");
  });

  it.each(["1877563C", "acer-1877563c"])("finds the stored Acer ticket for %j", (text) => {
    expect(ticketSpellings(parse(text))).toContain("ACER-1877563C");
  });

  it("does not invent a WO out of a name", () => {
    expect(ticketSpellings(parse("Ravi"))).toEqual(["RAVI"]);
  });
});
