import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import type { PoolConnection } from "mysql2";
import * as schema from "./schema";

function positiveIntEnv(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Default longest a single query may run (ms). Override with DB_QUERY_TIMEOUT_MS. */
export const DB_QUERY_TIMEOUT_MS = positiveIntEnv("DB_QUERY_TIMEOUT_MS", 10_000);

let queryTimeoutMs = DB_QUERY_TIMEOUT_MS;

/**
 * Change the query timeout for queries started from now on; 0 turns it off.
 * For one-off jobs (migrations, backfills) whose statements may legitimately
 * run long. The API server keeps the default.
 */
export function setDbQueryTimeout(ms: number) {
  queryTimeoutMs = Math.max(0, Math.floor(ms));
}

/** Longest a new connection may take to open (ms). Override with DB_CONNECT_TIMEOUT_MS. */
export const DB_CONNECT_TIMEOUT_MS = positiveIntEnv("DB_CONNECT_TIMEOUT_MS", 5_000);

export const pool = await mysql.createPool({
  host: process.env.DB_HOST ?? "127.0.0.1",
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  // Fail fast when the server can't be reached, instead of waiting for the
  // OS TCP timeout.
  connectTimeout: DB_CONNECT_TIMEOUT_MS,
  // Read and write JS Dates as UTC, whatever the process TZ is. The default
  // ("local") wrote 2026-03-20T00:00Z as 2026-03-19 when TZ was west of UTC.
  timezone: "Z",
});

type TimedCommand = {
  sql?: unknown;
  queryTimeout?: unknown;
  timeout?: number;
  onResult?: (err: (Error & { code?: string }) | null, ...rest: unknown[]) => void;
};

/**
 * Give every query and prepared-statement run on `conn` a default inactivity
 * timeout. Without one, a hung server (paused container, dead network) made
 * each request wait forever and kept the connection busy. On timeout the
 * connection is destroyed and leaves the pool: its socket is in an unknown
 * state, and a late reply must not be read as the answer to the next query.
 *
 * mysql2 has no pool-wide query timeout, and drizzle never sets the per-query
 * `timeout` option, so this hooks the connection's command queue. The timer
 * starts when the command runs, not while it waits in the queue.
 *
 * Query and Execute commands are recognised by their fields (an `sql` string
 * and a `queryTimeout` slot, which no other mysql2 command has), not by class
 * name: the production build is minified and renames mysql2's classes.
 * A command without a callback (a streaming query) reports through events,
 * so it gets the timeout but its result handler is left alone.
 */
function applyQueryTimeout(conn: PoolConnection) {
  const target = conn as unknown as { addCommand: (cmd: TimedCommand) => unknown };
  const addCommand = target.addCommand.bind(conn);
  target.addCommand = (cmd: TimedCommand) => {
    const ms = queryTimeoutMs;
    const isQuery = typeof cmd.sql === "string" && "queryTimeout" in cmd;
    if (isQuery && cmd.timeout === undefined && ms > 0) {
      cmd.timeout = ms;
      const onResult = cmd.onResult;
      if (typeof onResult === "function") {
        cmd.onResult = (err, ...rest) => {
          if (err?.code === "PROTOCOL_SEQUENCE_TIMEOUT") {
            console.error(`[db] query timed out after ${ms} ms; dropping the connection`);
            conn.destroy();
          }
          onResult(err, ...rest);
        };
      }
    }
    return addCommand(cmd);
  };
}

// Session time zone UTC on every new connection, so NOW()/CURRENT_TIMESTAMP
// and TIMESTAMP columns never depend on the server's zone. Queries queue
// behind this on the same connection, so it always runs first.
// A connection whose SET fails is destroyed, so it never serves queries in
// the server's zone.
pool.pool.on("connection", (conn: PoolConnection) => {
  applyQueryTimeout(conn);
  conn.query("SET time_zone = '+00:00'", (err) => {
    if (!err) return;
    console.error("[db] could not set session time_zone to UTC:", err.message);
    conn.destroy();
  });
});

export const db = drizzle(pool, { schema, mode: "default" });
export type DB = typeof db;
