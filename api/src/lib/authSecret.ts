const PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-random-secret",
  "changeme",
  "secret",
  "password",
]);

const TEST_ONLY_SECRETS = new Set(["e2e-auth-secret"]);

const MIN_SECRET_LENGTH = 32;

/**
 * API_AUTH_SECRET, falling back to AUTH_SECRET when it is unset *or empty*.
 * `.env.example` ships `API_AUTH_SECRET=` (empty), so `??` would pick "" and
 * the API would refuse to start.
 */
export function resolveApiAuthSecret(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.API_AUTH_SECRET?.trim() || env.AUTH_SECRET?.trim() || undefined;
}

export function assertAcceptableAuthSecret(secret: string | undefined, nodeEnv: string): void {
  if (!secret || !secret.trim()) {
    throw new Error("API auth is enabled but API_AUTH_SECRET/AUTH_SECRET is not set.");
  }

  if (nodeEnv.toLowerCase() === "test") return;

  const normalized = secret.trim().toLowerCase();
  if (PLACEHOLDER_SECRETS.has(normalized) || TEST_ONLY_SECRETS.has(normalized)) {
    throw new Error(
      "API_AUTH_SECRET/AUTH_SECRET is a known placeholder and cannot be used outside test."
    );
  }

  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `API_AUTH_SECRET/AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`
    );
  }
}
