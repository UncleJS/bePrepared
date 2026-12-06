import { Elysia } from "elysia";
import { swagger } from "@elysiajs/swagger";
import { cors } from "@elysiajs/cors";
import { logger } from "@beprepared/shared/logger";
import { bearerFromHeader, verifyApiToken } from "./lib/authToken";
import { assertAcceptableAuthSecret, resolveApiAuthSecret } from "./lib/authSecret";
import { setRequestClaims } from "./lib/authContext";
import { db } from "./db/client";
import { users, modules } from "./db/schema";
import { and, eq, isNull } from "drizzle-orm";

import { authRoute } from "./routes/auth";
import { usersRoute } from "./routes/users";
import { householdsRoute } from "./routes/households";
import { modulesRoute } from "./routes/modules";
import { moduleCategoriesRoute } from "./routes/modules/categories";
import { tasksRoute } from "./routes/tasks";
import { inventoryRoute } from "./routes/inventory";
import { equipmentRoute } from "./routes/equipment";
import { maintenanceRoute } from "./routes/maintenance";
import { adminAlertsRoute, alertsRoute } from "./routes/alerts";
import { settingsRoute } from "./routes/settings";
import { planningRoute } from "./routes/planning";
import { shouldRejectBodySize } from "./lib/bodyLimit";
import { exceedsJsonDepth } from "./lib/jsonDepth";
import { isDbUnavailable, withDeadline } from "./lib/dbErrors";

const PORT = Number(process.env.PORT ?? 9995);
const NODE_ENV = (process.env.NODE_ENV ?? "development").toLowerCase();
const IS_PRODUCTION = NODE_ENV === "production";
const AUTH_ENABLED = (process.env.AUTH_ENABLED ?? "true") === "true";
const API_AUTH_SECRET = resolveApiAuthSecret();
const ALLOW_LOCALHOST_CORS_IN_PRODUCTION =
  (process.env.ALLOW_LOCALHOST_CORS_IN_PRODUCTION ?? "false") === "true";
/** Probes answer within this many ms even when the DB hangs. */
const PROBE_DEADLINE_MS = 3_000;
const CORS_ORIGINS = (process.env.CORS_ORIGINS ?? "http://localhost:10092")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

if (AUTH_ENABLED) {
  assertAcceptableAuthSecret(API_AUTH_SECRET, NODE_ENV);
}

if (NODE_ENV === "production" && !AUTH_ENABLED) {
  throw new Error("AUTH_ENABLED=false is not allowed in production.");
}

if (IS_PRODUCTION) {
  if (CORS_ORIGINS.length === 0) {
    throw new Error("CORS_ORIGINS must include at least one explicit origin in production.");
  }
  if (CORS_ORIGINS.includes("*")) {
    throw new Error("CORS_ORIGINS cannot include '*' in production.");
  }
  const hasLocalhostOrigin = CORS_ORIGINS.some((origin) =>
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  );
  if (hasLocalhostOrigin && !ALLOW_LOCALHOST_CORS_IN_PRODUCTION) {
    throw new Error(
      "CORS_ORIGINS contains localhost in production. Set real origins or set ALLOW_LOCALHOST_CORS_IN_PRODUCTION=true intentionally."
    );
  }
}

function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/health" ||
    pathname === "/live" ||
    pathname === "/auth/login" ||
    (!IS_PRODUCTION && pathname.startsWith("/docs"))
  );
}

