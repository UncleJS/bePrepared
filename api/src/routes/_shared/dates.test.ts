// Run in a zone west of UTC with DST, so local-day math would fail here.
process.env.TZ = "America/New_York";

import { describe, expect, it } from "bun:test";
import { addUTCDays, assertDateInRange, optionalISODate, parseISODate } from "./dates";

// Run under a non-UTC zone (e.g. TZ=America/New_York): results must not change.
describe("addUTCDays", () => {
  it("adds whole UTC days from a date-only value", () => {
    const d = parseISODate("2026-03-20", "d");
    expect(addUTCDays(d, 30).toISOString()).toBe("2026-04-19T00:00:00.000Z");
  });

  it("is not shifted by a local DST change inside the range", () => {
    // 2026-03-08 is the US spring-forward day.
    const d = parseISODate("2026-03-01", "d");
    expect(addUTCDays(d, 30).toISOString().slice(0, 10)).toBe("2026-03-31");
    const f = parseISODate("2026-10-25", "d"); // US fall-back is 2026-11-01
    expect(addUTCDays(f, 10).toISOString().slice(0, 10)).toBe("2026-11-04");
  });

  it("does not mutate its input", () => {
    const d = parseISODate("2026-12-31", "d");
    expect(addUTCDays(d, 1).toISOString().slice(0, 10)).toBe("2027-01-01");
    expect(d.toISOString().slice(0, 10)).toBe("2026-12-31");
  });
});

describe("parseISODate", () => {
  it("rejects impossible calendar dates instead of rolling them over", () => {
    for (const value of [
      "2026-02-29",
      "2026-02-30",
      "2026-04-31",
      "2026-13-01",
      "2026-00-10",
      "2026-01-00",
      "2026-01-32",
    ]) {
      expect(() => parseISODate(value, "d")).toThrow("d is not a valid date");
    }
  });

  it("rejects impossible times, including T24:00:00Z", () => {
    for (const value of ["2026-03-01T24:00:00Z", "2026-03-01T23:60:00Z", "2026-03-01T23:59:60Z"]) {
      expect(() => parseISODate(value, "t", "timestamp")).toThrow("t is not a valid date");
    }
  });

  it("accepts a real leap day", () => {
    expect(parseISODate("2028-02-29", "d").toISOString()).toBe("2028-02-29T00:00:00.000Z");
    expect(parseISODate("2028-02-29T23:59:59Z", "t", "timestamp").toISOString()).toBe(
      "2028-02-29T23:59:59.000Z"
    );
    expect(parseISODate("2000-02-29", "d").toISOString().slice(0, 10)).toBe("2000-02-29");
    expect(() => parseISODate("2100-02-29", "d")).toThrow();
  });

  it("rejects malformed and empty input", () => {
    for (const value of ["", " ", "2026-3-1", "2026-03-01T10:00:00", "2026-03-01T10:00Z", "x"]) {
      expect(() => parseISODate(value, "d")).toThrow("d must be ISO-8601 format");
    }
  });

  it("limits DATE fields to 1900-01-01 .. 2199-12-31", () => {
    expect(() => parseISODate("0000-01-01", "d")).toThrow("between 1900-01-01 and 2199-12-31");
    expect(() => parseISODate("1000-01-01", "d")).toThrow("between");
    expect(() => parseISODate("1899-12-31", "d")).toThrow("between");
    expect(() => parseISODate("2200-01-01", "d")).toThrow("between");
    expect(() => parseISODate("9999-12-31", "d")).toThrow("between");
    expect(parseISODate("1900-01-01", "d").toISOString().slice(0, 10)).toBe("1900-01-01");
    expect(parseISODate("2199-12-31", "d").toISOString().slice(0, 10)).toBe("2199-12-31");
  });

  it("limits TIMESTAMP fields to 1970-01-02 .. 2105-12-31", () => {
    expect(() => parseISODate("1970-01-01T00:00:00Z", "t", "timestamp")).toThrow(
      "between 1970-01-02 and 2105-12-31"
    );
    expect(() => parseISODate("1969-12-31", "t", "timestamp")).toThrow("between");
    expect(() => parseISODate("2106-01-01T00:00:00Z", "t", "timestamp")).toThrow("between");
    expect(() => parseISODate("2150-01-01", "t", "timestamp")).toThrow("between");
    expect(parseISODate("1970-01-02T00:00:00Z", "t", "timestamp").getTime()).toBe(86400000);
    expect(parseISODate("2105-12-31T23:59:59Z", "t", "timestamp").toISOString()).toBe(
      "2105-12-31T23:59:59.000Z"
    );
  });

  it("keeps fractional seconds", () => {
    expect(parseISODate("2026-03-01T10:20:30.123Z", "t", "timestamp").toISOString()).toBe(
      "2026-03-01T10:20:30.123Z"
    );
  });
});

describe("optionalISODate", () => {
  it("passes undefined through but treats an empty string as invalid", () => {
    expect(optionalISODate(undefined, "d")).toBeUndefined();
    expect(() => optionalISODate("", "d")).toThrow("d must be ISO-8601 format");
    expect(optionalISODate("2026-05-01", "d")?.toISOString()).toBe("2026-05-01T00:00:00.000Z");
  });
});

describe("assertDateInRange", () => {
  it("rejects computed dates beyond the column range", () => {
    const acquired = parseISODate("2199-12-31", "acquiredAt");
    expect(() =>
      assertDateInRange(addUTCDays(acquired, 36500), "acquiredAt + replaceDays")
    ).toThrow("acquiredAt + replaceDays must be between 1900-01-01 and 2199-12-31");
    const ok = assertDateInRange(addUTCDays(parseISODate("2026-01-01", "d"), 36500), "x");
    expect(ok.toISOString().slice(0, 4)).toBe("2125");
  });

  it("rejects an invalid Date", () => {
    expect(() => assertDateInRange(new Date("nope"), "x")).toThrow();
  });
});
