import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import type { PoolConnection } from "mysql2";
import * as schema from "./schema";

export const pool = await mysql.createPool({
  host: process.env.DB_HOST ?? "127.0.0.1",
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  // Read and write JS Dates as UTC, whatever the process TZ is. The default
  // ("local") wrote 2026-03-20T00:00Z as 2026-03-19 when TZ was west of UTC.
  timezone: "Z",
});

// Session time zone UTC on every new connection, so NOW()/CURRENT_TIMESTAMP
// and TIMESTAMP columns never depend on the server's zone. Queries queue
// behind this on the same connection, so it always runs first.
// A connection whose SET fails is destroyed, so it never serves queries in
// the server's zone.
pool.pool.on("connection", (conn: PoolConnection) => {
  conn.query("SET time_zone = '+00:00'", (err) => {
    if (!err) return;
    console.error("[db] could not set session time_zone to UTC:", err.message);
    conn.destroy();
  });
});

export const db = drizzle(pool, { schema, mode: "default" });
export type DB = typeof db;
