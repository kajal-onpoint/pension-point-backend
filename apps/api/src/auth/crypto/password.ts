/**
 * argon2id password hashing (CLAUDE.md §3). Parameters follow the OWASP Password Storage
 * Cheat Sheet minimum for argon2id (19 MiB, t=2, p=1); the encoded hash carries them, so
 * raising them later only affects new hashes and `needsRehash` upgrades old ones on login.
 */
import { Algorithm, hash, verify } from "@node-rs/argon2";

const PARAMS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, PARAMS);
}

export async function verifyPassword(encoded: string, password: string): Promise<boolean> {
  try {
    return await verify(encoded, password);
  } catch {
    return false;
  }
}

export function needsRehash(encoded: string): boolean {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(encoded);
  if (!m) return true;
  return (
    Number(m[1]) < PARAMS.memoryCost ||
    Number(m[2]) < PARAMS.timeCost ||
    Number(m[3]) !== PARAMS.parallelism
  );
}

/**
 * A fixed hash to verify against when the username does not exist, so a failed login takes
 * the same time whether or not the account exists (no user enumeration by timing).
 */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword("pension-point-timing-equaliser");
  return dummy;
}
