import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { hash } from "bcryptjs";

process.env.NODE_ENV = "test";
process.env.AUTH_ENABLED = "true";
process.env.AUTH_SECRET = "e2e-auth-secret";
process.env.API_AUTH_SECRET = "e2e-auth-secret";
delete process.env.TRUST_PROXY;

type UserRow = {
  id: string;
  username: string;
  householdId: string;
  isAdmin: boolean;
  passwordHash: string;
  credentialsVersion: number;
  email: string | null;
  archivedAtUTC: Date | null;
};

// Users by username for login; `me` is what id lookups return.
let usersByName = new Map<string, UserRow>();
let me: UserRow | null = null;
let household: { id: string; archivedAtUTC: Date | null } | null = null;
const inserts: Record<string, unknown>[] = [];
const updates: Record<string, unknown>[] = [];

function whereValue(query: unknown, column: string): unknown {
  // Walk the drizzle SQL tree for `column = <param>` and return the param.
  const seen = new Set<unknown>();
  let found: unknown;
  const visit = (node: unknown, prevWasColumn: boolean): boolean => {
    if (!node || typeof node !== "object" || seen.has(node)) return false;
    seen.add(node);
    const n = node as Record<string, unknown>;
    if (prevWasColumn && "value" in n && n.constructor?.name === "Param") {
      found = n.value;
      return true;
    }
    let lastCol = false;
    for (const chunk of (n.queryChunks as unknown[]) ?? []) {
      if (visit(chunk, lastCol)) return true;
      const c = chunk as Record<string, unknown> | null;
      if (c && typeof c === "object" && "table" in c) lastCol = c.name === column;
    }
    return false;
  };
  visit((query as { where?: unknown })?.where, false);
  return found;
}

const db = {
  execute: async () => [[]],
  update: () => ({
    set: (values: Record<string, unknown>) => ({
      where: async () => {
        updates.push(values);
        if (me) Object.assign(me, values);
        return [{ affectedRows: 1 }];
      },
    }),
  }),
  insert: () => ({
    values: async (values: Record<string, unknown>) => {
      inserts.push(values);
      me = { ...(values as unknown as UserRow), credentialsVersion: 1, archivedAtUTC: null };
    },
  }),
  transaction: async (fn: (tx: object) => Promise<void>) => fn(db),
  query: {
    users: {
      findFirst: async (query: unknown) => {
        const name = whereValue(query, "username");
        if (typeof name === "string") {
          const row = usersByName.get(name);
          return row && !row.archivedAtUTC ? row : undefined;
        }
        return me ?? undefined;
      },
      findMany: async () => [],
    },
    households: {
      findFirst: async () => household ?? undefined,
    },
  },
};

const pool = {
  getConnection: async () => ({ query: async () => [[{ got: 1 }]], release: () => undefined }),
};

mock.module("./db/client", () => ({ db, pool }));
mock.module("../db/client", () => ({ db, pool }));
mock.module("../../db/client", () => ({ db, pool }));

const { createApp } = await import("./index");
const { issueApiToken } = await import("./lib/authToken");
const { clearLoginAttempts } = await import("./routes/auth");
const { clearCurrentPasswordAttempts } = await import("./routes/users");

const app = createApp();

function bearerFor(row: UserRow): string {
  return issueApiToken(
    {
      sub: row.id,
      username: row.username,
      householdId: row.householdId,
      isAdmin: row.isAdmin,
      credentialsVersion: row.credentialsVersion,
    },
    "e2e-auth-secret",
    60 * 60
  );
}

function login(username: string, password: string, xff?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (xff) headers["x-forwarded-for"] = xff;
  return app.handle(
    new Request("http://localhost/auth/login", {
      method: "POST",
      headers,
      body: JSON.stringify({ username, password }),
    })
  );
}

function send(method: string, path: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return app.handle(
    new Request(`http://localhost${path}`, { method, headers, body: JSON.stringify(body) })
  );
}

