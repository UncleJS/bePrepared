import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { households, users } from "../../db/schema";
import { eq, isNull, and, ne, sql } from "drizzle-orm";
import { randomUUID } from "crypto";
import { requireAdmin, requireAuth } from "../../lib/routeAuth";
import { issueApiToken } from "../../lib/authToken";
import { resolveApiAuthSecret } from "../../lib/authSecret";
import { AttemptLimiter, envNumber } from "../../lib/loginLimiter";
import { hashPassword, verifyPassword } from "../../lib/password";
import { normalizeUsername } from "../../lib/username";

/** Strip secrets before returning a user record */
function safeUser(user: typeof users.$inferSelect) {
  const { passwordHash: _omit, credentialsVersion: _version, ...safe } = user;
  return safe;
}

function signingSecret(): string | null {
  return resolveApiAuthSecret() ?? null;
}

function issueTokenFor(user: typeof users.$inferSelect): string | null {
  const secret = signingSecret();
  if (!secret) return null;
  return issueApiToken(
    {
      sub: user.id,
      username: user.username,
      householdId: user.householdId,
      isAdmin: user.isAdmin,
      credentialsVersion: user.credentialsVersion,
    },
    secret,
    60 * 60 * 12
  );
}

// Wrong current-password guesses on PATCH /users/me, keyed by user id. Only
// the holder of that user's token can trip it, so a hard limit is fine here.
const CURRENT_PASSWORD_MAX = envNumber("AUTH_LOGIN_RATE_LIMIT_MAX", 5);
const currentPasswordLimiter = new AttemptLimiter(
  envNumber("AUTH_LOGIN_RATE_LIMIT_WINDOW_MS", 60_000)
);
setInterval(() => currentPasswordLimiter.prune(), 5 * 60 * 1000).unref();

export function clearCurrentPasswordAttempts(): void {
  currentPasswordLimiter.clear();
}

/** True when the household exists and is not archived. */
async function isActiveHousehold(householdId: string): Promise<boolean> {
  const row = await db.query.households.findFirst({
    where: and(eq(households.id, householdId), isNull(households.archivedAtUTC)),
  });
  return !!row && !row.archivedAtUTC;
}

const HOUSEHOLD_INVALID = "Household not found or archived";

