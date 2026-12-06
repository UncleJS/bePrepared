/**
 * Error codes that mean the database could not be reached or stopped
 * answering, as opposed to a bad query. The API reports these as 503 so
 * clients and probes can tell an outage from a bug.
 */
const DB_UNAVAILABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "PROTOCOL_CONNECTION_LOST",
  "PROTOCOL_SEQUENCE_TIMEOUT",
  "ER_CON_COUNT_ERROR",
  "ER_SERVER_SHUTDOWN",
]);

export function isDbUnavailable(error: unknown): boolean {
  for (let e = error, hops = 0; e && hops < 4; hops++) {
    if (typeof e !== "object") return false;
    const err = e as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof err.code === "string" && DB_UNAVAILABLE_CODES.has(err.code)) return true;
    if (typeof err.message === "string" && /connection is in closed state/i.test(err.message))
      return true;
    e = err.cause;
  }
  return false;
}

/**
 * Resolve `promise`, or reject after `ms` milliseconds. Used to bound probes
 * so a hung dependency makes them fail fast instead of hanging.
 */
export function withDeadline<T>(promise: Promise<T>, ms: number, label = "operation"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(`${label} timed out after ${ms} ms`), { code: "ETIMEDOUT" }));
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