async function makeUser(overrides: Partial<UserRow> = {}): Promise<UserRow> {
  return {
    id: "user-1",
    username: "alice",
    householdId: "household-1",
    isAdmin: false,
    passwordHash: await hash("right-password", 4),
    credentialsVersion: 1,
    email: "alice@example.test",
    archivedAtUTC: null,
    ...overrides,
  };
}

beforeEach(() => {
  clearLoginAttempts();
  clearCurrentPasswordAttempts();
  usersByName = new Map();
  me = null;
  household = { id: "household-1", archivedAtUTC: null };
  inserts.length = 0;
  updates.length = 0;
});

afterEach(() => {
  delete process.env.TRUST_PROXY;
});

describe("POST /auth/login", () => {
  it("trims the submitted username", async () => {
    usersByName.set("alice", await makeUser());
    expect((await login("  alice ", "right-password")).status).toBe(200);
  });

  it("gives archived users the same generic 401", async () => {
    usersByName.set("alice", await makeUser({ archivedAtUTC: new Date() }));
    const res = await login("alice", "right-password");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid credentials" });
  });

  it("takes about as long for an unknown user as for a known one", async () => {
    usersByName.set("alice", await makeUser({ passwordHash: await hash("right-password", 12) }));
    await login("warm-up-nobody", "x"); // builds the lazy dummy hash once
    clearLoginAttempts();
    const time = async (name: string) => {
      const t0 = performance.now();
      await login(name, "wrong-password");
      return performance.now() - t0;
    };
    const known = await time("alice");
    const unknown = await time("nobody");
    expect(unknown).toBeGreaterThan(known * 0.4);
  }, 20_000);

  it("counts parallel failures before the password check", async () => {
    usersByName.set("alice", await makeUser());
    const codes = await Promise.all(
      Array.from({ length: 20 }, async () => (await login("alice", "wrong")).status)
    );
    expect(codes.filter((s) => s === 401)).toHaveLength(5);
    expect(codes.filter((s) => s === 429)).toHaveLength(15);
  });

  it("does not let failures from one client lock the user out of another", async () => {
    process.env.TRUST_PROXY = "true";
    usersByName.set("alice", await makeUser());
    for (let i = 0; i < 6; i++) await login("alice", "wrong", "6.6.6.6");
    const blocked = await login("alice", "right-password", "6.6.6.6");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    expect((await login("alice", "right-password", "1.1.1.1")).status).toBe(200);
  });

  it("keys on the proxy-added (rightmost) X-Forwarded-For entry", async () => {
    process.env.TRUST_PROXY = "true";
    usersByName.set("alice", await makeUser());
    for (let i = 0; i < 5; i++) await login("alice", "wrong", `10.0.0.${i}, 6.6.6.6`);
    expect((await login("alice", "wrong", "10.9.9.9, 6.6.6.6")).status).toBe(429);
  });

  it("resets the client's failures after a successful login", async () => {
    usersByName.set("alice", await makeUser());
    for (let i = 0; i < 4; i++) await login("alice", "wrong");
    expect((await login("alice", "right-password")).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await login("alice", "wrong")).status).toBe(401);
  });
});

