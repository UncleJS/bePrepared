import { t } from "elysia";

type MutableSetStatus = { status?: number | string };

export const NO_FIELDS_TO_UPDATE = "No fields to update";

/** True when `body` has at least one key whose value is not undefined. */
export function hasDefinedValues(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  return Object.values(body as Record<string, unknown>).some((v) => v !== undefined);
}

/**
 * Guard for PATCH handlers: an empty body (`{}` or only undefined values) is a
 * 400 "No fields to update", the same answer /users/me gives. Without it the
 * ORM throws "No values to set" and the request fails with a 500.
 * Returns the error body to send, or null when there is something to update.
 */
export function rejectEmptyPatch(body: unknown, set: MutableSetStatus): { error: string } | null {
  if (hasDefinedValues(body)) return null;
  set.status = 400;
  return { error: NO_FIELDS_TO_UPDATE };
}

/** Lower-case words joined by single hyphens: "first-aid", "water2". */
export const SLUG_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*$";
const SLUG_RE = new RegExp(SLUG_PATTERN);

export function isValidSlug(value: string, maxLength = 100): boolean {
  return value.length > 0 && value.length <= maxLength && SLUG_RE.test(value);
}

/** Schema for a slug column (varchar(100) unless told otherwise). */
export function slugSchema(maxLength = 100) {
  return t.String({ minLength: 1, maxLength, pattern: SLUG_PATTERN });
}

/**
 * Schema for a slug that must already exist (a category reference) or that a
 * PATCH may resend unchanged. Only the length is checked here: rows created
 * before slugs were validated may not match SLUG_PATTERN, and must stay
 * usable. A PATCH checks a changed slug with slugPatchError.
 */
export function existingSlugSchema(maxLength = 100) {
  return t.String({ minLength: 1, maxLength });
}

/** Error for a PATCH slug: null when it is unchanged or a valid new slug. */
export function slugPatchError(
  next: string | undefined,
  current: string | null | undefined,
  maxLength = 100
): string | null {
  if (next === undefined || next === current || isValidSlug(next, maxLength)) return null;
  return "slug must be lowercase letters, digits and single hyphens (e.g. water-bottles)";
}

/** Body keys holding names/titles/slugs: trimmed before validation, so "   " fails minLength. */
const TRIMMED_KEYS = ["name", "title", "slug", "categorySlug"] as const;

/**
 * Elysia transform hook (runs before schema validation): trims name-like
 * fields in the body so whitespace-only values are rejected by minLength: 1
 * and stored names carry no stray leading/trailing spaces.
 */
export function trimNameFields({ body }: { body: unknown }): void {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  for (const key of TRIMMED_KEYS) {
    const value = record[key];
    if (typeof value === "string") record[key] = value.trim();
  }
}

/** True when any string in `value` (deeply) contains a NUL character. */
export function containsNulByte(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (typeof value === "string") return value.includes("\u0000");
  if (Array.isArray(value)) return value.some((v) => containsNulByte(v, depth + 1));
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.includes("\u0000") || containsNulByte(v, depth + 1)) return true;
    }
  }
  return false;
}

/** Elysia beforeHandle hook: 400 when body, query or params contain a NUL character. */
export function rejectNulBytes({
  body,
  query,
  params,
  set,
}: {
  body?: unknown;
  query?: unknown;
  params?: unknown;
  set: MutableSetStatus;
}): { error: string } | undefined {
  if (containsNulByte(body) || containsNulByte(query) || containsNulByte(params)) {
    set.status = 400;
    return { error: "Input must not contain NUL characters" };
  }
  return undefined;
}

/**
 * True when `value` fits a DECIMAL(precision, scale) column exactly: no more
 * than `scale` decimal places (so 0.000001 is not silently stored as 0.00)
 * and no more than precision - scale integer digits.
 */
export function fitsDecimal(value: number, precision: number, scale: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (Number(value.toFixed(scale)) !== value) return false;
  const maxAbs = 10 ** (precision - scale) - 10 ** -scale;
  return Math.abs(value) <= maxAbs + 1e-9;
}

/**
 * Check several DECIMAL fields at once. `fields` maps field name to
 * [value, precision, scale]; undefined/null values are skipped.
 * Returns an error message for the first field that doesn't fit, else null.
 */
export function decimalFieldsError(
  fields: Record<string, [number | null | undefined, number, number]>
): string | null {
  for (const [name, [value, precision, scale]] of Object.entries(fields)) {
    if (value == null) continue;
    if (!fitsDecimal(value, precision, scale)) {
      return `${name} must have at most ${scale} decimal places and ${precision - scale} integer digits`;
    }
  }
  return null;
}

/** Largest value of a DECIMAL(10,2) column. */
export const DECIMAL_10_2_MAX = 99999999.99;
/** Largest value of a DECIMAL(10,4) column. */
export const DECIMAL_10_4_MAX = 999999.9999;