/** Trim an email; null, "" and whitespace all mean "no email" (stored as NULL). */
function normalizeEmail(email: string | null | undefined): string | null | undefined {
  if (email === undefined) return undefined;
  const trimmed = email?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export const usersRoute = new Elysia({ prefix: "/users", tags: ["users"] })

  // GET /users — admin only; all non-archived users
  .get(
    "/",
    async ({ request, set }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const rows = await db.query.users.findMany({
        where: isNull(users.archivedAtUTC),
      });
      return rows.map(safeUser);
    },
    { detail: { summary: "List all active users (admin only)" } }
  )

  // GET /users/me — any authenticated user
  .get(
    "/me",
    async ({ request, set }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const user = await db.query.users.findFirst({
        where: and(eq(users.id, claims.sub), isNull(users.archivedAtUTC)),
      });
      if (!user) {
        set.status = 404;
        return { error: "User not found" };
      }
      return safeUser(user);
    },
    { detail: { summary: "Get own user profile" } }
  )

  // PATCH /users/me — any authenticated user; update own email, username, password
  .patch(
    "/me",
    async ({ request, set, body }) => {
      const claims = requireAuth(request, set);
      if (!claims) return { error: "Unauthorized" };

      const existing = await db.query.users.findFirst({
        where: and(eq(users.id, claims.sub), isNull(users.archivedAtUTC)),
      });
      if (!existing) {
        set.status = 404;
        return { error: "User not found" };
      }

      const updates: Partial<typeof users.$inferInsert> = {};
      if (body.email !== undefined) updates.email = normalizeEmail(body.email);
      if (body.username !== undefined) {
        // An unchanged legacy name is passed through so old accounts can still
        // save other fields; any new name must meet the username rule.
        const trimmed = body.username.trim();
        if (trimmed !== existing.username) {
          const checked = normalizeUsername(trimmed);
          if (!checked.ok) {
            set.status = 400;
            return { error: checked.error };
          }
          updates.username = checked.value;
        } else {
          updates.username = existing.username;
        }
      }

      // Changing any credential (username, email, password) needs the
      // current password, so a stolen token can't take over the account.
      const changesCredentials =
        !!body.password ||
        (updates.username !== undefined && updates.username !== existing.username) ||
        (updates.email !== undefined && updates.email !== normalizeEmail(existing.email));
      if (changesCredentials) {
        if (!body.currentPassword) {
          set.status = 400;
          return { error: "Current password is required" };
        }
        const attemptKey = `user:${existing.id}`;
        const reservation = currentPasswordLimiter.reserve([
          { key: attemptKey, max: CURRENT_PASSWORD_MAX },
        ]);
        if (!reservation.ok) {
          set.status = 429;
          set.headers["retry-after"] = String(
            Math.max(1, Math.ceil(reservation.retryAfterMs / 1000))
          );
          return { error: "Too many attempts. Try again shortly." };
        }
        const matches = await verifyPassword(body.currentPassword, existing.passwordHash);
        if (!matches) {
          set.status = 401;
          return { error: "Invalid current password" };
        }
        currentPasswordLimiter.reset(attemptKey);
      }
      if (body.password) {
        updates.passwordHash = await hashPassword(body.password);
        updates.credentialsVersion = existing.credentialsVersion + 1;
      }

      if (Object.keys(updates).length === 0) {
        set.status = 400;
        return { error: "No fields to update" };
      }

      await db.update(users).set(updates).where(eq(users.id, claims.sub));

      const updated = await db.query.users.findFirst({
        where: and(eq(users.id, claims.sub), isNull(users.archivedAtUTC)),
      });
      if (!updated) {
        set.status = 404;
        return { error: "User not found" };
      }
      const token = body.password ? issueTokenFor(updated) : null;
      return token ? { ...safeUser(updated), token } : safeUser(updated);
    },
    {
      body: t.Partial(
        t.Object({
          email: t.Union([t.String({ maxLength: 255 }), t.Null()]),
          username: t.String({ minLength: 1, maxLength: 100 }),
          password: t.String({ minLength: 8, maxLength: 255 }),
          currentPassword: t.String({ minLength: 1, maxLength: 255 }),
        })
      ),
      detail: { summary: "Update own profile (email, username, password)" },
    }
  )

  // POST /users — admin only; create a new user
  .post(
    "/",
    async ({ request, set, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const username = normalizeUsername(body.username);
      if (!username.ok) {
        set.status = 400;
        return { error: username.error };
      }
      if (!(await isActiveHousehold(body.householdId))) {
        set.status = 400;
        return { error: HOUSEHOLD_INVALID };
      }

      const passwordHash = await hashPassword(body.password);
      const id = randomUUID();

      await db.insert(users).values({
        id,
        householdId: body.householdId,
        username: username.value,
        email: normalizeEmail(body.email) ?? null,
        passwordHash,
        isAdmin: body.isAdmin ?? false,
      });

      const created = await db.query.users.findFirst({ where: eq(users.id, id) });
      if (!created) {
        set.status = 500;
        return { error: "Failed to retrieve created user" };
      }
      return safeUser(created);
    },
    {
      body: t.Object({
        username: t.String({ minLength: 1, maxLength: 100 }),
        password: t.String({ minLength: 8, maxLength: 255 }),
        householdId: t.String({ minLength: 1, maxLength: 36 }),
        email: t.Optional(t.String({ maxLength: 255 })),
        isAdmin: t.Optional(t.Boolean()),
      }),
      detail: { summary: "Create a new user (admin only)" },
    }
  )

  // PATCH /users/:id — admin only; update any user
  .patch(
    "/:id",
    async ({ request, set, params, body }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      const existing = await db.query.users.findFirst({
        where: and(eq(users.id, params.id), isNull(users.archivedAtUTC)),
      });
      if (!existing) {
        set.status = 404;
        return { error: "User not found" };
      }

      const updates: Partial<typeof users.$inferInsert> = {};
      if (body.email !== undefined) updates.email = normalizeEmail(body.email);
      if (body.username !== undefined) {
        const trimmed = body.username.trim();
        if (trimmed !== existing.username) {
          const checked = normalizeUsername(trimmed);
          if (!checked.ok) {
            set.status = 400;
            return { error: checked.error };
          }
          updates.username = checked.value;
        } else {
          updates.username = existing.username;
        }
      }
      if (body.householdId !== undefined && body.householdId !== existing.householdId) {
        if (!(await isActiveHousehold(body.householdId))) {
          set.status = 400;
          return { error: HOUSEHOLD_INVALID };
        }
      }
      if (body.password) {
        updates.passwordHash = await hashPassword(body.password);
        updates.credentialsVersion = existing.credentialsVersion + 1;
      }
      if (body.householdId !== undefined) updates.householdId = body.householdId;
      if (body.isAdmin !== undefined) updates.isAdmin = body.isAdmin;

      if (Object.keys(updates).length === 0) {
        set.status = 400;
        return { error: "No fields to update" };
      }

      try {
        await db.transaction(async (tx) => {
          if (body.isAdmin === false && existing.isAdmin) {
            await tx.execute(
              sql`SELECT id FROM users WHERE is_admin = 1 AND archived_at_UTC IS NULL FOR UPDATE`
            );
            const otherAdmins = await tx.query.users.findMany({
              where: and(
                eq(users.isAdmin, true),
                isNull(users.archivedAtUTC),
                ne(users.id, existing.id)
              ),
              limit: 1,
            });
            if (otherAdmins.length === 0) {
              throw new Error("LAST_ADMIN");
            }
          }
          await tx.update(users).set(updates).where(eq(users.id, params.id));
        });
      } catch (err) {
        if (err instanceof Error && err.message === "LAST_ADMIN") {
          set.status = 409;
          return { error: "Cannot remove the last admin" };
        }
        throw err;
      }

      const updated = await db.query.users.findFirst({
        where: and(eq(users.id, params.id), isNull(users.archivedAtUTC)),
      });
      if (!updated) {
        set.status = 404;
        return { error: "User not found" };
      }
      const token = body.password && updated.id === claims.sub ? issueTokenFor(updated) : null;
      return token ? { ...safeUser(updated), token } : safeUser(updated);
    },
    {
      body: t.Partial(
        t.Object({
          email: t.Union([t.String({ maxLength: 255 }), t.Null()]),
          username: t.String({ minLength: 1, maxLength: 100 }),
          password: t.String({ minLength: 8, maxLength: 255 }),
          householdId: t.String({ minLength: 1, maxLength: 36 }),
          isAdmin: t.Boolean(),
        })
      ),
      detail: { summary: "Update a user (admin only)" },
    }
  )

  // DELETE /users/:id — admin only; soft-archive (cannot archive self)
  .delete(
    "/:id",
    async ({ request, set, params }) => {
      const claims = requireAdmin(request, set);
      if (!claims) return { error: "Admin access required" };

      if (params.id === claims.sub) {
        set.status = 400;
        return { error: "Cannot archive your own account" };
      }

      const existing = await db.query.users.findFirst({
        where: and(eq(users.id, params.id), isNull(users.archivedAtUTC)),
      });
      if (!existing) {
        set.status = 404;
        return { error: "User not found" };
      }

      try {
        await db.transaction(async (tx) => {
          if (existing.isAdmin) {
            await tx.execute(
              sql`SELECT id FROM users WHERE is_admin = 1 AND archived_at_UTC IS NULL FOR UPDATE`
            );
            const otherAdmins = await tx.query.users.findMany({
              where: and(
                eq(users.isAdmin, true),
                isNull(users.archivedAtUTC),
                ne(users.id, existing.id)
              ),
              limit: 1,
            });
            if (otherAdmins.length === 0) {
              throw new Error("LAST_ADMIN");
            }
          }
          await tx
            .update(users)
            .set({ archivedAtUTC: new Date() })
            .where(and(eq(users.id, params.id), ne(users.id, claims.sub)));
        });
      } catch (err) {
        if (err instanceof Error && err.message === "LAST_ADMIN") {
          set.status = 409;
          return { error: "Cannot archive the last admin" };
        }
        throw err;
      }

      return { archived: true };
    },
    { detail: { summary: "Archive (soft-delete) a user (admin only, cannot archive self)" } }
  );
