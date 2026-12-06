import { describe, expect, it } from "bun:test";
import { normalizeUsername } from "./username";

describe("normalizeUsername", () => {
  it("accepts plain names and trims them", () => {
    expect(normalizeUsername("admin")).toEqual({ ok: true, value: "admin" });
    expect(normalizeUsername("  jane.doe_1-x ")).toEqual({ ok: true, value: "jane.doe_1-x" });
    expect(normalizeUsername("adv-mabc123-race").ok).toBe(true);
  });

  it("rejects lookalikes, markup, inner spaces and bad lengths", () => {
    for (const bad of [
      "аdmin", // Cyrillic "а"
      "<img src=x>",
      "ad min",
      "admin​",
      "ab",
      "a".repeat(65),
      "",
      "   ",
    ]) {
      expect(normalizeUsername(bad).ok).toBe(false);
    }
    expect(normalizeUsername("a".repeat(64)).ok).toBe(true);
  });
});
