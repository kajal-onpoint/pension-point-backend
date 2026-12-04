/**
 * Platform (onPoint staff) sign-in: password, then TOTP. MFA is mandatory: a session exists
 * only after a TOTP step, and a user without MFA must enrol before their first session.
 * docs/08 §2. Platform tables are reached only through SECURITY DEFINER functions (0302).
 *
 * Every attempt is audited to platform_audit_events. Statements run on the pool outside any
 * tenant transaction, so failure counters and audit rows commit even when the request fails.
 */
import { Inject, Injectable } from "@nestjs/common";
import { DEFAULT_AUTH_POLICY, type LoginStatus, type PlatformMeResponse } from "@pp/shared";
import type { Pool } from "pg";
import QRCode from "qrcode";
import { AUTH_CONFIG, type AuthConfig } from "../auth/auth.config";
import { dummyHash, verifyPassword } from "../auth/crypto/password";
import { open, randomToken, seal, sha256, signJwt, verifyJwt } from "../auth/crypto/tokens";
import { generateTotpSecret, otpauthUri, verifyTotp } from "../auth/crypto/totp";
import { badRequest, unauthorized } from "../auth/errors";
import { uuidv7 } from "../auth/ids";
import { CLOCK, type Clock } from "../auth/ports";
import { PG_POOL } from "../db/db.module";

export interface PlatformMeta {
  ip: string | null;
  userAgent: string | null;
}

interface PlatformUserRow {
  id: string;
  username: string;
  name: string;
  password_hash: string;
  mfa_secret_enc: string | null;
  mfa_enrolled_at: Date | null;
  mfa_last_step: string | null;
  permissions: string[];
  status: "ACTIVE" | "DISABLED";
  failed_attempts: number;
  locked_until: Date | null;
}

interface TicketClaims {
  sub: string;
  purpose: "mfa" | "enrol";
  typ: "platform_ticket";
  exp: number;
}

export type PlatformLoginResult =
  | { ok: true; status: LoginStatus; ticket?: string; sessionToken?: string; maxAgeMs?: number }
  | { ok: false; code: "auth.invalidCredentials" | "auth.accountLocked" };

export interface PlatformSession {
  sessionId: string;
  userId: string;
  username: string;
  permissions: string[];
}

/** Platform sessions follow the documented staff defaults (idle and absolute 8 h). */
const POLICY = DEFAULT_AUTH_POLICY;

