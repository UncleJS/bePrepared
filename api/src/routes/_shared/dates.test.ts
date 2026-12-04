// Run in a zone west of UTC with DST, so local-day math would fail here.
process.env.TZ = "America/New_York";

import { describe, expect, it } from "bun:test";
import { addUTCDays, parseISODate } from "./dates";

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
