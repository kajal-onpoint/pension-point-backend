import { describe, expect, it } from "vitest";
import { loadAuthConfig } from "./auth.config";

describe("loadAuthConfig", () => {
  it("refuses to start in production without real keys", () => {
    expect(() => loadAuthConfig({ NODE_ENV: "production" })).toThrow(/AUTH_JWT_SECRET/);
    expect(() =>
      loadAuthConfig({ NODE_ENV: "production", AUTH_JWT_SECRET: "x".repeat(40) }),
    ).toThrow(/AUTH_MFA_KEY/);
    expect(() =>
      loadAuthConfig({
        NODE_ENV: "production",
        AUTH_JWT_SECRET: "x".repeat(40),
        AUTH_MFA_KEY: Buffer.alloc(16).toString("base64"),
      }),
    ).toThrow(/32 bytes/);
  });

  it("needs an explicit platform IP allowlist in production", () => {
    const prod = {
      NODE_ENV: "production",
      AUTH_JWT_SECRET: "x".repeat(40),
      AUTH_MFA_KEY: Buffer.alloc(32).toString("base64"),
    };
    expect(() => loadAuthConfig(prod)).toThrow(/PLATFORM_IP_ALLOWLIST/);
    expect(loadAuthConfig({ ...prod, PLATFORM_IP_ALLOWLIST: "*" }).platformIpAllowlist).toBeNull();
    expect(
      loadAuthConfig({ ...prod, PLATFORM_IP_ALLOWLIST: "203.0.113.0/24, 2001:db8::1" })
        .platformIpAllowlist,
    ).toEqual(["203.0.113.0/24", "2001:db8::1"]);
  });

  it("keeps MFA on unless AUTH_MFA_DISABLED is exactly true", () => {
    expect(loadAuthConfig({}).mfaDisabled).toBe(false);
    expect(loadAuthConfig({ AUTH_MFA_DISABLED: "1" }).mfaDisabled).toBe(false);
    expect(loadAuthConfig({ AUTH_MFA_DISABLED: "true" }).mfaDisabled).toBe(true);
  });

  it("uses dev keys and secure cookies by default outside production", () => {
    const c = loadAuthConfig({});
    expect(c.mfaKey).toHaveLength(32);
    expect(c.cookieSecure).toBe(true);
    expect(loadAuthConfig({ AUTH_COOKIE_SECURE: "false" }).cookieSecure).toBe(false);
  });
});
