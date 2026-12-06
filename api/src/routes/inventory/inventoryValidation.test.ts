import { describe, expect, it, mock } from "bun:test";

mock.module("../../lib/routeAuth", () => ({
  requireAuth: () => ({ sub: "user-1", isAdmin: false, householdId: "household-1" }),
  requireAdmin: () => ({ sub: "user-1", isAdmin: true }),
  requireHouseholdScope: () => ({ sub: "user-1", isAdmin: false, householdId: "household-1" }),
}));
mock.module("../../db/client", () => ({ db: {} }));

const { lotDateOrderError } = await import("./index");

describe("lotDateOrderError", () => {
  const d = (s: string) => new Date(s);

  it("rejects expiresAt before acquiredAt", () => {
    expect(lotDateOrderError(d("2026-03-02T00:00:00Z"), d("2026-03-01T00:00:00Z"))).toBe(
      "expiresAt must not be before acquiredAt"
    );
  });

  it("allows the same UTC day and later, whatever the time of day", () => {
    expect(lotDateOrderError(d("2026-03-01T15:00:00Z"), d("2026-03-01T00:00:00Z"))).toBeNull();
    expect(lotDateOrderError(d("2026-03-01T00:00:00Z"), d("2027-03-01T00:00:00Z"))).toBeNull();
  });

  it("skips the check when either date is missing", () => {
    expect(lotDateOrderError(null, d("2026-03-01T00:00:00Z"))).toBeNull();
    expect(lotDateOrderError(d("2026-03-01T00:00:00Z"), undefined)).toBeNull();
  });
});
