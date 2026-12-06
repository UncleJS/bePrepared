/**
 * Adversarial cases for frontend helpers (opt-in: ADV=1). Run them in a zone
 * east of UTC as well, where the date bugs showed:
 *
 *   podman exec -e ADV=1 -e TZ=Pacific/Auckland beprepared-dev \
 *     bun test --cwd /app/frontend src/lib/adversarial.test.js
 */
import { describe, expect, it } from "bun:test";
import { env } from "bun";
import { safeCallbackUrl } from "./safeCallbackUrl";
import { daysUntil, fmtDate } from "./api";

const ORIGIN = "http://localhost:10092";

describe.skipIf(env.ADV !== "1")("adversarial: frontend helpers", () => {
  it("callback URLs never resolve to another origin (tab/newline are stripped by URL parsing)", () => {
    for (const raw of [
      "/\t/example.com",
      "/\n/example.com",
      "/\r/example.com",
      "/%2F%2Fexample.com",
    ]) {
      const out = safeCallbackUrl(raw);
      expect({ raw, origin: new URL(out, ORIGIN).origin }).toEqual({ raw, origin: ORIGIN });
    }
  });

  it("calendar dates (stored as 00:00Z) show the same day in every time zone", () => {
    // Alert dueAtUTC and DATE columns are calendar dates at midnight UTC;
    // converting them to local time would show the day before west of UTC.
    expect(fmtDate("2026-12-07T00:00:00.000Z")).toBe("2026-12-07");
  });

  it("an item expiring today shows 0 days left in every time zone", () => {
    // Pin "now" to 2026-12-07 09:00 Auckland (= 2026-12-06T20:00Z): the local
    // date is a day ahead of the UTC date, which is where the bug shows.
    const realNow = Date.now;
    Date.now = () => Date.parse("2026-12-06T20:00:00.000Z");
    try {
      const now = new Date(Date.now());
      const pad = (n) => String(n).padStart(2, "0");
      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      expect(daysUntil(today) + 0).toBe(0);
    } finally {
      Date.now = realNow;
    }
  });
});
