import { describe, expect, it } from "bun:test";
import {
  AttemptLimiter,
  LoginLimiter,
  normalizeLoginUsername,
  resolveClientIp,
} from "./loginLimiter";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

function limiter(
  c = clock(),
  overrides: Partial<ConstructorParameters<typeof LoginLimiter>[0]> = {}
) {
  return new LoginLimiter({
    windowMs: 60_000,
    pairMax: 5,
    ipMax: 20,
    userMax: 30,
    knownGoodTtlMs: 24 * 60 * 60 * 1000,
    now: c.now,
    ...overrides,
  });
}

describe("AttemptLimiter", () => {
  it("allows max attempts per window, then rejects with a retry-after", () => {
    const c = clock();
    const l = new AttemptLimiter(60_000, c.now);
    for (let i = 0; i < 3; i++) expect(l.reserve([{ key: "k", max: 3 }]).ok).toBe(true);
    const rejected = l.reserve([{ key: "k", max: 3 }]);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.retryAfterMs).toBe(60_000);
  });

  it("opens a fresh window once the old one expires", () => {
    const c = clock();
    const l = new AttemptLimiter(60_000, c.now);
    l.reserve([{ key: "k", max: 1 }]);
    expect(l.reserve([{ key: "k", max: 1 }]).ok).toBe(false);
    c.advance(60_000);
    expect(l.reserve([{ key: "k", max: 1 }]).ok).toBe(true);
  });

  it("counts nothing when any bucket is full", () => {
    const l = new AttemptLimiter(60_000);
    l.reserve([{ key: "full", max: 1 }]);
    expect(
      l.reserve([
        { key: "free", max: 5 },
        { key: "full", max: 1 },
      ]).ok
    ).toBe(false);
    expect(l.count("free")).toBe(0);
  });

  it("reserves synchronously, so a burst can't exceed the limit", async () => {
    const l = new AttemptLimiter(60_000);
    const slowCheck = () => new Promise((r) => setTimeout(r, 5));
    const results = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const r = l.reserve([{ key: "k", max: 5 }]);
        if (!r.ok) return 429;
        await slowCheck();
        return 401;
      })
    );
    expect(results.filter((s) => s === 401)).toHaveLength(5);
    expect(results.filter((s) => s === 429)).toHaveLength(15);
  });

  it("refunds and resets", () => {
    const l = new AttemptLimiter(60_000);
    l.reserve([{ key: "k", max: 5 }]);
    l.reserve([{ key: "k", max: 5 }]);
    l.refund("k");
    expect(l.count("k")).toBe(1);
    l.reset("k");
    expect(l.count("k")).toBe(0);
  });

  it("caps the number of tracked keys", () => {
    const l = new AttemptLimiter(60_000, Date.now, 10);
    for (let i = 0; i < 50; i++) l.reserve([{ key: `k${i}`, max: 5 }]);
    expect(l.size).toBeLessThanOrEqual(10);
  });
});

