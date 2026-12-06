// ISO-8601 datetime / date validation (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss[.sss]Z)
const ISO8601_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z)?$/;

/**
 * Which column type a date is written to. Each kind has an accepted range:
 * - "date" (MariaDB DATE): 1900-01-01 .. 2199-12-31, a sane window for
 *   acquired/expiry/due dates. The column itself takes 1000..9999.
 * - "timestamp" (MariaDB TIMESTAMP): 1970-01-02 .. 2105-12-31. The column only
 *   holds 1970-01-01 00:00:01 .. 2106-02-07 (UTC); one day of margin on both ends.
 */
export type DateKind = "date" | "timestamp";

const RANGES: Record<DateKind, { min: Date; max: Date; label: string }> = {
  date: {
    min: new Date("1900-01-01T00:00:00.000Z"),
    max: new Date("2199-12-31T23:59:59.999Z"),
    label: "1900-01-01 and 2199-12-31",
  },
  timestamp: {
    min: new Date("1970-01-02T00:00:00.000Z"),
    max: new Date("2105-12-31T23:59:59.999Z"),
    label: "1970-01-02 and 2105-12-31",
  },
};

/** Thrown for any invalid date input; routes map it to a 400. */
export class DateValidationError extends Error {}

/** A copy of `date` moved by whole UTC days (never local days, so DST and TZ can't shift it). */
export function addUTCDays(date: Date, days: number): Date {
  const out = new Date(date);
  out.setUTCDate(out.getUTCDate() + days);
  return out;
}

/** Throws a DateValidationError when `date` is outside the accepted range for `kind`. */
export function assertDateInRange(date: Date, fieldName: string, kind: DateKind = "date"): Date {
  const range = RANGES[kind];
  if (isNaN(date.getTime()) || date < range.min || date > range.max) {
    throw new DateValidationError(`${fieldName} must be between ${range.label}`);
  }
  return date;
}

/**
 * Parse a strict ISO-8601 date or UTC timestamp.
 * Impossible calendar values (2026-02-30, 2026-04-31, T24:00:00Z) are rejected
 * instead of rolling over to the next day/month, and the result must lie in the
 * range for `kind` (see DateKind). An empty string is invalid, never "no value".
 */
export function parseISODate(value: string, fieldName: string, kind: DateKind = "date"): Date {
  const m = ISO8601_RE.exec(value);
  if (!m) {
    throw new DateValidationError(
      `${fieldName} must be ISO-8601 format (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ)`
    );
  }
  const d = new Date(value);
  if (isNaN(d.getTime())) {
    throw new DateValidationError(`${fieldName} is not a valid date`);
  }
  const [, y, mo, day, h, mi, s] = m;
  const sameDay =
    d.getUTCFullYear() === Number(y) &&
    d.getUTCMonth() + 1 === Number(mo) &&
    d.getUTCDate() === Number(day);
  const sameTime =
    h === undefined ||
    (d.getUTCHours() === Number(h) &&
      d.getUTCMinutes() === Number(mi) &&
      d.getUTCSeconds() === Number(s));
  if (!sameDay || !sameTime) {
    throw new DateValidationError(`${fieldName} is not a valid date`);
  }
  return assertDateInRange(d, fieldName, kind);
}

/** parseISODate for an optional field: undefined stays undefined; "" is invalid. */
export function optionalISODate(
  value: string | undefined,
  fieldName: string,
  kind: DateKind = "date"
): Date | undefined {
  if (value === undefined) return undefined;
  return parseISODate(value, fieldName, kind);
}
