import { describe, expect, it } from "bun:test";
import {
  NO_FIELDS_TO_UPDATE,
  containsNulByte,
  slugPatchError,
  decimalFieldsError,
  fitsDecimal,
  hasDefinedValues,
  isValidSlug,
  rejectEmptyPatch,
  rejectNulBytes,
  trimNameFields,
} from "./validation";

describe("rejectEmptyPatch", () => {
  it("returns 400 No fields to update for an empty or all-undefined body", () => {
    for (const body of [{}, { name: undefined }, undefined, null]) {
      const set: { status?: number | string } = {};
      expect(rejectEmptyPatch(body, set)).toEqual({ error: NO_FIELDS_TO_UPDATE });
      expect(set.status).toBe(400);
    }
  });

  it("lets a body with any defined value through, including false, 0 and null", () => {
    for (const body of [{ isActive: false }, { sortOrder: 0 }, { notes: null }, { name: "x" }]) {
      const set: { status?: number | string } = {};
      expect(rejectEmptyPatch(body, set)).toBeNull();
      expect(set.status).toBeUndefined();
    }
    expect(hasDefinedValues({ a: undefined, b: 1 })).toBe(true);
  });
});

describe("isValidSlug", () => {
  it("accepts lower-case words joined by single hyphens", () => {
    for (const slug of ["water", "first-aid", "a1-b2-c3", "72h"]) {
      expect(isValidSlug(slug)).toBe(true);
    }
  });

  it("rejects spaces, path parts, upper case and stray hyphens", () => {
    for (const slug of [
      "",
      "my slug",
      "/../",
      "../etc",
      "Water",
      "-water",
      "water-",
      "wa--ter",
      "wa_ter",
      "wa.ter",
      "x".repeat(101),
    ]) {
      expect(isValidSlug(slug)).toBe(false);
    }
  });
});

describe("trimNameFields", () => {
  it("trims name-like fields so whitespace-only values fail minLength", () => {
    const body: Record<string, unknown> = {
      name: "  Water  ",
      title: "   ",
      slug: " water ",
      categorySlug: "\tgeneral\n",
      notes: "  keep  ",
    };
    trimNameFields({ body });
    expect(body).toEqual({
      name: "Water",
      title: "",
      slug: "water",
      categorySlug: "general",
      notes: "  keep  ",
    });
  });

  it("ignores non-object bodies", () => {
    expect(() => trimNameFields({ body: undefined })).not.toThrow();
    expect(() => trimNameFields({ body: "text" })).not.toThrow();
    expect(() => trimNameFields({ body: [1, 2] })).not.toThrow();
  });
});

describe("NUL byte guard", () => {
  it("finds NUL characters deep in strings and keys", () => {
    expect(containsNulByte("a\u0000b")).toBe(true);
    expect(containsNulByte({ a: { b: ["ok", "x\u0000"] } })).toBe(true);
    expect(containsNulByte({ ["k\u0000"]: 1 })).toBe(true);
    expect(containsNulByte({ a: "ok", b: 1, c: null, d: [true] })).toBe(false);
  });

  it("answers 400 from the hook", () => {
    const set: { status?: number | string } = {};
    expect(rejectNulBytes({ body: { name: "a\u0000" }, set })).toEqual({
      error: "Input must not contain NUL characters",
    });
    expect(set.status).toBe(400);

    const clean: { status?: number | string } = {};
    expect(rejectNulBytes({ body: { name: "a" }, query: {}, params: {}, set: clean })).toBe(
      undefined
    );
    expect(clean.status).toBeUndefined();
  });
});

describe("decimal fields", () => {
  it("accepts values that fit DECIMAL(10,2) exactly", () => {
    for (const v of [0, 0.01, 0.07, 1.5, 12.34, 99999999.99]) {
      expect(fitsDecimal(v, 10, 2)).toBe(true);
    }
  });

  it("rejects extra decimal places and too many integer digits", () => {
    for (const v of [0.000001, 0.001, 1.005, 100000000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(fitsDecimal(v, 10, 2)).toBe(false);
    }
    expect(fitsDecimal(999999.9999, 10, 4)).toBe(true);
    expect(fitsDecimal(1000000, 10, 4)).toBe(false);
    expect(fitsDecimal(0.00001, 10, 4)).toBe(false);
  });

  it("reports the first bad field and skips missing ones", () => {
    expect(
      decimalFieldsError({ targetQty: [0.000001, 10, 2], lowStockThreshold: [undefined, 10, 2] })
    ).toBe("targetQty must have at most 2 decimal places and 8 integer digits");
    expect(decimalFieldsError({ qty: [null, 10, 2], other: [3.5, 10, 2] })).toBeNull();
  });
});

describe("slugPatchError", () => {
  it("lets an unchanged legacy slug through, so old rows stay editable", () => {
    expect(slugPatchError("My_Stuff", "My_Stuff")).toBeNull();
    expect(slugPatchError(undefined, "My_Stuff")).toBeNull();
  });

  it("accepts a valid new slug and rejects an invalid one", () => {
    expect(slugPatchError("water-bottles", "My_Stuff")).toBeNull();
    expect(slugPatchError("Water Bottles", "water-bottles")).not.toBeNull();
    expect(slugPatchError("../x", null)).not.toBeNull();
  });
});
