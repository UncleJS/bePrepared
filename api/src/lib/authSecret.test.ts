import { describe, expect, it } from "bun:test";
import { assertAcceptableAuthSecret, resolveApiAuthSecret } from "./authSecret";

const STRONG = "a".repeat(32);

describe("assertAcceptableAuthSecret", () => {
  it("rejects a missing secret", () => {
    expect(() => assertAcceptableAuthSecret(undefined, "production")).toThrow(/not set/);
  });

  it("rejects short secrets and placeholders outside test", () => {
    expect(() => assertAcceptableAuthSecret("short-secret", "production")).toThrow(/32/);
    expect(() => assertAcceptableAuthSecret("replace-with-a-random-secret", "development")).toThrow(
      /placeholder/
    );
    expect(() => assertAcceptableAuthSecret("e2e-auth-secret", "production")).toThrow(
      /placeholder/
    );
    expect(() => assertAcceptableAuthSecret(STRONG, "production")).not.toThrow();
  });

  it("allows the e2e secret when NODE_ENV is test", () => {
    expect(() => assertAcceptableAuthSecret("e2e-auth-secret", "test")).not.toThrow();
  });
});

describe("resolveApiAuthSecret", () => {
  it("prefers API_AUTH_SECRET when set", () => {
    expect(resolveApiAuthSecret({ API_AUTH_SECRET: "api", AUTH_SECRET: "auth" })).toBe("api");
  });

  it("falls back to AUTH_SECRET when API_AUTH_SECRET is empty or blank", () => {
    expect(resolveApiAuthSecret({ API_AUTH_SECRET: "", AUTH_SECRET: "auth" })).toBe("auth");
    expect(resolveApiAuthSecret({ API_AUTH_SECRET: "  ", AUTH_SECRET: "auth" })).toBe("auth");
    expect(resolveApiAuthSecret({ AUTH_SECRET: "auth" })).toBe("auth");
  });

  it("returns undefined when neither is set", () => {
    expect(resolveApiAuthSecret({ API_AUTH_SECRET: "", AUTH_SECRET: "" })).toBeUndefined();
  });
});
