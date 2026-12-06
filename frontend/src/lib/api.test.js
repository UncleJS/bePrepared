import { afterEach, describe, expect, it } from "bun:test";
import { daysUntil, fmtDate, fmtTs, resolveClientHouseholdId } from "./api";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalDateNow = Date.now;

afterEach(() => {
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }

  if (originalDocument === undefined) {
    delete globalThis.document;
  } else {
    globalThis.document = originalDocument;
  }

  Date.now = originalDateNow;
});

function setClientCookie(cookie) {
  globalThis.window = {};
  globalThis.document = { cookie };
}

function expectedLocalTimestamp(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

describe("frontend api utils", () => {
  it("prefers active-household cookie for admins", () => {
    setClientCookie("bp_active_household_id=admin-household");
    const resolved = resolveClientHouseholdId({ householdId: "default-household", isAdmin: true });
    expect(resolved).toBe("admin-household");
  });

  it("falls back to session household for non-admins", () => {
    setClientCookie("bp_active_household_id=ignored-for-non-admin");
    const resolved = resolveClientHouseholdId({ householdId: "default-household", isAdmin: false });
    expect(resolved).toBe("default-household");
  });

  it("formats timestamps consistently", () => {
    const iso = "2026-03-05T14:30:12.000Z";
    expect(fmtTs(iso)).toBe(expectedLocalTimestamp(iso));
    expect(fmtTs(null)).toBe("—");
  });

  it("formats date strings safely", () => {
    expect(fmtDate("2026-03-05T14:30:12.000Z")).toBe("2026-03-05");
    expect(fmtDate(undefined)).toBe("—");
  });

  it("computes daysUntil with positive and overdue values", () => {
    // Local noon on 2026-03-05, whatever TZ the test runs in.
    const now = new Date(2026, 2, 5, 12, 0, 0).getTime();
    Date.now = () => now;

    expect(daysUntil("2026-03-06T00:00:00.000Z")).toBe(1);
    expect(daysUntil("2026-03-04T00:00:00.000Z")).toBe(-1);
    expect(daysUntil("2026-03-05")).toBe(0);
    expect(daysUntil(null)).toBeNull();
    expect(daysUntil("2026-02-30")).toBeNull();
  });

  it("says 0 days on the due date itself, early and late in the local day", () => {
    for (const hour of [0, 1, 11, 23]) {
      const now = new Date(2026, 11, 7, hour, 30, 0).getTime();
      Date.now = () => now;
      expect(daysUntil("2026-12-07T00:00:00.000Z")).toBe(0);
      expect(daysUntil("2026-12-08")).toBe(1);
      expect(daysUntil("2026-12-06")).toBe(-1);
    }
  });

  it("counts across a DST change as whole days", () => {
    Date.now = () => new Date(2026, 2, 1, 12, 0, 0).getTime();
    expect(daysUntil("2026-04-01")).toBe(31);
  });
});
