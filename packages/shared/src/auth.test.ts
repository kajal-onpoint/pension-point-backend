import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTH_POLICY,
  authPolicySchema,
  checkPassword,
  mfaVerifyRequestSchema,
} from "./index.js";

describe("auth policy", () => {
  it("defaults to the documented timeouts (docs/08 §2)", () => {
    expect(DEFAULT_AUTH_POLICY.idleTimeoutMinutes).toBe(480);
    expect(DEFAULT_AUTH_POLICY.absoluteTimeoutMinutes).toBe(480);
  });

  it("lets a tenant override single fields", () => {
    const p = authPolicySchema.parse({ maxFailedAttempts: 3 });
    expect(p.maxFailedAttempts).toBe(3);
    expect(p.lockoutMinutes).toBe(DEFAULT_AUTH_POLICY.lockoutMinutes);
  });

  it("refuses unsafe overrides", () => {
    expect(authPolicySchema.safeParse({ passwordMinLength: 4 }).success).toBe(false);
    expect(authPolicySchema.safeParse({ maxFailedAttempts: 1000 }).success).toBe(false);
  });
});

describe("checkPassword", () => {
  const policy = DEFAULT_AUTH_POLICY;
  it("accepts a long mixed password", () => {
    expect(checkPassword(policy, "Correct-Horse-42")).toEqual([]);
  });
  it("reports each problem", () => {
    expect(checkPassword(policy, "short")).toEqual([
      "auth.password.tooShort",
      "auth.password.tooFewClasses",
    ]);
    expect(
      checkPassword(policy, "Tmc.Clerk.Health-2026", { username: "tmc.clerk.health" }),
    ).toEqual(["auth.password.containsUsername"]);
  });
});

describe("mfaVerifyRequestSchema", () => {
  it("accepts a 6-digit code or a recovery code, normalising the dash", () => {
    expect(mfaVerifyRequestSchema.parse({ code: "123456" })).toEqual({ code: "123456" });
    expect(mfaVerifyRequestSchema.parse({ recoveryCode: "ABCDE-FGH23" })).toEqual({
      recoveryCode: "abcdefgh23",
    });
  });
  it("rejects anything else", () => {
    expect(mfaVerifyRequestSchema.safeParse({ code: "12345" }).success).toBe(false);
    expect(mfaVerifyRequestSchema.safeParse({ code: "123456", extra: 1 }).success).toBe(false);
  });
});
