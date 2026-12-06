import { describe, expect, it } from "bun:test";
import { isHttpsUrl, safeCallbackUrl } from "./safeCallbackUrl";

describe("safeCallbackUrl", () => {
  it("keeps same-app paths", () => {
    expect(safeCallbackUrl("/tasks")).toBe("/tasks");
    expect(safeCallbackUrl("/settings/users?tab=1")).toBe("/settings/users?tab=1");
  });

  it("rejects open redirects", () => {
    expect(safeCallbackUrl("//evil.example")).toBe("/dashboard");
    expect(safeCallbackUrl("https://evil.example")).toBe("/dashboard");
    expect(safeCallbackUrl("javascript:alert(1)")).toBe("/dashboard");
    expect(safeCallbackUrl(null)).toBe("/dashboard");
  });

  it("rejects control characters that URL parsing strips", () => {
    for (const raw of [
      "/\t/evil.com",
      "/\n/evil.com",
      "/\r/evil.com",
      "/\u0000x",
      "/a\u007fb",
      "/\t\t/evil.com",
    ]) {
      expect(safeCallbackUrl(raw)).toBe("/dashboard");
    }
  });

  it("rejects anything that resolves to another origin", () => {
    expect(safeCallbackUrl("/\\evil.com")).toBe("/dashboard");
    expect(safeCallbackUrl("/http://evil.com")).toBe("/dashboard");
  });

  it("keeps percent-encoded slashes on the same origin", () => {
    expect(safeCallbackUrl("/%2F%2Fevil.com")).toBe("/%2F%2Fevil.com");
    expect(safeCallbackUrl("/%2f%5cevil.com")).toBe("/%2f%5cevil.com");
    expect(safeCallbackUrl("/%09/evil.com")).toBe("/%09/evil.com");
    for (const raw of ["/%2F%2Fevil.com", "/%2f%5cevil.com", "/%09/evil.com"]) {
      expect(new URL(safeCallbackUrl(raw), "http://app.test").origin).toBe("http://app.test");
    }
  });

  it("rejects /login callback loops", () => {
    expect(safeCallbackUrl("/login")).toBe("/dashboard");
    expect(safeCallbackUrl("/login?next=/tasks")).toBe("/dashboard");
    expect(safeCallbackUrl("/login#x")).toBe("/dashboard");
    expect(safeCallbackUrl("/./login")).toBe("/dashboard");
  });
});

describe("isHttpsUrl", () => {
  it("allows only https URLs", () => {
    expect(isHttpsUrl("https://img.shields.io/badge/a-b-blue")).toBe(true);
    expect(isHttpsUrl("http://example.com")).toBe(false);
    expect(isHttpsUrl("javascript:alert(1)")).toBe(false);
  });
});
