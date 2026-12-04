import { describe, expect, it } from "vitest";
import { resolveActor, validate } from "./audit.service";
import { actionNeedsReason, maskAccount, redact } from "./redact";

describe("redact", () => {
  it("removes secrets, full Aadhaar and masks bank accounts, recursively", () => {
    expect(
      redact({
        name: "Synthetic Person",
        password: "x",
        passwordHash: "y",
        totp_secret: "z",
        refresh_token: "t",
        aadhaar: "123412341234",
        aadhaar_last4: "1234",
        bank: { account_no: "0012345678", ifsc: "SBIN0000001", account_last4: "5678" },
        nominees: [{ bankAccountNumber: "998877" }],
        pincode: "400601",
      }),
    ).toEqual({
      name: "Synthetic Person",
      password: "[REDACTED]",
      passwordHash: "[REDACTED]",
      totp_secret: "[REDACTED]",
      refresh_token: "[REDACTED]",
      aadhaar: "[REDACTED]",
      aadhaar_last4: "1234",
      bank: { account_no: "••5678", ifsc: "SBIN0000001", account_last4: "5678" },
      nominees: [{ bankAccountNumber: "••8877" }],
      pincode: "400601",
    });
  });

  it("passes primitives through and masks short accounts fully", () => {
    expect(redact(5)).toBe(5);
    expect(redact(null)).toBeNull();
    expect(maskAccount("12")).toBe("••");
  });
});

describe("reason rule (CLAUDE.md §2.7)", () => {
  it("knows which actions need a reason", () => {
    for (const a of [
      "case.return",
      "case.returned",
      "case.reject",
      "calc.override",
      "case.reopen",
      "pensioner.bank_unmask".replace("_", "."),
      "roll.cancelled",
    ]) {
      expect(actionNeedsReason(a), a).toBe(true);
    }
    for (const a of ["case.create", "auth.login", "case.approved", "case.forwarded"]) {
      expect(actionNeedsReason(a), a).toBe(false);
    }
  });

  it("validate enforces names and reasons", () => {
    expect(() => validate({ action: "case.returned", entityType: "case" })).toThrow();
    expect(() =>
      validate({ action: "case.returned", entityType: "case", reason: "   " }),
    ).toThrow();
    expect(() =>
      validate({ action: "case.returned", entityType: "case", reason: "Missing LPC" }),
    ).not.toThrow();
    expect(() => validate({ action: "Case Returned", entityType: "case", reason: "r" })).toThrow();
    expect(() => validate({ action: "case.create", entityType: "Case" })).toThrow();
  });
});

describe("resolveActor", () => {
  it("prefers explicit actor, then principal, then system/anonymous", () => {
    const principal = { userId: "u1", tenantId: "t", permissions: [] };
    expect(
      resolveActor({ action: "a.b", entityType: "x", actor: { type: "ANONYMOUS" } }, { principal }),
    ).toEqual({
      type: "ANONYMOUS",
      id: null,
    });
    expect(resolveActor({ action: "a.b", entityType: "x" }, { principal })).toEqual({
      type: "USER",
      id: "u1",
    });
    expect(resolveActor({ action: "a.b", entityType: "x" }, { ip: "1.2.3.4" })).toEqual({
      type: "ANONYMOUS",
      id: null,
    });
    expect(resolveActor({ action: "a.b", entityType: "x" }, {})).toEqual({
      type: "SYSTEM",
      id: null,
    });
  });
});