@Injectable()
export class PlatformAuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  async login(
    username: string,
    password: string,
    meta: PlatformMeta,
  ): Promise<PlatformLoginResult> {
    const now = this.clock.now();
    const user = await this.user(username);
    if (!user || user.status !== "ACTIVE") {
      await verifyPassword(await dummyHash(), password);
      await this.audit("platform.login_failed", user?.id ?? null, meta, {
        reason: user ? "DISABLED" : "UNKNOWN_USER",
      });
      return { ok: false, code: "auth.invalidCredentials" };
    }
    const locked = user.locked_until !== null && user.locked_until > now;
    const passwordOk = await verifyPassword(user.password_hash, password);
    if (locked) {
      await this.audit("platform.login_failed", user.id, meta, { reason: "LOCKED" });
      return { ok: false, code: passwordOk ? "auth.accountLocked" : "auth.invalidCredentials" };
    }
    if (!passwordOk) {
      await this.fail(user, now, meta, "BAD_PASSWORD");
      return { ok: false, code: "auth.invalidCredentials" };
    }
    if (this.config.mfaDisabled) {
      await this.audit("platform.password_verified", user.id, meta, { next: "MFA_DISABLED" });
      return this.startSession(user, now, meta, "MFA_DISABLED");
    }
    const purpose = user.mfa_enrolled_at ? "mfa" : "enrol";
    await this.audit("platform.password_verified", user.id, meta, { next: purpose });
    return {
      ok: true,
      status: purpose === "mfa" ? "MFA_REQUIRED" : "MFA_ENROLMENT_REQUIRED",
      ticket: this.ticket(user.id, purpose, now),
    };
  }

  async startEnrolment(ticket: string) {
    const now = this.clock.now();
    const user = await this.user(this.readTicket(ticket, "enrol", now));
    if (!user || user.status !== "ACTIVE") throw unauthorized("auth.mfa.ticketInvalid");
    if (user.mfa_enrolled_at) throw badRequest("auth.mfa.alreadyEnrolled");
    const secret = generateTotpSecret();
    await this.pool.query("SELECT pp_platform_user_set_mfa($1, $2, NULL, NULL)", [
      user.id,
      seal(secret, this.config.mfaKey),
    ]);
    const uri = otpauthUri({
      issuer: `${this.config.totpIssuer} Platform`,
      account: user.username,
      secret,
    });
    return { otpauthUri: uri, secret, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1 }) };
  }

  async confirmEnrolment(
    ticket: string,
    code: string,
    meta: PlatformMeta,
  ): Promise<PlatformLoginResult> {
    const now = this.clock.now();
    const user = await this.user(this.readTicket(ticket, "enrol", now));
    if (!user || user.status !== "ACTIVE" || !user.mfa_secret_enc) {
      throw badRequest("auth.mfa.notStarted");
    }
    if (user.mfa_enrolled_at) throw badRequest("auth.mfa.alreadyEnrolled");
    const step = verifyTotp(open(user.mfa_secret_enc, this.config.mfaKey), code, now.getTime());
    if (step === null) throw badRequest("auth.mfa.codeInvalid");
    await this.pool.query("SELECT pp_platform_user_set_mfa($1, $2, $3, $4)", [
      user.id,
      user.mfa_secret_enc,
      now,
      step,
    ]);
    await this.audit("platform.mfa_enrolled", user.id, meta, null);
    return this.startSession(user, now, meta, "ENROLMENT");
  }

  async verifyMfa(ticket: string, code: string, meta: PlatformMeta): Promise<PlatformLoginResult> {
    const now = this.clock.now();
    const user = await this.user(this.readTicket(ticket, "mfa", now));
    if (!user || user.status !== "ACTIVE" || !user.mfa_secret_enc || !user.mfa_enrolled_at) {
      throw unauthorized("auth.mfa.ticketInvalid");
    }
    if (user.locked_until !== null && user.locked_until > now) {
      await this.audit("platform.login_failed", user.id, meta, { reason: "LOCKED" });
      return { ok: false, code: "auth.accountLocked" };
    }
    const step = verifyTotp(open(user.mfa_secret_enc, this.config.mfaKey), code, now.getTime(), {
      lastUsedStep: user.mfa_last_step === null ? null : Number(user.mfa_last_step),
    });
    if (step === null) {
      await this.fail(user, now, meta, "BAD_TOTP");
      return { ok: false, code: "auth.invalidCredentials" };
    }
    await this.pool.query("SELECT pp_platform_user_set_mfa($1, $2, $3, $4)", [
      user.id,
      user.mfa_secret_enc,
      user.mfa_enrolled_at,
      step,
    ]);
    return this.startSession(user, now, meta, "TOTP");
  }

  /** The live session for a cookie value, sliding its idle expiry; null when not valid. */
  async session(token: string): Promise<PlatformSession | null> {
    const r = await this.pool.query<{
      session_id: string;
      user_id: string;
      username: string;
      permissions: string[];
    }>("SELECT * FROM pp_platform_session_get($1, $2, $3)", [
      sha256(token),
      this.clock.now(),
      POLICY.idleTimeoutMinutes,
    ]);
    const s = r.rows[0];
    return s
      ? {
          sessionId: s.session_id,
          userId: s.user_id,
          username: s.username,
          permissions: s.permissions,
        }
      : null;
  }

  async logout(token: string, s: PlatformSession, meta: PlatformMeta): Promise<void> {
    await this.pool.query("SELECT pp_platform_session_revoke($1, $2)", [
      sha256(token),
      this.clock.now(),
    ]);
    await this.audit("platform.logout", s.userId, meta, { sessionId: s.sessionId });
  }

  me(s: PlatformSession): PlatformMeResponse {
    return { user: { id: s.userId, username: s.username }, permissions: s.permissions };
  }

  /** Audit a denied request (for example an address outside the allowlist). */
  denied(reason: string, meta: PlatformMeta, path: string): Promise<void> {
    return this.audit("platform.access_denied", null, meta, { reason, path });
  }

  // ------------------------------------------------------------------ helpers

  private async user(login: string): Promise<PlatformUserRow | null> {
    const r = await this.pool.query<PlatformUserRow>(
      "SELECT * FROM pp_platform_user_for_login($1)",
      [login],
    );
    return r.rows[0] ?? null;
  }

  private async fail(user: PlatformUserRow, now: Date, meta: PlatformMeta, reason: string) {
    const lock =
      user.failed_attempts + 1 >= POLICY.maxFailedAttempts
        ? new Date(now.getTime() + POLICY.lockoutMinutes * 60_000)
        : null;
    await this.pool.query("SELECT pp_platform_user_attempt($1, false, $2)", [user.id, lock]);
    await this.audit(lock ? "platform.account_locked" : "platform.login_failed", user.id, meta, {
      reason,
    });
  }

  private async startSession(
    user: PlatformUserRow,
    now: Date,
    meta: PlatformMeta,
    method: "TOTP" | "ENROLMENT" | "MFA_DISABLED",
  ): Promise<PlatformLoginResult> {
    const token = randomToken();
    const sessionId = uuidv7(now.getTime());
    const absolute = new Date(now.getTime() + POLICY.absoluteTimeoutMinutes * 60_000);
    const idle = new Date(now.getTime() + POLICY.idleTimeoutMinutes * 60_000);
    await this.pool.query("SELECT pp_platform_user_attempt($1, true, NULL)", [user.id]);
    await this.pool.query("SELECT pp_platform_session_create($1, $2, $3, $4, $5, $6, $7)", [
      sessionId,
      user.id,
      sha256(token),
      idle,
      absolute,
      meta.ip,
      meta.userAgent,
    ]);
    await this.audit("platform.login", user.id, meta, { sessionId, method }, sessionId);
    return {
      ok: true,
      status: "OK",
      sessionToken: token,
      maxAgeMs: absolute.getTime() - now.getTime(),
    };
  }

  private ticket(userId: string, purpose: "mfa" | "enrol", now: Date): string {
    const claims: TicketClaims = {
      sub: userId,
      purpose,
      typ: "platform_ticket",
      exp: Math.floor(now.getTime() / 1000) + this.config.mfaTicketTtlSeconds,
    };
    return signJwt(claims, this.config.jwtKey);
  }

  private readTicket(ticket: string, purpose: "mfa" | "enrol", now: Date): string {
    const c = verifyJwt<TicketClaims>(ticket, this.config.jwtKey, now.getTime());
    if (!c || c.typ !== "platform_ticket" || c.purpose !== purpose) {
      throw unauthorized("auth.mfa.ticketInvalid");
    }
    return c.sub;
  }

  private async audit(
    action: string,
    userId: string | null,
    meta: PlatformMeta,
    after: Record<string, unknown> | null,
    sessionId: string | null = null,
  ): Promise<void> {
    await this.pool.query(
      `SELECT pp_platform_audit_write(NULL, $1, $2, $3, $4, 'platform_user', $5, NULL, $6, NULL, $7, $8, NULL)`,
      [
        userId ? "PLATFORM_USER" : "ANONYMOUS",
        userId,
        sessionId,
        action,
        userId,
        after ? JSON.stringify(after) : null,
        meta.ip,
        meta.userAgent,
      ],
    );
  }
}
