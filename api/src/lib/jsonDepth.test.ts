import { describe, expect, it } from "bun:test";
import { exceedsJsonDepth, MAX_JSON_DEPTH } from "./jsonDepth";

const nested = (n: number) => "[".repeat(n) + "]".repeat(n);

describe("exceedsJsonDepth", () => {
  it("accepts flat and normally nested bodies", () => {
    expect(exceedsJsonDepth('{"name":"x","tags":["a","b"],"o":{"p":{"q":1}}}')).toBe(false);
    expect(exceedsJsonDepth(nested(MAX_JSON_DEPTH))).toBe(false);
  });

  it("rejects bodies nested one level past the limit", () => {
    expect(exceedsJsonDepth(nested(MAX_JSON_DEPTH + 1))).toBe(true);
  });

  it("rejects 10 000 levels quickly", () => {
    expect(exceedsJsonDepth(`{"notes":${nested(10_000)}}`)).toBe(true);
  });

  it("ignores brackets inside strings, including escaped quotes", () => {
    const s = JSON.stringify({ notes: "[".repeat(500) + '\\"' + "{".repeat(500) });
    expect(exceedsJsonDepth(s)).toBe(false);
  });

  it("counts objects and arrays alike", () => {
    expect(exceedsJsonDepth('{"a":'.repeat(40) + "1" + "}".repeat(40))).toBe(true);
  });
});
