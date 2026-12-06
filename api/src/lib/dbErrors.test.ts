import { describe, expect, it } from "bun:test";
import { isDbUnavailable, withDeadline } from "./dbErrors";

describe("isDbUnavailable", () => {
  it("recognises connection and timeout errors", () => {
    for (const code of [
      "ECONNREFUSED",
      "PROTOCOL_SEQUENCE_TIMEOUT",
      "PROTOCOL_CONNECTION_LOST",
      "ETIMEDOUT",
    ]) {
      expect(isDbUnavailable(Object.assign(new Error("x"), { code }))).toBe(true);
    }
  });

  it("looks through error causes", () => {
    const inner = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
    expect(isDbUnavailable(new Error("query failed", { cause: inner }))).toBe(true);
  });

  it("recognises queries on a closed connection", () => {
    expect(
      isDbUnavailable(new Error("Can't add new command when connection is in closed state"))
    ).toBe(true);
  });

  it("does not treat query errors as an outage", () => {
    expect(isDbUnavailable(Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" }))).toBe(false);
    expect(
      isDbUnavailable(Object.assign(new Error("range"), { code: "ER_WARN_DATA_OUT_OF_RANGE" }))
    ).toBe(false);
    expect(isDbUnavailable(new RangeError("Maximum call stack size exceeded"))).toBe(false);
    expect(isDbUnavailable(null)).toBe(false);
    expect(isDbUnavailable("ECONNREFUSED")).toBe(false);
  });
});

describe("withDeadline", () => {
  it("passes through a fast result", async () => {
    expect(await withDeadline(Promise.resolve(7), 100)).toBe(7);
  });

  it("rejects a hung promise with an ETIMEDOUT error", async () => {
    const err = (await withDeadline(new Promise(() => {}), 20, "probe").catch((e) => e)) as {
      code?: string;
    };
    expect(err.code).toBe("ETIMEDOUT");
    expect(isDbUnavailable(err)).toBe(true);
  });
});