describe("LoginLimiter", () => {
  it("limits one client to 5 failures per username", () => {
    const l = limiter();
    for (let i = 0; i < 5; i++) expect(l.reserve("1.1.1.1", "alice").ok).toBe(true);
    expect(l.reserve("1.1.1.1", "alice").ok).toBe(false);
  });

  it("does not lock the user out from another client", () => {
    const l = limiter();
    for (let i = 0; i < 6; i++) l.reserve("6.6.6.6", "alice");
    expect(l.reserve("1.1.1.1", "alice").ok).toBe(true);
  });

  it("treats usernames case- and space-insensitively", () => {
    const l = limiter();
    for (let i = 0; i < 5; i++) l.reserve("1.1.1.1", i % 2 ? " Alice " : "alice");
    expect(l.reserve("1.1.1.1", "ALICE").ok).toBe(false);
    expect(normalizeLoginUsername("  Admin ")).toBe("admin");
  });

  it("limits one IP spraying many usernames", () => {
    const l = limiter();
    for (let i = 0; i < 20; i++) expect(l.reserve("6.6.6.6", `user${i}`).ok).toBe(true);
    expect(l.reserve("6.6.6.6", "fresh-user").ok).toBe(false);
    expect(l.reserve("1.1.1.1", "fresh-user").ok).toBe(true);
  });

  it("limits distributed guessing of one username, except for known-good clients", () => {
    const l = limiter();
    const home = l.reserve("1.1.1.1", "alice");
    expect(home.ok).toBe(true);
    if (home.ok) l.succeed(home);

    for (let i = 0; i < 30; i++) expect(l.reserve(`6.6.6.${i}`, "alice").ok).toBe(true);
    expect(l.reserve("7.7.7.7", "alice").ok).toBe(false);
    // The real user's usual client is not locked out.
    expect(l.reserve("1.1.1.1", "alice").ok).toBe(true);
  });

  it("known-good status expires", () => {
    const c = clock();
    const l = limiter(c, { knownGoodTtlMs: 1000, windowMs: 1_000_000 });
    const home = l.reserve("1.1.1.1", "alice");
    if (home.ok) l.succeed(home);
    for (let i = 0; i < 30; i++) l.reserve(`6.6.6.${i}`, "alice");
    expect(l.reserve("1.1.1.1", "alice").ok).toBe(true);
    c.advance(1001);
    expect(l.reserve("1.1.1.1", "alice").ok).toBe(false);
  });

  it("resets the pair and refunds the rest on success only", () => {
    const l = limiter();
    for (let i = 0; i < 4; i++) l.reserve("1.1.1.1", "alice");
    expect(l.count("pair:1.1.1.1|alice")).toBe(4);
    const ok = l.reserve("1.1.1.1", "alice");
    expect(ok.ok).toBe(true);
    if (ok.ok) l.succeed(ok);
    expect(l.count("pair:1.1.1.1|alice")).toBe(0);
    expect(l.count("ip:1.1.1.1")).toBe(4);
    expect(l.count("user:alice")).toBe(4);
  });

  it("puts clients without a known address in one shared bucket per username", () => {
    const l = limiter();
    for (let i = 0; i < 5; i++) l.reserve(null, "alice");
    expect(l.reserve(null, "alice").ok).toBe(false);
  });

  it("does not let unknown-address clients block each other across usernames", () => {
    const l = limiter();
    for (let i = 0; i < 25; i++) expect(l.reserve(null, `spray${i}`).ok).toBe(true);
    expect(l.reserve(null, "alice").ok).toBe(true);
  });

  it("a spray from a shared address does not lock out a known-good user", () => {
    // Everyone behind a proxy without TRUST_PROXY shares 10.0.0.1.
    const l = limiter();
    const home = l.reserve("10.0.0.1", "alice");
    if (home.ok) l.succeed(home);
    for (let i = 0; i < 20; i++) l.reserve("10.0.0.1", `spray${i}`);
    expect(l.reserve("10.0.0.1", "someone-new").ok).toBe(false);
    expect(l.reserve("10.0.0.1", "alice").ok).toBe(true);
  });
});

describe("resolveClientIp", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost/", { headers });

  it("ignores forwarding headers unless the proxy is trusted", () => {
    const r = req({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "7.7.7.7" });
    expect(resolveClientIp(r, { trustProxy: false, socketIp: "10.0.0.1" })).toBe("10.0.0.1");
    expect(resolveClientIp(r, { trustProxy: false })).toBeNull();
  });

  it("uses the rightmost X-Forwarded-For entry (added by the proxy)", () => {
    const r = req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" });
    expect(resolveClientIp(r, { trustProxy: true, socketIp: "10.0.0.1" })).toBe("1.2.3.4");
  });

  it("can't be steered by a client-supplied leftmost value", () => {
    const a = req({ "x-forwarded-for": "10.0.0.1, 1.2.3.4" });
    const b = req({ "x-forwarded-for": "10.0.0.2, 1.2.3.4" });
    expect(resolveClientIp(a, { trustProxy: true })).toBe(resolveClientIp(b, { trustProxy: true }));
  });

  it("skips empty entries and falls back to X-Real-IP, then the socket", () => {
    expect(resolveClientIp(req({ "x-forwarded-for": "1.2.3.4, " }), { trustProxy: true })).toBe(
      "1.2.3.4"
    );
    expect(resolveClientIp(req({ "x-real-ip": " 5.5.5.5 " }), { trustProxy: true })).toBe(
      "5.5.5.5"
    );
    expect(resolveClientIp(req({}), { trustProxy: true, socketIp: "10.0.0.1" })).toBe("10.0.0.1");
  });
});
