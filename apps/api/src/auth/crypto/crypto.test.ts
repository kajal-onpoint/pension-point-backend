import { describe, expect, it } from "vitest";
import { dummyHash, hashPassword, needsRehash, verifyPassword } from "./password";
import {
  generateRecoveryCodes,
  normaliseRecoveryCode,
  open,
  randomToken,
  seal,
  signJwt,
  verifyJwt,
} from "./tokens";
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  hotp,
  otpauthUri,
  totpAt,
  verifyTotp,
} from "./totp";

// RFC 6238 Appendix B: SHA1 seed "12345678901234567890", 8-digit codes.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));
const RFC_VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP", () => {
  it("matches the RFC 6238 SHA1 test vectors", () => {
    for (const [t, code] of RFC_VECTORS) expect(totpAt(RFC_SECRET, t * 1000, 8)).toBe(code);
  });

  it("matches the RFC 4226 HOTP vectors", () => {
    const secret = Buffer.from("12345678901234567890");
    expect([0, 1, 2, 9].map((c) => hotp(secret, c))).toEqual([
      "755224",
      "287082",
      "359152",
      "520489",
    ]);
  });

  it("round-trips base32", () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(s))).toBe(s);
  });

  it("accepts ±1 step, refuses further drift and replays", () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_000_000;
    const code = totpAt(secret, now);
    const step = verifyTotp(secret, code, now);
    expect(step).not.toBeNull();
    expect(verifyTotp(secret, totpAt(secret, now - 30_000), now)).not.toBeNull();
    expect(verifyTotp(secret, totpAt(secret, now - 90_000), now)).toBeNull();
    expect(verifyTotp(secret, code, now, { lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
  });

  it("builds an otpauth URI without extra PII", () => {
    const uri = otpauthUri({ issuer: "TMC Pension Point", account: "tmc.clerk", secret: "ABC" });
    expect(uri).toBe(
      "otpauth://totp/TMC%20Pension%20Point%3Atmc.clerk?secret=ABC&issuer=TMC+Pension+Point&algorithm=SHA1&digits=6&period=30",
    );
  });
});

describe("JWT", () => {
  const key = Buffer.alloc(32, 7);
  const now = 1_800_000_000_000;
  it("verifies its own tokens until expiry", () => {
    const t = signJwt({ sub: "u", exp: now / 1000 + 60 }, key);
    expect(verifyJwt(t, key, now)).toMatchObject({ sub: "u" });
    expect(verifyJwt(t, key, now + 61_000)).toBeNull();
  });
  it("rejects a tampered body, another key and alg=none", () => {
    const t = signJwt({ sub: "u", exp: now / 1000 + 60 }, key);
    const [h, , s] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "admin", exp: now / 1000 + 60 })).toString(
      "base64url",
    );
    expect(verifyJwt(`${h}.${forged}.${s}`, key, now)).toBeNull();
    expect(verifyJwt(t, Buffer.alloc(32, 8), now)).toBeNull();
    const none = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    expect(verifyJwt(`${none}.${forged}.`, key, now)).toBeNull();
  });
});

describe("secret box", () => {
  it("round-trips and detects tampering", () => {
    const key = Buffer.alloc(32, 1);
    const sealed = seal("JBSWY3DPEHPK3PXP", key);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(open(sealed, key)).toBe("JBSWY3DPEHPK3PXP");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => open(parts.join("."), key)).toThrow();
    expect(() => open(sealed, Buffer.alloc(32, 2))).toThrow();
  });
});

describe("recovery codes and tokens", () => {
  it("generates ten distinct readable codes", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normaliseRecoveryCode(" ABCDE-FGHJK ")).toBe("abcdefghjk");
  });
  it("makes url-safe random tokens", () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("argon2id", () => {
  it("hashes with argon2id and verifies", async () => {
    const h = await hashPassword("Correct-Horse-42");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(needsRehash(h)).toBe(false);
    expect(await verifyPassword(h, "Correct-Horse-42")).toBe(true);
    expect(await verifyPassword(h, "wrong")).toBe(false);
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
    expect(await verifyPassword(await dummyHash(), "x")).toBe(false);
  });
  it("flags weaker or foreign hashes for rehash", () => {
    expect(needsRehash("$argon2id$v=19$m=4096,t=3,p=1$abc$def")).toBe(true);
    expect(needsRehash("$2b$10$bcrypt")).toBe(true);
  });
});
