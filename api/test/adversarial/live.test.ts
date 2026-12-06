/**
 * Adversarial tests against a RUNNING API (not unit tests).
 *
 * Opt-in: they only run when ADV_API_URL and ADV_ADMIN_PASSWORD are set, so the
 * normal `bun test` run is unaffected. Run them inside the dev container, e.g.:
 *
 *   podman exec -e ADV_API_URL=http://127.0.0.1:9995 \
 *     -e ADV_ADMIN_PASSWORD="$SEED_ADMIN_PASSWORD" beprepared-dev \
 *     bun test --cwd /app/api test/adversarial
 *
 * Each test asserts the behaviour the API SHOULD have; most guard a weakness
 * that was found and fixed. Do not weaken one to make it pass.
 * The lockout test also needs an API with TRUST_PROXY=true and ADV_TRUST_PROXY=1.
 * They create their own households and users (prefix "adv-<run>") in the target
 * DB, so point them at a dev or test database only.
 */
import { beforeAll, describe, expect, it } from "bun:test";

const BASE = process.env.ADV_API_URL ?? "";
const ADMIN_USER = process.env.ADV_ADMIN_USER ?? "admin";
const ADMIN_PASSWORD = process.env.ADV_ADMIN_PASSWORD ?? "";
const ENABLED = BASE !== "" && ADMIN_PASSWORD !== "";
const RUN = `adv-${Date.now().toString(36)}`;

type Res = { status: number; body: any; ms: number };

async function call(
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
  raw?: string
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) headers["content-type"] = "application/json";
  const t0 = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, body: parsed, ms: performance.now() - t0 };
}

async function login(username: string, password: string): Promise<string> {
  const r = await call(null, "POST", "/auth/login", { username, password });
  if (r.status !== 200) throw new Error(`login ${username} failed: ${r.status}`);
  return r.body.token;
}

let admin = "";
let userA = "";
let userB = "";
let hA = "";
let hB = "";
let itemA = "";
let itemB = "";
let lotB = "";
let equipB = "";
let profileB = "";

