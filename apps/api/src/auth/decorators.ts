import { SetMetadata } from "@nestjs/common";

export const PUBLIC = "pp:public";
export const OPTIONAL_AUTH = "pp:optional-auth";
export const ALLOW_PENDING = "pp:allow-pending";

/** No session needed (login, refresh, public tenant branding). CSRF still applies to writes. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC, true);

/** A session is used if present but not required (MFA enrolment from the login ticket). */
export const OptionalAuth = (): MethodDecorator & ClassDecorator =>
  SetMetadata(OPTIONAL_AUTH, true);

/**
 * Reachable by a session that still owes a password change or an MFA step-up: /auth/me,
 * /auth/password, /auth/logout, MFA enrolment. Everything else refuses such sessions.
 */
export const AllowPending = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_PENDING, true);
