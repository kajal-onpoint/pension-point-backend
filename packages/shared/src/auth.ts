/**
 * Staff authentication contracts shared by the API and the web app (story 0.4 / PP-0-2).
 * Error messages are i18n keys (CLAUDE.md §7).
 */
import { z } from "zod";
import { SCOPE_TYPES } from "./access.js";

/**
 * Tenant-configurable authentication policy (docs/08 §2). A tenant row overrides these
 * defaults field by field; the defaults are the documented ones (idle and absolute 8 h).
 */
export const authPolicySchema = z.object({
  maxFailedAttempts: z.number().int().min(3).max(20).default(5),
  lockoutMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .default(15),
  passwordMinLength: z.number().int().min(8).max(128).default(12),
  /** How many of: lower case, upper case, digit, symbol. */
  passwordMinClasses: z.number().int().min(1).max(4).default(3),
  passwordMaxAgeDays: z.number().int().min(0).max(3650).default(0),
  idleTimeoutMinutes: z.number().int().min(5).max(1440).default(480),
  absoluteTimeoutMinutes: z
    .number()
    .int()
    .min(60)
    .max(24 * 60)
    .default(480),
  /** Require MFA for every staff user, not only approve/admin roles. */
  mfaForAllUsers: z.boolean().default(false),
});
export type AuthPolicy = z.infer<typeof authPolicySchema>;
export const DEFAULT_AUTH_POLICY: AuthPolicy = authPolicySchema.parse({});

export type PasswordProblem =
  | "auth.password.tooShort"
  | "auth.password.tooLong"
  | "auth.password.tooFewClasses"
  | "auth.password.containsUsername";

/** Pure password policy check. Returns the list of problems (empty = acceptable). */
export function checkPassword(
  policy: AuthPolicy,
  password: string,
  context: { username?: string } = {},
): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  if (password.length < policy.passwordMinLength) problems.push("auth.password.tooShort");
  if (password.length > 256) problems.push("auth.password.tooLong");
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) =>
    r.test(password),
  ).length;
  if (classes < policy.passwordMinClasses) problems.push("auth.password.tooFewClasses");
  const u = context.username?.trim().toLowerCase();
  if (u && u.length >= 3 && password.toLowerCase().includes(u)) {
    problems.push("auth.password.containsUsername");
  }
  return problems;
}

export const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9._@-]+$/, "auth.username.invalid");

export const loginRequestSchema = z.object({
  /** Username or email. */
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(256),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const totpCodeSchema = z.string().regex(/^\d{6}$/, "auth.mfa.codeFormat");
/** Recovery codes are shown as xxxxx-xxxxx; accept with or without the dash. */
export const recoveryCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z2-9]{5}-?[a-z2-9]{5}$/, "auth.mfa.recoveryFormat")
  .transform((s) => s.replace("-", ""));

export const mfaVerifyRequestSchema = z.union([
  z.object({ code: totpCodeSchema }).strict(),
  z.object({ recoveryCode: recoveryCodeSchema }).strict(),
]);
export type MfaVerifyRequest = z.infer<typeof mfaVerifyRequestSchema>;

export const mfaEnrolConfirmSchema = z.object({ code: totpCodeSchema }).strict();

export const passwordChangeRequestSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(1).max(256),
  })
  .strict();

/** What POST /auth/login and /auth/mfa/verify return. Never says which credential failed. */
export const LOGIN_STATUSES = [
  "OK",
  "MFA_REQUIRED",
  "MFA_ENROLMENT_REQUIRED",
  "PASSWORD_CHANGE_REQUIRED",
] as const;
export type LoginStatus = (typeof LOGIN_STATUSES)[number];

export interface LoginResponse {
  status: LoginStatus;
}

export interface MfaEnrolmentStart {
  /** otpauth:// URI for authenticator apps. */
  otpauthUri: string;
  /** Base32 secret for manual entry. */
  secret: string;
  /** PNG data URL of the QR code. */
  qrDataUrl: string;
}

export interface MfaEnrolmentDone {
  status: LoginStatus;
  /** Shown once. Stored only as hashes. */
  recoveryCodes: string[];
}

export const meResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    mfaEnrolled: z.boolean(),
    preferredLanguage: z.enum(["en", "mr"]).nullable(),
  }),
  tenant: z.object({ id: z.string(), code: z.string() }),
  postings: z.array(
    z.object({
      postingId: z.string(),
      designationId: z.string().nullable(),
      scopeType: z.enum(SCOPE_TYPES),
      roleCodes: z.array(z.string()),
      delegated: z.boolean(),
    }),
  ),
  permissions: z.array(z.string()),
  session: z.object({
    idleExpiresAt: z.string(),
    absoluteExpiresAt: z.string(),
    /** Something the user must do before the rest of the app opens. */
    pending: z.enum(["PASSWORD_CHANGE", "MFA_STEP_UP"]).nullable(),
  }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** Cookie names used between web and API (httpOnly except the CSRF token). */
export const AUTH_COOKIES = {
  access: "pp_at",
  refresh: "pp_rt",
  /** Short-lived ticket between password and MFA steps. */
  mfaTicket: "pp_mt",
  /** Double-submit CSRF token: readable by the page, echoed in X-CSRF-Token. */
  csrf: "pp_csrf",
  /** Platform (onPoint staff) session, opaque, created only after MFA. */
  platformSession: "pp_ps",
  /** Platform ticket between the password and MFA steps. */
  platformTicket: "pp_pmt",
} as const;
export const CSRF_HEADER = "x-csrf-token";

/**
 * Invite a staff user (POST /users/invites, and the platform's first-tenant-admin setup).
 * The user is created INVITED with one posting; they choose their own password.
 */
export const inviteCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    username: usernameSchema,
    email: z.string().trim().email("auth.invite.emailInvalid").max(254),
    roleCodes: z.array(z.string().min(1)).min(1),
    designationId: z.string().uuid().nullable().default(null),
    scopeType: z.enum(SCOPE_TYPES).default("ALL"),
    scopeIds: z.array(z.string().uuid()).default([]),
  })
  .strict();
export type InviteCreateRequest = z.infer<typeof inviteCreateSchema>;

export interface InviteCreated {
  userId: string;
  /** Single-use secret for the invite link (/invite#<token>). Shown once; stored only as a hash. */
  token: string;
  expiresAt: string;
}

export const inviteAcceptSchema = z
  .object({
    token: z.string().min(20).max(200),
    password: z.string().min(1).max(256),
  })
  .strict();

/**
 * Permissions a platform (onPoint staff) user can hold. Separate from the tenant catalogue:
 * no tenant role can carry them, and every platform user needs MFA and an allowed IP.
 */
export const PLATFORM_PERMISSIONS = ["platform.tenants.manage"] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export interface PlatformMeResponse {
  user: { id: string; username: string };
  permissions: string[];
}
