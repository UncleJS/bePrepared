/**
 * Plain calendar-date helpers for yyyy-MM-dd values.
 *
 * A calendar date has no time zone, so everything here works on integer
 * year/month/day fields. UTC Date values are used only to count days and find the
 * weekday; it never converts through the viewer's local zone, so a date can
 * never drift by one day. No locale formatting is used anywhere.
 */

export interface PlainDate {
  year: number;
  /** 1-12 */
  month: number;
  /** 1-31 */
  day: number;
}

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Weekday column headers, Monday first (ISO 8601 week). */
export const WEEKDAYS = [
  { short: "Mo", long: "Monday" },
  { short: "Tu", long: "Tuesday" },
  { short: "We", long: "Wednesday" },
  { short: "Th", long: "Thursday" },
  { short: "Fr", long: "Friday" },
  { short: "Sa", long: "Saturday" },
  { short: "Su", long: "Sunday" },
] as const;

/** A UTC Date for y-m-d. setUTCFullYear avoids Date.UTC's 0-99 -> 1900-1999 mapping. */
function utcDate(year: number, month: number, day: number): Date {
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  return dt;
}

export function daysInMonth(year: number, month: number): number {
  return utcDate(year, month + 1, 0).getUTCDate();
}

/** Strictly parse yyyy-MM-dd; returns null for malformed or impossible dates (e.g. 2026-02-30). */
export function parsePlainDate(value: string): PlainDate | null {
  const m = ISO_DATE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

const pad = (n: number, len = 2) => String(n).padStart(len, "0");

export function formatPlainDate(d: PlainDate): string {
  return `${pad(d.year, 4)}-${pad(d.month)}-${pad(d.day)}`;
}

/** yyyy-MM label for a month heading. */
export function formatYearMonth(year: number, month: number): string {
  return `${pad(year, 4)}-${pad(month)}`;
}

function toEpochDay(d: PlainDate): number {
  return utcDate(d.year, d.month, d.day).getTime() / DAY_MS;
}

function fromEpochDay(n: number): PlainDate {
  const dt = new Date(n * DAY_MS);
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

export function addDays(d: PlainDate, days: number): PlainDate {
  return fromEpochDay(toEpochDay(d) + days);
}

/** Add months, clamping the day to the target month's length (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(d: PlainDate, months: number): PlainDate {
  const total = d.year * 12 + (d.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (((total % 12) + 12) % 12) + 1;
  return { year, month, day: Math.min(d.day, daysInMonth(year, month)) };
}

/** 0 = Monday … 6 = Sunday */
export function isoWeekdayIndex(d: PlainDate): number {
  return (utcDate(d.year, d.month, d.day).getUTCDay() + 6) % 7;
}

export function samePlainDate(a: PlainDate | null, b: PlainDate | null): boolean {
  return !!a && !!b && a.year === b.year && a.month === b.month && a.day === b.day;
}

/** Today's calendar date in the viewer's own time zone (the wall-calendar date they see). */
export function todayPlainDate(now: Date = new Date()): PlainDate {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

/**
 * Weeks (Monday-first) covering the given month. Days outside the month are
 * included so every row has 7 cells; callers can mark them as outside.
 */
export function monthGrid(year: number, month: number): PlainDate[][] {
  const first: PlainDate = { year, month, day: 1 };
  const start = addDays(first, -isoWeekdayIndex(first));
  const last: PlainDate = { year, month, day: daysInMonth(year, month) };
  const end = addDays(last, 6 - isoWeekdayIndex(last));
  const weeks: PlainDate[][] = [];
  for (let n = toEpochDay(start); n <= toEpochDay(end); n += 7) {
    weeks.push(Array.from({ length: 7 }, (_, i) => fromEpochDay(n + i)));
  }
  return weeks;
}
