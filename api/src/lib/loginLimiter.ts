/**
 * In-memory attempt limiting for password checks (login, current-password).
 *
 * Login design:
 * - Pair bucket (client IP + username): tight limit (default 5 per window).
 *   This is what stops a single client guessing one account's password.
 * - IP bucket: a looser limit (default 50 per window) across all usernames, so
 *   one client can't spray many accounts. Skipped when the client address is
 *   unknown: then it would be one bucket for everybody.
 * - Username bucket: a much higher limit (default 100 per window) across all
 *   clients, to slow distributed guessing.
 * - A client that logged in successfully as that user recently ("known good"
 *   pair) skips the IP and username buckets. So an attacker can't lock the real
 *   user out from their usual IP, even when all clients share one address
 *   (a reverse proxy without TRUST_PROXY=true). The pair bucket always applies.
 *
 * Attempts are reserved before the (slow) password check, so parallel requests
 * can't all slip past the limit while bcrypt runs. A successful check refunds
 * the reservation and resets the pair bucket; a failed one keeps it.
 */

export type Bucket = { key: string; max: number };

export type Reservation = { ok: true; keys: string[] };
export type Rejection = { ok: false; retryAfterMs: number };

type Window = { count: number; resetAt: number };

const DEFAULT_MAX_ENTRIES = 50_000;

/** Fixed-window counters keyed by string, with reserve/refund semantics. */
export class AttemptLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = DEFAULT_MAX_ENTRIES
  ) {}

  /**
   * Check every bucket and, only if all are under their limit, count one
   * attempt in each. Synchronous, so no other request can interleave between
   * the check and the increment.
   */
  reserve(buckets: Bucket[]): Reservation | Rejection {
    const now = this.now();
    let retryAfterMs = 0;
    for (const bucket of buckets) {
      const entry = this.live(bucket.key, now);
      if (entry && entry.count >= bucket.max) {
        retryAfterMs = Math.max(retryAfterMs, entry.resetAt - now);
      }
    }
    if (retryAfterMs > 0) return { ok: false, retryAfterMs };

    for (const bucket of buckets) {
      const entry = this.live(bucket.key, now);
      if (entry) {
        entry.count += 1;
      } else {
        this.windows.set(bucket.key, { count: 1, resetAt: now + this.windowMs });
      }
    }
    this.enforceSize(now);
    return { ok: true, keys: buckets.map((b) => b.key) };
  }

  /** Give back one reserved attempt (e.g. the check succeeded). */
  refund(key: string): void {
    const entry = this.live(key, this.now());
    if (!entry) return;
    entry.count -= 1;
    if (entry.count <= 0) this.windows.delete(key);
  }

  reset(key: string): void {
    this.windows.delete(key);
  }

  count(key: string): number {
    return this.live(key, this.now())?.count ?? 0;
  }

  clear(): void {
    this.windows.clear();
  }

  prune(): void {
    const now = this.now();
    for (const [key, entry] of this.windows) {
      if (entry.resetAt <= now) this.windows.delete(key);
    }
  }

  get size(): number {
    return this.windows.size;
  }

  private live(key: string, now: number): Window | undefined {
    const entry = this.windows.get(key);
    if (!entry) return undefined;
    if (entry.resetAt <= now) {
      this.windows.delete(key);
      return undefined;
    }
    return entry;
  }

  private enforceSize(now: number): void {
    if (this.windows.size <= this.maxEntries) return;
    for (const [key, entry] of this.windows) {
      if (entry.resetAt <= now) this.windows.delete(key);
    }
    // Still too big (e.g. a username spray): drop the oldest windows first.
    for (const key of this.windows.keys()) {
      if (this.windows.size <= this.maxEntries) break;
      this.windows.delete(key);
    }
  }
}

export type LoginLimiterOptions = {
  windowMs: number;
  pairMax: number;
  ipMax: number;
  userMax: number;
  knownGoodTtlMs: number;
  now?: () => number;
  maxEntries?: number;
};

export type LoginTicket = { ip: string; user: string };

export function normalizeLoginUsername(username: string): string {
  return username.trim().toLowerCase();
}

/** Login-specific policy on top of AttemptLimiter (see the module comment). */
export class LoginLimiter {
  private readonly attempts: AttemptLimiter;
  private readonly knownGood = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly opts: LoginLimiterOptions) {
    this.now = opts.now ?? Date.now;
    this.attempts = new AttemptLimiter(opts.windowMs, this.now, opts.maxEntries);
  }

  /** `ip` is null when the client address is unknown; those share the pair buckets. */
  reserve(
    ip: string | null,
    username: string
  ): (Reservation & { ticket: LoginTicket }) | Rejection {
    const ticket: LoginTicket = { ip: ip ?? "unknown", user: normalizeLoginUsername(username) };
    const buckets: Bucket[] = [{ key: pairKey(ticket), max: this.opts.pairMax }];
    if (!this.isKnownGood(ticket)) {
      if (ip !== null) buckets.push({ key: `ip:${ticket.ip}`, max: this.opts.ipMax });
      buckets.push({ key: `user:${ticket.user}`, max: this.opts.userMax });
    }
    const result = this.attempts.reserve(buckets);
    return result.ok ? { ...result, ticket } : result;
  }

  /** The password was right: forget this pair's failures and refund the rest. */
  succeed(reservation: Reservation & { ticket: LoginTicket }): void {
    const pair = pairKey(reservation.ticket);
    for (const key of reservation.keys) {
      if (key === pair) this.attempts.reset(key);
      else this.attempts.refund(key);
    }
    this.knownGood.delete(pair);
    this.knownGood.set(pair, this.now() + this.opts.knownGoodTtlMs);
    const max = this.opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
    for (const key of this.knownGood.keys()) {
      if (this.knownGood.size <= max) break;
      this.knownGood.delete(key);
    }
  }

  count(key: string): number {
    return this.attempts.count(key);
  }

  clear(): void {
    this.attempts.clear();
    this.knownGood.clear();
  }

  prune(): void {
    this.attempts.prune();
    const now = this.now();
    for (const [key, expiresAt] of this.knownGood) {
      if (expiresAt <= now) this.knownGood.delete(key);
    }
  }

  private isKnownGood(ticket: LoginTicket): boolean {
    const expiresAt = this.knownGood.get(pairKey(ticket));
    if (expiresAt === undefined) return false;
    if (expiresAt <= this.now()) {
      this.knownGood.delete(pairKey(ticket));
      return false;
    }
    return true;
  }
}

function pairKey(ticket: LoginTicket): string {
  return `pair:${ticket.ip}|${ticket.user}`;
}

/**
 * Client IP for rate limiting.
 *
 * With TRUST_PROXY=true the API sits behind exactly one reverse proxy, which
 * appends the address it saw to X-Forwarded-For. Only that rightmost entry is
 * trustworthy; everything to its left was sent by the client and can be forged.
 * Otherwise the socket address is used (null when unknown).
 */
export function resolveClientIp(
  request: Request,
  opts: { trustProxy: boolean; socketIp?: string | null }
): string | null {
  if (opts.trustProxy) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const parts = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const last = parts[parts.length - 1];
      if (last) return last;
    }
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) return realIp;
  }
  return opts.socketIp?.trim() || null;
}

export function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
