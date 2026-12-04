import { describe, expect, it } from "bun:test";
import {
  addDays,
  addMonths,
  formatPlainDate,
  formatYearMonth,
  isoWeekdayIndex,
  monthGrid,
  parsePlainDate,
} from "./calendarDate";

// Run this file with TZ set to a non-UTC zone (e.g. TZ=America/New_York) to
// prove dates never drift: none of these helpers may depend on the local zone.

describe("parsePlainDate", () => {
  it("parses strict yyyy-MM-dd", () => {
    expect(parsePlainDate("2026-12-04")).toEqual({ year: 2026, month: 12, day: 4 });
  });

  it("rejects impossible or malformed dates", () => {
    expect(parsePlainDate("2026-02-30")).toBeNull();
    expect(parsePlainDate("2026-13-01")).toBeNull();
    expect(parsePlainDate("12/04/2026")).toBeNull();
    expect(parsePlainDate("2026-1-4")).toBeNull();
    expect(parsePlainDate("")).toBeNull();
  });

  it("accepts leap days only in leap years", () => {
    expect(parsePlainDate("2024-02-29")).not.toBeNull();
    expect(parsePlainDate("2026-02-29")).toBeNull();
  });
});

describe("formatting", () => {
  it("round-trips without drift", () => {
    for (const s of ["2026-01-01", "2026-03-08", "2026-11-01", "2026-12-31"]) {
      expect(formatPlainDate(parsePlainDate(s))).toBe(s);
    }
  });

  it("formats month headings as yyyy-MM", () => {
    expect(formatYearMonth(2026, 3)).toBe("2026-03");
  });

  it("never produces locale-style output", () => {
    const out = formatPlainDate({ year: 2026, month: 11, day: 8 });
    expect(out).not.toMatch(/\//);
    expect(out).not.toMatch(/AM|PM/);
  });
});

describe("arithmetic", () => {
  it("crosses month, year and DST boundaries by exact days", () => {
    expect(formatPlainDate(addDays(parsePlainDate("2026-12-31"), 1))).toBe("2027-01-01");
    expect(formatPlainDate(addDays(parsePlainDate("2026-03-08"), 1))).toBe("2026-03-09");
    expect(formatPlainDate(addDays(parsePlainDate("2026-11-01"), -7))).toBe("2026-10-25");
  });

  it("clamps month-end when adding months", () => {
    expect(formatPlainDate(addMonths(parsePlainDate("2026-01-31"), 1))).toBe("2026-02-28");
    expect(formatPlainDate(addMonths(parsePlainDate("2024-01-31"), 1))).toBe("2024-02-29");
    expect(formatPlainDate(addMonths(parsePlainDate("2026-01-15"), -1))).toBe("2025-12-15");
    expect(formatPlainDate(addMonths(parsePlainDate("2026-01-15"), 12))).toBe("2027-01-15");
  });

  it("handles years 0-99 without mapping them to 1900-1999", () => {
    const d = parsePlainDate("0024-05-01");
    expect(d).not.toBeNull();
    expect(formatPlainDate(addDays(d, 1))).toBe("0024-05-02");
    expect(formatPlainDate(monthGrid(24, 5)[1][0]).startsWith("0024-05")).toBe(true);
  });

  it("uses Monday as weekday 0", () => {
    expect(isoWeekdayIndex(parsePlainDate("2026-12-07"))).toBe(0); // Monday
    expect(isoWeekdayIndex(parsePlainDate("2026-12-06"))).toBe(6); // Sunday
  });
});

describe("monthGrid", () => {
  it("builds full Monday-first weeks covering the month", () => {
    const weeks = monthGrid(2026, 2);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks.every((w) => isoWeekdayIndex(w[0]) === 0)).toBe(true);
    const days = weeks.flat().filter((d) => d.month === 2);
    expect(days.length).toBe(28);
    expect(formatPlainDate(weeks[0][0])).toBe("2026-01-26");
  });
});
