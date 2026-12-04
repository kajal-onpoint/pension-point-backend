/**
 * Session cookies for the web app (CLAUDE.md §3): httpOnly, Secure, SameSite=Lax. The browser
 * calls the API same-origin through the Next.js rewrite, so these stay first-party.
 * Refresh uses path `/` so the browser sends it on every same-origin API call (needed for the
 * Next.js `/api/v1` rewrite and for reliable rotation from the web keep-alive).
 */
import { AUTH_COOKIES } from "@pp/shared";
import type { CookieOptions, Request, Response } from "express";
import type { AuthConfig } from "./auth.config";
import type { IssuedSession } from "./auth.service";
import { randomToken } from "./crypto/tokens";

const AUTH_PATH = "/api/v1/auth";

function base(config: AuthConfig): CookieOptions {
  return { httpOnly: true, secure: config.cookieSecure, sameSite: "lax" };
}

export function setSessionCookies(res: Response, s: IssuedSession, config: AuthConfig, now: Date) {
  issueCsrf(res, config);
  res.cookie(AUTH_COOKIES.access, s.accessToken, {
    ...base(config),
    path: "/",
    maxAge: config.accessTtlSeconds * 1000,
  });
  res.cookie(AUTH_COOKIES.refresh, s.refreshToken, {
    ...base(config),
    path: "/",
    maxAge: Math.max(0, s.absoluteExpiresAt.getTime() - now.getTime()),
  });
  res.clearCookie(AUTH_COOKIES.mfaTicket, { ...base(config), path: AUTH_PATH });
}

export function setMfaTicket(res: Response, ticket: string, config: AuthConfig) {
  res.cookie(AUTH_COOKIES.mfaTicket, ticket, {
    ...base(config),
    path: AUTH_PATH,
    maxAge: config.mfaTicketTtlSeconds * 1000,
  });
}

export function clearAuthCookies(res: Response, config: AuthConfig) {
  res.clearCookie(AUTH_COOKIES.access, { ...base(config), path: "/" });
  res.clearCookie(AUTH_COOKIES.refresh, { ...base(config), path: "/" });
  res.clearCookie(AUTH_COOKIES.refresh, { ...base(config), path: AUTH_PATH });
  res.clearCookie(AUTH_COOKIES.mfaTicket, { ...base(config), path: AUTH_PATH });
}

/** Double-submit CSRF token: readable by the page (not httpOnly), echoed in X-CSRF-Token. */
export function issueCsrf(res: Response, config: AuthConfig): string {
  const token = randomToken(24);
  res.cookie(AUTH_COOKIES.csrf, token, {
    httpOnly: false,
    secure: config.cookieSecure,
    sameSite: "lax",
    path: "/",
  });
  return token;
}

export function cookie(req: Request, name: string): string | undefined {
  const v = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
