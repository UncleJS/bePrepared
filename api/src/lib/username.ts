/**
 * Usernames: trimmed, then ASCII letters, digits, dot, underscore and hyphen,
 * 3-64 characters. This rules out lookalike Unicode ("аdmin" with a Cyrillic
 * "а"), markup and invisible padding. The DB column allows 100 characters, so
 * existing names stay valid at the storage level.
 */
export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,64}$/;

export const USERNAME_RULE =
  "Username must be 3-64 characters: letters A-Z, digits, '.', '_' or '-'.";

export type UsernameResult = { ok: true; value: string } | { ok: false; error: string };

export function normalizeUsername(raw: string): UsernameResult {
  const value = raw.trim();
  if (!USERNAME_PATTERN.test(value)) return { ok: false, error: USERNAME_RULE };
  return { ok: true, value };
}
