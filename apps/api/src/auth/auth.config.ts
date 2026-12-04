/**
 * Auth secrets and token lifetimes from the environment. In production the API refuses to start without them;
 * local dev and tests fall back to fixed dev-only keys.
 *
 *   AUTH_JWT_SECRET   >= 32 chars, signs access tokens and MFA tickets
 *   AUTH_MFA_KEY      base64 of 32 random bytes, encrypts TOTP secrets at rest
 *   AUTH_COOKIE_SECURE "false" only for plain-http local dev
 *   AUTH_ACCESS_TTL_SECONDS  access JWT lifetime (default 3600); refresh still rotates on activity
 *   AUTH_MFA_DISABLED "false" enforces TOTP for roles that need it. Any other value (including
 *                     unset) keeps MFA off (build-phase default, Praful 2026-12-01). Set "false"
 *                     before go-live.
 *   PLATFORM_IP_ALLOWLIST  comma-separated IPs/CIDRs allowed to reach /platform routes.
 *                     Required in production; "*" explicitly allows any address (avoid
 *                     outside a trial environment). Outside production, unset means any.
 */
import { createHash } from "node:crypto";

export const AUTH_CONFIG = Symbol("AUTH_CONFIG");

export interface AuthConfig {
  jwtKey: Buffer;
  mfaKey: Buffer;
  accessTtlSeconds: number;
  mfaTicketTtlSeconds: number;
  /** How long an invite link stays usable. */
  inviteTtlHours: number;
  cookieSecure: boolean;
  /** TOTP off when AUTH_MFA_DISABLED is not exactly "false" (build-phase default). */
  mfaDisabled: boolean;
  /** null = any address; otherwise the parsed allowlist entries. */
  platformIpAllowlist: string[] | null;
  /** Issuer shown in authenticator apps; the tenant code is prefixed. */
  totpIssuer: string;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  // Production (Railway sets NODE_ENV=production) must supply real keys; anything else is dev.
  const dev = env.NODE_ENV !== "production";
  const jwt = env.AUTH_JWT_SECRET ?? (dev ? "dev-only-jwt-secret-change-me-0123456789" : "");
  if (jwt.length < 32) throw new Error("AUTH_JWT_SECRET must be set (at least 32 characters)");
  const mfaRaw =
    env.AUTH_MFA_KEY ??
    (dev ? createHash("sha256").update("dev-only-mfa-key").digest("base64") : "");
  const mfaKey = Buffer.from(mfaRaw, "base64");
  if (mfaKey.length !== 32) throw new Error("AUTH_MFA_KEY must be base64 of exactly 32 bytes");
  const allow = env.PLATFORM_IP_ALLOWLIST?.trim();
  if (!allow && !dev) throw new Error('PLATFORM_IP_ALLOWLIST must be set ("*" allows any)');
  const platformIpAllowlist =
    !allow || allow === "*"
      ? null
      : allow
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  return {
    mfaDisabled: env.AUTH_MFA_DISABLED !== "false",
    platformIpAllowlist,
    jwtKey: Buffer.from(jwt, "utf8"),
    mfaKey,
    accessTtlSeconds: (() => {
      const raw = env.AUTH_ACCESS_TTL_SECONDS;
      if (raw === undefined || raw === "") return 3600;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 60 || n > 8 * 3600) {
        throw new Error("AUTH_ACCESS_TTL_SECONDS must be between 60 and 28800");
      }
      return Math.floor(n);
    })(),
    mfaTicketTtlSeconds: 300,
    inviteTtlHours: 72,
    cookieSecure: env.AUTH_COOKIE_SECURE !== "false",
    totpIssuer: "Pension Point",
  };
}
