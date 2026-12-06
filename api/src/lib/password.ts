/** bcrypt cost for every stored password hash (seeds use the same cost). */
export const BCRYPT_COST = 12;

type Bcrypt = typeof import("bcryptjs");

// Imported dynamically to keep the API's Bun bundle clean.
async function bcrypt(): Promise<Bcrypt> {
  return (await import("bcryptjs")) as Bcrypt;
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return (await bcrypt()).compare(plain, hash);
}

export async function hashPassword(plain: string): Promise<string> {
  return (await bcrypt()).hash(plain, BCRYPT_COST);
}

let dummyHash: Promise<string> | null = null;

/**
 * Burn the same bcrypt time as a real check when there is no usable account
 * (unknown or archived user), so response timing doesn't reveal which
 * usernames exist. The dummy hash is made once, lazily, at the same cost.
 * Always resolves to false.
 */
export async function verifyAgainstDummy(plain: string): Promise<false> {
  dummyHash ??= hashPassword(`dummy-${crypto.randomUUID()}`);
  await verifyPassword(plain, await dummyHash);
  return false;
}
