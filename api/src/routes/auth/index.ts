import { Elysia, t } from "elysia";
import { db } from "../../db/client";
import { users } from "../../db/schema";
import { eq, isNull, and } from "drizzle-orm";
import { issueApiToken } from "../../lib/authToken";
import { resolveApiAuthSecret } from "../../lib/authSecret";
import { LoginLimiter, envNumber, resolveClientIp } from "../../lib/loginLimiter";
import { verifyAgainstDummy, verifyPassword } from "../../lib/password";

// Limits are described in lib/loginLimiter.ts. AUTH_LOGIN_RATE_LIMIT_MAX is the
// per client-IP + username limit; the IP and username-wide limits are looser.
const loginLimiter = new LoginLimiter({
  windowMs: envNumber("AUTH_LOGIN_RATE_LIMIT_WINDOW_MS", 60_000),
  pairMax: envNumber("AUTH_LOGIN_RATE_LIMIT_MAX", 5),
  ipMax: envNumber("AUTH_LOGIN_RATE_LIMIT_IP_MAX", 50),
  userMax: envNumber("AUTH_LOGIN_RATE_LIMIT_USER_MAX", 100),
  knownGoodTtlMs: 30 * 24 * 60 * 60 * 1000,
});

// Periodically evict expired windows so the maps don't grow unbounded. The
// interval is unref'd so it won't keep the process alive in tests or shutdown.
const LOGIN_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
setInterval(() => loginLimiter.prune(), LOGIN_CLEANUP_INTERVAL_MS).unref();

// Behind a reverse proxy with TRUST_PROXY=false every client has the proxy's
// address, so the per-IP login limits lump all users together. Say so once.
let proxyWarningShown = false;
function warnIfProxyNotTrusted(request: Request): void {
  if (proxyWarningShown || process.env.TRUST_PROXY === "true") return;
  if (!request.headers.has("x-forwarded-for") && !request.headers.has("x-real-ip")) return;
  proxyWarningShown = true;
  console.warn(
    "[auth] login requests carry X-Forwarded-For but TRUST_PROXY is not true: " +
      "all clients share one address for the login rate limits. Set TRUST_PROXY=true " +
      "if exactly one reverse proxy sits in front of the API."
  );
}

export function clearLoginAttempts(): void {
  loginLimiter.clear();
}

export const authRoute = new Elysia({ prefix: "/auth", tags: ["auth"] }).post(
  "/login",
  async ({ body, request, server, set }) => {
    const secret = resolveApiAuthSecret();
    if (!secret) {
      set.status = 500;
      return { error: "Server auth secret is not configured" };
    }

    const username = body.username.trim();
    warnIfProxyNotTrusted(request);
    const ip = resolveClientIp(request, {
      trustProxy: process.env.TRUST_PROXY === "true",
      socketIp: server?.requestIP(request)?.address ?? null,
    });

    // Reserve the attempt before the slow bcrypt check (see loginLimiter.ts).
    const reservation = loginLimiter.reserve(ip, username);
    if (!reservation.ok) {
      set.status = 429;
      set.headers["retry-after"] = String(Math.max(1, Math.ceil(reservation.retryAfterMs / 1000)));
      return { error: "Too many login attempts. Try again shortly." };
    }

    const user = username
      ? await db.query.users.findFirst({
          where: and(eq(users.username, username), isNull(users.archivedAtUTC)),
        })
      : undefined;

    // Unknown and archived users run a dummy bcrypt check so they take as long
    // as a wrong password and get the same generic 401.
    const ok = user
      ? await verifyPassword(body.password, user.passwordHash)
      : await verifyAgainstDummy(body.password);
    if (!user || !ok) {
      set.status = 401;
      return { error: "Invalid credentials" };
    }

    loginLimiter.succeed(reservation);

    const token = issueApiToken(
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

    return {
      token,
      id: user.id,
      username: user.username,
      email: user.email,
      householdId: user.householdId,
      isAdmin: user.isAdmin,
    };
  },
  {
    body: t.Object({
      username: t.String({ minLength: 1, maxLength: 100 }),
      password: t.String({ minLength: 1, maxLength: 255 }),
    }),
    detail: { summary: "Authenticate with username + password" },
  }
);