describe.skipIf(!ENABLED)("adversarial: live API", () => {
  beforeAll(async () => {
    admin = await login(ADMIN_USER, ADMIN_PASSWORD);
    hA = (await call(admin, "POST", "/households/", { name: `${RUN} A` })).body.id;
    hB = (await call(admin, "POST", "/households/", { name: `${RUN} B` })).body.id;
    for (const [u, h] of [
      [`${RUN}-a`, hA],
      [`${RUN}-b`, hB],
    ] as const) {
      await call(admin, "POST", "/users/", {
        username: u,
        password: "adv-password-1",
        householdId: h,
      });
    }
    userA = await login(`${RUN}-a`, "adv-password-1");
    userB = await login(`${RUN}-b`, "adv-password-1");
    itemA = (await call(userA, "POST", `/inventory/${hA}/items`, { name: "A item" })).body.id;
    itemB = (
      await call(userB, "POST", `/inventory/${hB}/items`, { name: "B item", notes: "B private" })
    ).body.id;
    lotB = (await call(userB, "POST", `/inventory/${hB}/items/${itemB}/lots`, { qty: 5 })).body.id;
    equipB = (await call(userB, "POST", `/equipment/${hB}`, { name: "B generator" })).body.id;
    profileB = (
      await call(userB, "POST", `/households/${hB}/profiles`, { name: "B prof", peopleCount: 3 })
    ).body.id;
  });

  // ── E. Authentication and authorization ──────────────────────────────────
  describe("E. auth", () => {
    it("rejects a token whose payload was changed to isAdmin=true", async () => {
      const [h, p, s] = userA.split(".");
      const claims = JSON.parse(Buffer.from(p, "base64url").toString());
      const forged = `${h}.${Buffer.from(JSON.stringify({ ...claims, isAdmin: true })).toString("base64url")}.${s}`;
      expect((await call(forged, "GET", "/users/")).status).toBe(401);
    });

    it("rejects alg=none tokens", async () => {
      const p = userA.split(".")[1];
      const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${p}.`;
      expect((await call(none, "GET", "/users/me")).status).toBe(401);
    });

    it("blocks every household-scoped read of another household (403)", async () => {
      for (const path of [
        `/households/${hB}`,
        `/inventory/${hB}/items`,
        `/equipment/${hB}`,
        `/maintenance/${hB}/schedules`,
        `/tasks/${hB}/progress`,
        `/alerts/${hB}`,
        `/settings/${hB}/policies`,
        `/planning/${hB}/shelter_in_place`,
      ]) {
        expect({ path, status: (await call(userA, "GET", path)).status }).toEqual({
          path,
          status: 403,
        });
      }
    });

    it("own household id + foreign resource id returns 404, not 200", async () => {
      // Data is NOT changed (the WHERE clause includes householdId), but the API
      // reports success, so clients can't tell a no-op from a real update.
      const cases: [string, string, unknown][] = [
        ["PATCH", `/inventory/${hA}/items/${itemB}`, { name: "pwned" }],
        ["PATCH", `/inventory/${hA}/items/${itemB}/lots/${lotB}`, { qty: 999 }],
        ["DELETE", `/inventory/${hA}/items/${itemB}/lots/${lotB}`, undefined],
        ["PATCH", `/equipment/${hA}/${equipB}`, { name: "pwned" }],
        ["DELETE", `/equipment/${hA}/${equipB}`, undefined],
        ["PATCH", `/households/${hA}/profiles/${profileB}`, { name: "pwned" }],
        ["DELETE", `/households/${hA}/profiles/${profileB}`, undefined],
      ];
      for (const [m, path, body] of cases) {
        const r = await call(userA, m, path, body);
        expect({ m, path, status: r.status }).toEqual({ m, path, status: 404 });
      }
      const items = (await call(userB, "GET", `/inventory/${hB}/items`)).body;
      expect(items.find((i: any) => i.id === itemB)?.name).toBe("B item");
    });

    it("a password change revokes older tokens", async () => {
      const u = `${RUN}-pw`;
      await call(admin, "POST", "/users/", {
        username: u,
        password: "adv-password-1",
        householdId: hA,
      });
      const old = await login(u, "adv-password-1");
      await call(old, "PATCH", "/users/me", {
        password: "adv-password-2",
        currentPassword: "adv-password-1",
      });
      expect((await call(old, "GET", "/users/me")).status).toBe(401);
    });

    // Needs an API started with TRUST_PROXY=true, so X-Forwarded-For can stand
    // in for two different clients. Set ADV_TRUST_PROXY=1 when it is.
    it.skipIf(process.env.ADV_TRUST_PROXY !== "1")(
      "failed logins from one client do not lock out the real user on another",
      async () => {
        const u = `${RUN}-lock`;
        await call(admin, "POST", "/users/", {
          username: u,
          password: "adv-password-1",
          householdId: hA,
        });
        const from = (ip: string, password: string) =>
          fetch(`${BASE}/auth/login`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": ip },
            body: JSON.stringify({ username: u, password }),
          });
        for (let i = 0; i < 6; i++) await from("203.0.113.66", "wrong");
        expect((await from("203.0.113.66", "adv-password-1")).status).toBe(429);
        expect((await from("198.51.100.7", "adv-password-1")).status).toBe(200);
      }
    );

    it("changing username or email needs the current password", async () => {
      const u = `${RUN}-cred`;
      await call(admin, "POST", "/users/", {
        username: u,
        password: "adv-password-1",
        householdId: hA,
      });
      const tok = await login(u, "adv-password-1");
      expect((await call(tok, "PATCH", "/users/me", { username: `${u}-x` })).status).toBe(400);
      expect((await call(tok, "PATCH", "/users/me", { email: "x@example.com" })).status).toBe(400);
      expect(
        (
          await call(tok, "PATCH", "/users/me", {
            email: "x@example.com",
            currentPassword: "wrong",
          })
        ).status
      ).toBeGreaterThanOrEqual(400);
      expect((await call(tok, "GET", "/users/me")).body.email ?? null).toBeNull();
    });

    it("login timing does not reveal whether a username exists", async () => {
      const t = async (u: string) =>
        (await call(null, "POST", "/auth/login", { username: u, password: "x" })).ms;
      const existing = (await t(`${RUN}-a`)) + (await t(`${RUN}-b`));
      const missing = (await t(`${RUN}-nobody1`)) + (await t(`${RUN}-nobody2`));
      expect(existing / Math.max(missing, 1)).toBeLessThan(5);
    });

    it("parallel bad logins cannot exceed the 5-per-window limit", async () => {
      const u = `${RUN}-race`;
      await call(admin, "POST", "/users/", {
        username: u,
        password: "adv-password-1",
        householdId: hA,
      });
      const codes = await Promise.all(
        Array.from({ length: 20 }, () =>
          call(null, "POST", "/auth/login", { username: u, password: "bad" })
        )
      );
      expect(codes.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
    });
  });

  // ── A. Boundaries and hostile values ─────────────────────────────────────
  describe("A. input", () => {
    it("an empty PATCH body is a 400, never a 500", async () => {
      for (const path of [`/households/${hA}`, `/inventory/${hA}/items/${itemA}`]) {
        expect({ path, status: (await call(userA, "PATCH", path, {})).status }).toEqual({
          path,
          status: 400,
        });
      }
    });

    it("deeply nested JSON is rejected with 4xx, not a stack overflow 500", async () => {
      const raw = `{"name":"x","notes":${"[".repeat(10000)}${"]".repeat(10000)}}`;
      const r = await call(userA, "POST", `/inventory/${hA}/items`, undefined, raw);
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
    });

    it("policy values the DB column can't hold are a 4xx, not a 500", async () => {
      const r = await call(
        userA,
        "PUT",
        `/settings/${hA}/policies/water_liters_per_person_per_day`,
        {
          unit: "liters",
          valueDecimal: 1_000_000,
        }
      );
      expect(r.status).toBe(422);
    });

    it("unknown policy keys are rejected", async () => {
      const r = await call(
        userA,
        "PUT",
        `/settings/${hA}/policies/${encodeURIComponent("a' OR '1'='1")}`,
        {
          unit: "x",
          valueDecimal: 1,
        }
      );
      expect(r.status).toBeGreaterThanOrEqual(400);
    });

    it("whitespace-only names and malformed slugs are rejected", async () => {
      expect((await call(userA, "POST", `/inventory/${hA}/items`, { name: "   " })).status).toBe(
        422
      );
      const slug = await call(userA, "POST", `/inventory/${hA}/categories`, {
        name: "s",
        slug: "has spaces/../X",
      });
      expect(slug.status).toBe(422);
    });

    it("oversized bodies get 413", async () => {
      const r = await call(userA, "PATCH", `/inventory/${hA}/items/${itemA}`, {
        notes: "n".repeat(2_000_000),
      });
      expect(r.status).toBe(413);
    });
  });

  // ── A. Dates ─────────────────────────────────────────────────────────────
  describe("A. dates", () => {
    it("impossible calendar dates are rejected, not rolled over", async () => {
      for (const d of ["2026-02-29", "2026-02-30", "2026-04-31", "2026-12-06T24:00:00Z"]) {
        const r = await call(userA, "POST", `/inventory/${hA}/items/${itemA}/lots`, {
          qty: 1,
          expiresAt: d,
        });
        expect({ d, status: r.status }).toEqual({ d, status: 400 });
      }
    });

    it("leap day in a leap year is kept exactly", async () => {
      const r = await call(userA, "POST", `/inventory/${hA}/items/${itemA}/lots`, {
        qty: 1,
        expiresAt: "2028-02-29",
      });
      expect(r.status).toBe(200);
      expect(String(r.body.expiresAt).slice(0, 10)).toBe("2028-02-29");
    });

    it("out-of-range years are a 4xx, never a DB 500", async () => {
      const sched = await call(userA, "POST", `/equipment/${hA}`, { name: "date eq" });
      const s = await call(userA, "POST", `/maintenance/${hA}/${sched.body.id}/schedules`, {
        name: "s",
        calDays: 30,
      });
      for (const d of ["1969-12-31", "9999-12-31"]) {
        const r = await call(userA, "POST", `/maintenance/${hA}/schedules/${s.body.id}/events`, {
          performedAtUTC: d,
        });
        expect({ d, status: r.status }).toEqual({ d, status: 400 });
      }
      const overflow = await call(userA, "POST", `/inventory/${hA}/items/${itemA}/lots`, {
        qty: 1,
        acquiredAt: "9999-12-31",
        replaceDays: 36500,
      });
      expect(overflow.status).toBe(400);
    });

    it("an empty date string on PATCH is a 4xx, not a 500", async () => {
      const e = await call(userA, "POST", `/equipment/${hA}`, { name: "empty date eq" });
      expect(
        (await call(userA, "PATCH", `/equipment/${hA}/${e.body.id}`, { acquiredAt: "" })).status
      ).toBeLessThan(500);
    });

    it("a lot cannot expire before it was acquired", async () => {
      const r = await call(userA, "POST", `/inventory/${hA}/items/${itemA}/lots`, {
        qty: 1,
        acquiredAt: "2026-12-06",
        expiresAt: "2020-01-01",
      });
      expect(r.status).toBe(400);
    });
  });

  // ── B. Combinations ──────────────────────────────────────────────────────
  describe("B. combinations", () => {
    it("at most one default people profile per household", async () => {
      await call(userA, "POST", `/households/${hA}/profiles`, {
        name: "d1",
        peopleCount: 2,
        isDefault: true,
      });
      await call(userA, "POST", `/households/${hA}/profiles`, {
        name: "d2",
        peopleCount: 2,
        isDefault: true,
      });
      const list = (await call(userA, "GET", `/households/${hA}/profiles`)).body;
      expect(list.filter((p: any) => p.isDefault).length).toBe(1);
    });

    it("a pending task cannot carry a completedAtUTC", async () => {
      const task = (await call(admin, "GET", "/tasks/")).body[0].id;
      const r = await call(userA, "POST", `/tasks/${hA}/progress`, {
        taskId: task,
        status: "pending",
        completedAtUTC: "2026-01-01T00:00:00Z",
      });
      expect(r.status === 400 || r.status === 422 || r.body?.completedAtUTC == null).toBe(true);
    });
  });

  // ── D. State and sequence ────────────────────────────────────────────────
  describe("D. state", () => {
    it("10 concurrent creates of one slug make exactly one category", async () => {
      const codes = await Promise.all(
        Array.from({ length: 10 }, () =>
          call(userA, "POST", `/inventory/${hA}/categories`, { name: "race", slug: `${RUN}-race` })
        )
      );
      expect(codes.filter((r) => r.status === 200).length).toBe(1);
    });

    it("PATCH on an archived item is a 404", async () => {
      const x = (await call(userA, "POST", `/inventory/${hA}/items`, { name: "to delete" })).body
        .id;
      expect((await call(userA, "DELETE", `/inventory/${hA}/items/${x}`)).status).toBe(200);
      expect(
        (await call(userA, "PATCH", `/inventory/${hA}/items/${x}`, { name: "zombie" })).status
      ).toBe(404);
    });

    it("archived users lose access on their next request", async () => {
      const u = `${RUN}-arch`;
      const created = await call(admin, "POST", "/users/", {
        username: u,
        password: "adv-password-1",
        householdId: hA,
      });
      const tok = await login(u, "adv-password-1");
      await call(admin, "DELETE", `/users/${created.body.id}`);
      expect((await call(tok, "GET", "/users/me")).status).toBe(401);
    });
  });
});
