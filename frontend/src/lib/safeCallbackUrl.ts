const DUMMY_ORIGIN = "http://callback.invalid";

/**
 * Same-app paths only: a single leading slash, never protocol-relative.
 *
 * Browsers strip tab, CR and LF while parsing URLs, so "/\t/evil.com" becomes
 * "//evil.com". Reject every control character, then resolve against a dummy
 * origin and require the result to stay on it.
 */
export function safeCallbackUrl(raw: string | null | undefined, fallback = "/dashboard"): string {
  if (!raw) return fallback;
  if (!raw.startsWith("/")) return fallback;
  if (hasControlChar(raw)) return fallback;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  if (raw.includes("://") || raw.includes("\\")) return fallback;
  let resolved: URL;
  try {
    resolved = new URL(raw, DUMMY_ORIGIN);
  } catch {
    return fallback;
  }
  if (resolved.origin !== DUMMY_ORIGIN) return fallback;
  if (resolved.pathname === "/login") return fallback;
  return raw;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}
