/**
 * Opaque tokens, HS256 access JWTs, recovery codes and the secret box for MFA secrets.
 * node:crypto only. Keys come from the environment (see auth.config.ts), never from code.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// ---- Access tokens (HS256 JWT) ----

export interface AccessClaims {
  /** user id */
  sub: string;
  /** tenant id; checked against the host-resolved tenant on every request */
  tid: string;
  /** session id */
  sid: string;
  /** issued at / expires (seconds) */
  iat: number;
  exp: number;
}

const JWT_HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

export function signJwt(claims: object, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = createHmac("sha256", key).update(`${JWT_HEADER}.${body}`).digest("base64url");
  return `${JWT_HEADER}.${body}.${sig}`;
}

/** Verifies signature, algorithm and expiry. Returns the claims or null. */
export function verifyJwt<T extends { exp: number }>(
  token: string,
  key: Buffer,
  nowMs: number,
): T | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, b, s] = parts as [string, string, string];
  if (h !== JWT_HEADER) return null;
  const expected = createHmac("sha256", key).update(`${h}.${b}`).digest("base64url");
  if (!safeEqual(expected, s)) return null;
  let claims: T;
  try {
    claims = JSON.parse(Buffer.from(b, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) return null;
  return claims;
}

// ---- Recovery codes ----

/** No 0/1/o/l/i to avoid misreading. */
const RC_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Ten codes shown as xxxxx-xxxxx. Store only sha256 of the dash-less form. */
export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let c = "";
    for (let j = 0; j < 10; j++) c += RC_ALPHABET[randomInt(RC_ALPHABET.length)];
    codes.push(`${c.slice(0, 5)}-${c.slice(5)}`);
  }
  return codes;
}

export function normaliseRecoveryCode(code: string): string {
  return code.trim().toLowerCase().replace("-", "");
}

// ---- Secret box (AES-256-GCM) for MFA secrets at rest ----

/** Output: v1.<iv>.<tag>.<ciphertext>, base64url parts. */
export function seal(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), ct]
    .map((x) => (typeof x === "string" ? x : x.toString("base64url")))
    .join(".");
}

export function open(sealed: string, key: Buffer): string {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || ct === undefined) throw new Error("Unsupported sealed value");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString(
    "utf8",
  );
}