function applySecurityHeaders(set: { headers: Record<string, string | number> }, pathname: string) {
  set.headers["x-content-type-options"] = "nosniff";
  set.headers["referrer-policy"] = "no-referrer";
  set.headers["x-frame-options"] = "DENY";
  if (!pathname.startsWith("/docs")) {
    set.headers["content-security-policy"] = "default-src 'none'; frame-ancestors 'none'";
  }
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isDuplicateKey(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const mysqlError = error as Error & { code?: string; errno?: number };
  return mysqlError.code === "ER_DUP_ENTRY" || mysqlError.errno === 1062;
}

export function createApp() {
  return (
    new Elysia()
      .onRequest(async ({ request }) => {
        const method = request.method.toUpperCase();
        const mayHaveBody = method === "POST" || method === "PUT" || method === "PATCH";
        if (!mayHaveBody) return;

        const contentType = request.headers.get("content-type");
        const contentLengthHeader = request.headers.get("content-length");
        const transferEncoding = request.headers.get("transfer-encoding");
        let measuredBytes: number | undefined;
        if (
          (contentLengthHeader == null || contentLengthHeader === "") &&
          contentType &&
          !transferEncoding
        ) {
          try {
            measuredBytes = (await request.clone().arrayBuffer()).byteLength;
          } catch {
            return jsonError(413, "Payload too large");
          }
        }
        if (
          shouldRejectBodySize({
            transferEncoding,
            contentLengthHeader,
            contentType,
            measuredBytes,
          })
        ) {
          return jsonError(413, "Payload too large");
        }

        // Deeply nested JSON overflows the stack in the parser/validator (500).
        // The body is at most MAX_BODY_BYTES here, so scanning it is cheap.
        if (contentType?.toLowerCase().includes("json")) {
          let text: string;
          try {
            text = await request.clone().text();
          } catch {
            return jsonError(400, "Unreadable request body");
          }
          if (exceedsJsonDepth(text)) return jsonError(400, "Request body is nested too deeply");
        }
      })
      .derive(({ request }) => {
        if (!AUTH_ENABLED || !API_AUTH_SECRET) return { auth: null };
        const token = bearerFromHeader(request.headers.get("authorization"));
        if (!token) return { auth: null };
        return { auth: verifyApiToken(token, API_AUTH_SECRET) };
      })
      .onBeforeHandle(async ({ request, set, auth }) => {
        const pathname = new URL(request.url).pathname;

        if (!AUTH_ENABLED) return;
        if (isPublicPath(pathname)) return;
        if (!auth) {
          setRequestClaims(request, null);
          set.status = 401;
          return { error: "Unauthorized" };
        }

        const dbUser = await db.query.users.findFirst({
          where: and(eq(users.id, auth.sub), isNull(users.archivedAtUTC)),
        });
        if (!dbUser || dbUser.credentialsVersion !== auth.credentialsVersion) {
          setRequestClaims(request, null);
          set.status = 401;
          return { error: "Unauthorized" };
        }

        setRequestClaims(request, {
          sub: dbUser.id,
          username: dbUser.username,
          householdId: dbUser.householdId,
          isAdmin: dbUser.isAdmin,
          credentialsVersion: dbUser.credentialsVersion,
          iat: auth.iat,
          exp: auth.exp,
        });
      })
      .onAfterHandle(({ request, set }) => {
        applySecurityHeaders(set, new URL(request.url).pathname);
      })
      .onError(({ code, error, set }) => {
        if (isDuplicateKey(error)) {
          set.status = 409;
          return { error: "Conflict" };
        }
        if (code === "VALIDATION" || code === "PARSE" || code === "NOT_FOUND") return;
        if (isDbUnavailable(error)) {
          logger.error("Database unavailable", { err: String(error) });
          set.status = 503;
          set.headers["retry-after"] = "5";
          return { error: "Service unavailable" };
        }
        logger.error("Unhandled API error", { err: String(error) });
        set.status = 500;
        return { error: "Internal error" };
      })
      .use(cors({ origin: CORS_ORIGINS, credentials: true }))
      .use(
        swagger({
          documentation: {
            info: {
              title: "bePrepared API",
              version: "0.1.0",
              description: "Disaster preparedness system — household readiness API",
              license: {
                name: "CC BY-NC-SA 4.0",
                url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
              },
            },
            tags: [
              { name: "auth", description: "Authentication" },
              { name: "users", description: "User management" },
              { name: "households", description: "Household management" },
              { name: "modules", description: "Preparedness modules and guidance" },
              { name: "tasks", description: "Ticksheets and task progression" },
              { name: "inventory", description: "Inventory items and lots" },
              { name: "equipment", description: "Equipment items and battery profiles" },
              { name: "maintenance", description: "Maintenance schedules and events" },
              { name: "alerts", description: "Alert queue management" },
              { name: "settings", description: "Household policies and people profiles" },
              { name: "planning", description: "Effective totals and planning calculations" },
            ],
          },
          path: "/docs",
          swaggerOptions: { tryItOutEnabled: !IS_PRODUCTION },
        })
      )
      .get(
        "/openapi.json",
        () => new Response(null, { status: 307, headers: { location: "/docs/json" } })
      )
      .get("/", () => ({ status: "ok", name: "bePrepared API", version: "0.1.0" }))
      // Liveness: the API process is up and answering. It does not touch the
      // database: the Quadlet kills the container when /live fails, and a
      // restart can't fix a database outage. Requests get 503 meanwhile and the
      // pool reconnects on its own. /health reports database readiness.
      .get("/live", () => ({ status: "ok", ts: new Date().toISOString() }))
      .get("/health", async ({ set }) => {
        try {
          // Query an actual application table — not just SELECT 1 — so the probe
          // verifies: (1) DB connection is alive, (2) migrations have been applied
          // (table exists), and (3) seed data is present (app is ready for users).
          const rows = await withDeadline(
            db.select({ id: modules.id }).from(modules).limit(1),
            PROBE_DEADLINE_MS,
            "readiness DB check"
          );
          if (rows.length === 0) {
            logger.error("Health probe: modules table is empty — seed data missing");
            set.status = 503;
            return { status: "error", detail: "db_not_seeded", ts: new Date().toISOString() };
          }
          return { status: "ok", ts: new Date().toISOString() };
        } catch (err) {
          logger.error("Health probe DB check failed", { err: String(err) });
          set.status = 503;
          return { status: "error", ts: new Date().toISOString() };
        }
      })
      .use(authRoute)
      .use(usersRoute)
      .use(householdsRoute)
      .use(modulesRoute)
      .use(moduleCategoriesRoute)
      .use(tasksRoute)
      .use(inventoryRoute)
      .use(equipmentRoute)
      .use(maintenanceRoute)
      .use(alertsRoute)
      .use(adminAlertsRoute)
      .use(settingsRoute)
      .use(planningRoute)
  );
}

if (import.meta.main) {
  createApp().listen(PORT);
  logger.info("bePrepared API running", { url: `http://localhost:${PORT}` });
  logger.info("Swagger UI", { url: `http://localhost:${PORT}/docs` });
  logger.info("OpenAPI JSON", { url: `http://localhost:${PORT}/openapi.json` });
}
