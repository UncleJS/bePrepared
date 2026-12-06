// Run in a zone west of UTC with DST, so local-day math would fail here.
process.env.TZ = "America/New_York";

import { describe, expect, it } from "bun:test";
import {
  computeAlertSeverity,
  resolveAlertUpsertResult,
  shouldEscalateSeverity,
  type AlertSeverity,
} from "./alertSeverity";

describe("alertSeverity", () => {
  it("keeps the grace window in UTC days across a DST change", () => {
    // Due 2026-03-07, 2-day grace ends 2026-03-09; US spring-forward is 2026-03-08.
    const due = new Date("2026-03-07T00:00:00.000Z");
    expect(computeAlertSeverity(due, new Date("2026-03-09T23:30:00.000Z"), 2)).toBe("due");
    expect(computeAlertSeverity(due, new Date("2026-03-10T00:30:00.000Z"), 2)).toBe("overdue");
  });

  it("computes overdue, due, and upcoming correctly", () => {
    const today = new Date("2026-03-06T10:00:00.000Z");

    expect(computeAlertSeverity(new Date("2026-03-05T00:00:00.000Z"), today)).toBe("overdue");
    expect(computeAlertSeverity(new Date("2026-03-06T00:00:00.000Z"), today)).toBe("due");
    expect(computeAlertSeverity(new Date("2026-03-07T00:00:00.000Z"), today)).toBe("upcoming");
  });

  it("supports a due grace window before escalating to overdue", () => {
    const today = new Date("2026-03-06T10:00:00.000Z");
    const dueAtUTC = new Date("2026-03-05T00:00:00.000Z");

    expect(computeAlertSeverity(dueAtUTC, today, 2)).toBe("due");
    expect(computeAlertSeverity(dueAtUTC, new Date("2026-03-08T10:00:00.000Z"), 2)).toBe("overdue");
  });

  it("escalates severity monotonically", () => {
    expect(shouldEscalateSeverity("upcoming", "due")).toBe(true);
    expect(shouldEscalateSeverity("upcoming", "overdue")).toBe(true);
    expect(shouldEscalateSeverity("due", "overdue")).toBe(true);

    expect(shouldEscalateSeverity("due", "upcoming")).toBe(false);
    expect(shouldEscalateSeverity("overdue", "due")).toBe(false);
    expect(shouldEscalateSeverity("upcoming", "upcoming")).toBe(false);
  });

  it("keeps upsert decisions idempotent across repeated candidate runs", () => {
    const state = new Map<string, AlertSeverity>();
    const key = "house-1:inventory_lot:lot-1";
    const candidates: AlertSeverity[] = ["upcoming", "upcoming", "due", "upcoming", "overdue"];
    const decisions = candidates.map((incoming) => {
      const decision = resolveAlertUpsertResult(state.get(key) ?? null, incoming);
      if (decision === "inserted" || decision === "escalated") {
        state.set(key, incoming);
      }
      return decision;
    });

    expect(decisions).toEqual(["inserted", "unchanged", "escalated", "unchanged", "escalated"]);
    expect(state.get(key)).toBe("overdue");
  });
});