describe("PATCH /users/me", () => {
  it("requires the current password to change username or email", async () => {
    me = await makeUser();
    const token = bearerFor(me);
    expect((await send("PATCH", "/users/me", { username: "mallory" }, token)).status).toBe(400);
    expect((await send("PATCH", "/users/me", { email: "m@evil.test" }, token)).status).toBe(400);
    expect(
      (await send("PATCH", "/users/me", { email: "m@evil.test", currentPassword: "nope" }, token))
        .status
    ).toBe(401);
    expect(updates).toHaveLength(0);

    const ok = await send(
      "PATCH",
      "/users/me",
      { username: "alice2", currentPassword: "right-password" },
      token
    );
    expect(ok.status).toBe(200);
    expect(updates.at(-1)?.username).toBe("alice2");
  });

  it("clears the email with null or an empty string, given the current password", async () => {
    for (const cleared of [null, "", "   "]) {
      me = await makeUser();
      const token = bearerFor(me);
      const before = updates.length;
      expect((await send("PATCH", "/users/me", { email: cleared }, token)).status).toBe(400);
      expect(updates).toHaveLength(before);
      const ok = await send(
        "PATCH",
        "/users/me",
        { email: cleared, currentPassword: "right-password" },
        token
      );
      expect(ok.status).toBe(200);
      expect(updates.at(-1)?.email).toBeNull();
    }
  });

  it("does not ask for the password when the values are unchanged", async () => {
    me = await makeUser();
    const res = await send(
      "PATCH",
      "/users/me",
      { username: "alice", email: "alice@example.test" },
      bearerFor(me)
    );
    expect(res.status).toBe(200);
  });

  it("rate limits wrong current-password guesses", async () => {
    me = await makeUser();
    const token = bearerFor(me);
    const guess = (pw: string) =>
      send("PATCH", "/users/me", { password: "new-password-1", currentPassword: pw }, token);
    const codes = await Promise.all(
      Array.from({ length: 8 }, async () => (await guess("x")).status)
    );
    expect(codes.filter((s) => s === 401)).toHaveLength(5);
    expect(codes.filter((s) => s === 429)).toHaveLength(3);
    expect((await guess("right-password")).status).toBe(429);
  });

  it("rejects an invalid new username", async () => {
    me = await makeUser();
    const res = await send(
      "PATCH",
      "/users/me",
      { username: "аdmin", currentPassword: "right-password" },
      bearerFor(me)
    );
    expect(res.status).toBe(400);
  });
});

describe("admin user management", () => {
  async function admin() {
    return makeUser({ id: "admin-1", username: "admin", isAdmin: true });
  }

  it("creates a user with a trimmed, valid username", async () => {
    me = await admin();
    const token = bearerFor(me);
    const res = await send(
      "POST",
      "/users/",
      { username: " bob ", password: "password-123", householdId: "household-1" },
      token
    );
    expect(res.status).toBe(200);
    expect(inserts[0]?.username).toBe("bob");
  });

  it("rejects lookalike, padded-markup and too-short usernames", async () => {
    for (const username of ["аdmin", "<img src=x>", "ad min", "ab"]) {
      me = await admin();
      const res = await send(
        "POST",
        "/users/",
        { username, password: "password-123", householdId: "household-1" },
        bearerFor(me)
      );
      expect(res.status).toBe(400);
    }
    expect(inserts).toHaveLength(0);
  });

  it("rejects a missing or archived household on create", async () => {
    me = await admin();
    const token = bearerFor(me);
    const body = { username: "bob", password: "password-123", householdId: "nope" };
    household = null;
    expect((await send("POST", "/users/", body, token)).status).toBe(400);
    household = { id: "nope", archivedAtUTC: new Date() };
    expect((await send("POST", "/users/", body, token)).status).toBe(400);
    expect(inserts).toHaveLength(0);
  });

  it("rejects a missing or archived household on update", async () => {
    me = await admin();
    const token = bearerFor(me);
    household = null;
    expect((await send("PATCH", "/users/admin-1", { householdId: "nope" }, token)).status).toBe(
      400
    );
    household = { id: "nope", archivedAtUTC: new Date() };
    expect((await send("PATCH", "/users/admin-1", { householdId: "nope" }, token)).status).toBe(
      400
    );
    expect(updates).toHaveLength(0);
  });

  it("rejects an invalid username on update", async () => {
    me = await admin();
    const res = await send("PATCH", "/users/admin-1", { username: "<img src=x>" }, bearerFor(me));
    expect(res.status).toBe(400);
  });
});
