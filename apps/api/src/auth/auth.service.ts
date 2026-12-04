/**
 * Staff authentication (story 0.4 / PP-0-2): argon2id passwords, lockout, TOTP MFA with
 * recovery codes, rotating refresh sessions with idle and absolute timeouts.
 *
 * Login failures never say which credential was wrong. Failure paths return a result instead
 * of throwing, so the attempt counter and the audit row commit with the request.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  DEFAULT_AUTH_POLICY,
  checkPassword,
  requiresMfa,
  type AuthPolicy,
  type LoginStatus,
  type MfaVerifyRequest,
} from "@pp/shared";
import QRCode from "qrcode";
import { AccessService } from "../access/access.service";
import { AUTH_CONFIG, type AuthConfig } from "./auth.config";
import { AuthRepository, type PolicyRow, type UserRow } from "./auth.repository";
import { dummyHash, hashPassword, needsRehash, verifyPassword } from "./crypto/password";
import {
  generateRecoveryCodes,
  normaliseRecoveryCode,
  open,
  randomToken,
  seal,
  sha256,
  signJwt,
  verifyJwt,
  type AccessClaims,
} from "./crypto/tokens";
import { generateTotpSecret, otpauthUri, verifyTotp } from "./crypto/totp";
import { badRequest, unauthorized } from "./errors";
import { uuidv7 } from "./ids";
import { AuditService } from "../audit/audit.service";
import { TenantDb } from "../tenancy/tenant-db.service";
import { CLOCK, type Clock, type Principal } from "./ports";

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

/** Tokens the controller turns into cookies. */
export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  absoluteExpiresAt: Date;
}

export type LoginResult =
  | { ok: true; status: LoginStatus; session?: IssuedSession; mfaTicket?: string }
  | { ok: false; code: "auth.invalidCredentials" | "auth.accountLocked" };

interface MfaTicketClaims {
  sub: string;
  tid: string;
  purpose: "mfa" | "enrol";
  exp: number;
}

/** A refresh presented again within this window is a parallel-request race, not theft. */
const REFRESH_RACE_MS = 20_000;
/** Don't write last_seen_at on every request. */
const TOUCH_EVERY_MS = 60_000;

function expiryReason(
  s: { idle_expires_at: Date; absolute_expires_at: Date },
  now: Date,
): "ABSOLUTE" | "IDLE" | null {
  return now >= s.absolute_expires_at ? "ABSOLUTE" : now >= s.idle_expires_at ? "IDLE" : null;
}

export function mergePolicy(row: PolicyRow | null): AuthPolicy {
  if (!row) return DEFAULT_AUTH_POLICY;
  const d = DEFAULT_AUTH_POLICY;
  return {
    maxFailedAttempts: row.max_failed_attempts ?? d.maxFailedAttempts,
    lockoutMinutes: row.lockout_minutes ?? d.lockoutMinutes,
    passwordMinLength: row.password_min_length ?? d.passwordMinLength,
    passwordMinClasses: row.password_min_classes ?? d.passwordMinClasses,
    passwordMaxAgeDays: row.password_max_age_days ?? d.passwordMaxAgeDays,
    idleTimeoutMinutes: row.idle_timeout_minutes ?? d.idleTimeoutMinutes,
    absoluteTimeoutMinutes: row.absolute_timeout_minutes ?? d.absoluteTimeoutMinutes,
    mfaForAllUsers: row.mfa_for_all_users ?? d.mfaForAllUsers,
  };
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(AuthRepository) private readonly repo: AuthRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  async policy(): Promise<AuthPolicy> {
    return mergePolicy(await this.repo.policy());
  }

  // ------------------------------------------------------------------ password step

  async login(username: string, password: string, meta: RequestMeta): Promise<LoginResult> {
    const now = this.clock.now();
    const policy = await this.policy();
    const user = await this.repo.findUserForLogin(username);

    if (!user || user.status !== "ACTIVE" || !user.password_hash) {
      await verifyPassword(await dummyHash(), password); // same cost as a real attempt
      await this.audit.record({
        action: "auth.login_failed",
        entityType: "user",
        entityId: user?.id ?? null,
        after: { username, reason: user ? `STATUS_${user.status}` : "UNKNOWN_USER" },
      });
      return { ok: false, code: "auth.invalidCredentials" };
    }

    const locked = user.locked_until !== null && user.locked_until > now;
    const passwordOk = await verifyPassword(user.password_hash, password);

    if (locked) {
      await this.audit.record({
        action: "auth.login_failed",
        entityType: "user",
        entityId: user.id,
        after: { reason: "LOCKED" },
      });
      // Only someone who knows the password learns that the account is locked.
      return { ok: false, code: passwordOk ? "auth.accountLocked" : "auth.invalidCredentials" };
    }

    if (!passwordOk) {
      await this.registerFailure(user, policy, now, "BAD_PASSWORD");
      return { ok: false, code: "auth.invalidCredentials" };
    }

    if (needsRehash(user.password_hash)) {
      await this.repo.upgradeHash(user.id, await hashPassword(password));
    }
    await this.repo.recordSuccess(user.id, now);

    const snapshot = await this.access.snapshot(user.id);
    const enrolled = user.mfa_enrolled_at !== null;
    const mfaNeeded =
      !this.config.mfaDisabled &&
      (enrolled || policy.mfaForAllUsers || requiresMfa(snapshot.permissions));
    if (mfaNeeded) {
      const purpose = enrolled ? "mfa" : "enrol";
      await this.audit.record({
        action: "auth.password_verified",
        entityType: "user",
        entityId: user.id,
        after: { next: purpose },
      });
      return {
        ok: true,
        status: enrolled ? "MFA_REQUIRED" : "MFA_ENROLMENT_REQUIRED",
        mfaTicket: this.issueTicket(user.id, purpose, now),
      };
    }

    const session = await this.startSession(user, policy, false, now, meta);
    await this.audit.record({
      action: "auth.login",
      entityType: "user",
      entityId: user.id,
      actor: { type: "USER", id: user.id },
      after: {
        sessionId: session.sessionId,
        mfa: false,
        ...(this.config.mfaDisabled ? { mfaDisabled: true } : {}),
      },
    });
    return { ok: true, status: this.statusAfterLogin(user, policy, now), session };
  }

  // ------------------------------------------------------------------ MFA step

  async verifyMfa(ticket: string, body: MfaVerifyRequest, meta: RequestMeta): Promise<LoginResult> {
    const now = this.clock.now();
    const claims = this.readTicket(ticket, "mfa", now);
    const policy = await this.policy();
    const user = await this.repo.findUserForLogin(await this.usernameOf(claims.sub));
    if (!user || user.id !== claims.sub || user.status !== "ACTIVE" || !user.mfa_secret_enc) {
      throw unauthorized("auth.mfa.ticketInvalid");
    }
    if (user.locked_until !== null && user.locked_until > now) {
      return { ok: false, code: "auth.accountLocked" };
    }

    let method: "TOTP" | "RECOVERY_CODE";
    if ("code" in body) {
      const secret = open(user.mfa_secret_enc, this.config.mfaKey);
      const step = verifyTotp(secret, body.code, now.getTime(), {
        lastUsedStep: user.mfa_last_step === null ? null : Number(user.mfa_last_step),
      });
      if (step === null) {
        await this.registerFailure(user, policy, now, "BAD_TOTP");
        return { ok: false, code: "auth.invalidCredentials" };
      }
      await this.repo.setMfaLastStep(user.id, step);
      method = "TOTP";
    } else {
      const used = await this.repo.consumeRecoveryCode(
        user.id,
        sha256(normaliseRecoveryCode(body.recoveryCode)),
        now,
      );
      if (!used) {
        await this.registerFailure(user, policy, now, "BAD_RECOVERY_CODE");
        return { ok: false, code: "auth.invalidCredentials" };
      }
      method = "RECOVERY_CODE";
    }

    await this.repo.recordSuccess(user.id, now);
    const session = await this.startSession(user, policy, true, now, meta);
    await this.audit.record({
      action: "auth.login",
      entityType: "user",
      entityId: user.id,
      actor: { type: "USER", id: user.id },
      after: {
        sessionId: session.sessionId,
        mfa: true,
        method,
        ...(method === "RECOVERY_CODE"
          ? { recoveryCodesLeft: await this.repo.remainingRecoveryCodes(user.id) }
          : {}),
      },
    });
    return { ok: true, status: this.statusAfterLogin(user, policy, now), session };
  }

  // ------------------------------------------------------------------ MFA enrolment

  /** Enrol from the login ticket (first sign-in) or from a signed-in session not yet enrolled. */
  async startEnrolment(who: { ticket?: string; principal?: Principal }, tenantCode: string) {
    const now = this.clock.now();
    const userId = this.enrolmentUser(who, now);
    const user = await this.repo.findUser(userId);
    if (!user || user.status !== "ACTIVE") throw unauthorized("auth.mfa.ticketInvalid");
    if (user.mfa_enrolled_at) throw badRequest("auth.mfa.alreadyEnrolled");
    const secret = generateTotpSecret();
    await this.repo.setMfaSecret(user.id, seal(secret, this.config.mfaKey));
    const uri = otpauthUri({
      issuer: `${tenantCode} ${this.config.totpIssuer}`.trim(),
      account: user.username,
      secret,
    });
    return { otpauthUri: uri, secret, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1 }) };
  }

  async confirmEnrolment(
    who: { ticket?: string; principal?: Principal },
    code: string,
    meta: RequestMeta,
  ): Promise<{ status: LoginStatus; recoveryCodes: string[]; session?: IssuedSession }> {
    const now = this.clock.now();
    const userId = this.enrolmentUser(who, now);
    const user = await this.repo.findUser(userId);
    if (!user || user.status !== "ACTIVE" || !user.mfa_secret_enc) {
      throw badRequest("auth.mfa.notStarted");
    }
    if (user.mfa_enrolled_at) throw badRequest("auth.mfa.alreadyEnrolled");
    const step = verifyTotp(open(user.mfa_secret_enc, this.config.mfaKey), code, now.getTime());
    if (step === null) throw badRequest("auth.mfa.codeInvalid");

    await this.repo.markMfaEnrolled(user.id, now, step);
    const codes = generateRecoveryCodes();
    await this.repo.replaceRecoveryCodes(
      user.id,
      codes.map((c) => ({ id: uuidv7(), hash: sha256(normaliseRecoveryCode(c)) })),
    );
    await this.audit.record({ action: "auth.mfa_enrolled", entityType: "user", entityId: user.id });

    const policy = await this.policy();
    if (who.principal) {
      await this.repo.markSessionMfa(who.principal.sessionId);
      return { status: this.statusAfterLogin(user, policy, now), recoveryCodes: codes };
    }
    const session = await this.startSession(user, policy, true, now, meta);
    await this.audit.record({
      action: "auth.login",
      entityType: "user",
      entityId: user.id,
      actor: { type: "USER", id: user.id },
      after: { sessionId: session.sessionId, mfa: true, method: "ENROLMENT" },
    });
    return { status: this.statusAfterLogin(user, policy, now), recoveryCodes: codes, session };
  }

  // ------------------------------------------------------------------ sessions

  /**
   * Rotates the refresh token. Failures are returned, not thrown, so a revocation (and its audit
   * row) commits with the request; the session row is locked FOR UPDATE meanwhile.
   */
  async refresh(
    refreshToken: string,
  ): Promise<
    | { ok: true; session: IssuedSession }
    | { ok: false; code: "auth.sessionExpired" | "auth.refreshRace" }
  > {
    const now = this.clock.now();
    const expired = { ok: false, code: "auth.sessionExpired" } as const;
    const s = await this.repo.findSessionByRefresh(sha256(refreshToken));
    if (!s || s.revoked_at) return expired;
    if (s.reused) {
      if (now.getTime() - s.last_seen_at.getTime() < REFRESH_RACE_MS) {
        return { ok: false, code: "auth.refreshRace" };
      }
      await this.repo.revokeSession(s.id, "REUSE", now);
      await this.audit.record({
        action: "auth.refresh_reuse",
        entityType: "session",
        entityId: s.id,
        actor: { type: "USER", id: s.user_id },
        reason: "Rotated refresh token presented again; session revoked",
      });
      return expired;
    }
    const due = expiryReason(s, now);
    if (due) {
      await this.repo.revokeSession(s.id, due, now);
      return expired;
    }
    const user = await this.repo.findUser(s.user_id);
    if (!user || user.status !== "ACTIVE") {
      await this.repo.revokeSession(s.id, "DISABLED", now);
      return expired;
    }
    const policy = await this.policy();
    const refresh = randomToken();
    await this.repo.rotateRefresh(s.id, sha256(refresh), now, this.idleUntil(policy, now, s));
    return {
      ok: true,
      session: {
        accessToken: this.issueAccess(user.id, s.id, now),
        refreshToken: refresh,
        sessionId: s.id,
        absoluteExpiresAt: s.absolute_expires_at,
      },
    };
  }

  /** Access token → principal. Called by AuthGuard on every authenticated request. */
  async authenticate(accessToken: string, tenantId: string): Promise<Principal> {
    const now = this.clock.now();
    const claims = verifyJwt<AccessClaims>(accessToken, this.config.jwtKey, now.getTime());
    if (!claims || claims.tid !== tenantId) throw unauthorized("auth.sessionExpired");
    const s = await this.repo.findSession(claims.sid);
    if (!s || s.revoked_at || s.user_id !== claims.sub) throw unauthorized("auth.sessionExpired");
    await this.expireIfDue(s, now);
    const user = await this.repo.findUser(claims.sub);
    if (!user || user.status !== "ACTIVE") throw unauthorized("auth.sessionExpired");
    if (now.getTime() - s.last_seen_at.getTime() > TOUCH_EVERY_MS) {
      await this.repo.touch(s.id, now, this.idleUntil(await this.policy(), now, s));
    }
    const access = await this.access.snapshot(user.id);
    const policy = await this.policy();
    const mfaRequired =
      !this.config.mfaDisabled && (policy.mfaForAllUsers || requiresMfa(access.permissions));
    return {
      userId: user.id,
      tenantId,
      sessionId: s.id,
      username: user.username,
      postingIds: [...access.activePostingIds],
      permissions: [...access.permissions],
      // A role granted mid-session that needs MFA forces a step-up (checked by AuthGuard).
      mfaVerified: s.mfa_verified || !mfaRequired,
      mustChangePassword: this.statusAfterLogin(user, policy, now) === "PASSWORD_CHANGE_REQUIRED",
      access,
    };
  }

  async profile(userId: string) {
    const u = await this.repo.findUser(userId);
    if (!u) throw unauthorized();
    return {
      id: u.id,
      username: u.username,
      name: u.name,
      mfaEnrolled: u.mfa_enrolled_at !== null,
      preferredLanguage: u.preferred_language,
    };
  }

  async sessionInfo(sessionId: string) {
    const s = await this.repo.findSession(sessionId);
    if (!s) throw unauthorized();
    return { idleExpiresAt: s.idle_expires_at, absoluteExpiresAt: s.absolute_expires_at };
  }

  async logout(principal: Principal): Promise<void> {
    await this.repo.revokeSession(principal.sessionId, "LOGOUT", this.clock.now());
    await this.audit.record({
      action: "auth.logout",
      entityType: "session",
      entityId: principal.sessionId,
    });
  }

  async changePassword(principal: Principal, current: string, next: string): Promise<void> {
    const now = this.clock.now();
    const user = await this.repo.findUser(principal.userId);
    if (!user?.password_hash || !(await verifyPassword(user.password_hash, current))) {
      await this.audit.record({
        action: "auth.password_change_failed",
        entityType: "user",
        entityId: principal.userId,
      });
      throw badRequest("auth.password.currentWrong");
    }
    const policy = await this.policy();
    const problems: string[] = checkPassword(policy, next, { username: user.username });
    if (await verifyPassword(user.password_hash, next)) problems.push("auth.password.sameAsOld");
    if (problems.length) throw badRequest("auth.password.policy", { problems });
    await this.repo.updatePasswordHash(user.id, await hashPassword(next), now, principal.userId);
    await this.repo.revokeUserSessions(user.id, "PASSWORD_CHANGE", now, principal.sessionId);
    await this.audit.record({
      action: "auth.password_changed",
      entityType: "user",
      entityId: user.id,
    });
  }

  // ------------------------------------------------------------------ invites

  /**
   * Accept an invite link: the user chooses a password, becomes ACTIVE, and continues exactly
   * like a login (MFA enrolment next when their roles need it).
   */
  async acceptInvite(token: string, password: string, meta: RequestMeta): Promise<LoginResult> {
    const now = this.clock.now();
    const invite = await this.repo.findInviteForAccept(sha256(token));
    const user = invite ? await this.repo.findUser(invite.user_id) : null;
    if (
      !invite ||
      !user ||
      invite.accepted_at ||
      invite.revoked_at ||
      invite.expires_at <= now ||
      user.status !== "INVITED"
    ) {
      throw badRequest("auth.invite.invalid");
    }
    const problems = checkPassword(await this.policy(), password, { username: user.username });
    if (problems.length) throw badRequest("auth.password.policy", { problems });
    await this.repo.acceptInvite(invite.id, user.id, await hashPassword(password), now);
    await this.audit.record({
      action: "auth.invite_accepted",
      entityType: "user",
      entityId: user.id,
      actor: { type: "USER", id: user.id },
    });
    return this.login(user.username, password, meta);
  }

  // ------------------------------------------------------------------ helpers

  private async registerFailure(user: UserRow, policy: AuthPolicy, now: Date, reason: string) {
    // A lock that has run out starts a fresh count.
    const lockExpired = user.locked_until !== null && user.locked_until <= now;
    const count = lockExpired
      ? await this.resetAndCount(user.id)
      : await this.repo.recordFailure(user.id, null);
    await this.audit.record({
      action: "auth.login_failed",
      entityType: "user",
      entityId: user.id,
      after: { reason, failedAttempts: count },
    });
    if (count >= policy.maxFailedAttempts) {
      const until = new Date(now.getTime() + policy.lockoutMinutes * 60_000);
      await this.repo.setLock(user.id, until);
      await this.audit.record({
        action: "auth.account_locked",
        entityType: "user",
        entityId: user.id,
        after: { lockedUntil: until.toISOString(), failedAttempts: count },
      });
    }
  }

  private async resetAndCount(userId: string): Promise<number> {
    await this.repo.recordSuccessReset(userId);
    return this.repo.recordFailure(userId, null);
  }

  private statusAfterLogin(user: UserRow, policy: AuthPolicy, now: Date): LoginStatus {
    if (user.must_change_password) return "PASSWORD_CHANGE_REQUIRED";
    if (policy.passwordMaxAgeDays > 0 && user.password_changed_at) {
      const ageDays = (now.getTime() - user.password_changed_at.getTime()) / 86_400_000;
      if (ageDays > policy.passwordMaxAgeDays) return "PASSWORD_CHANGE_REQUIRED";
    }
    return "OK";
  }

  private async startSession(
    user: UserRow,
    policy: AuthPolicy,
    mfaVerified: boolean,
    now: Date,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    const id = uuidv7(now.getTime());
    const refresh = randomToken();
    const absoluteExpiresAt = new Date(now.getTime() + policy.absoluteTimeoutMinutes * 60_000);
    await this.repo.createSession({
      id,
      userId: user.id,
      refreshHash: sha256(refresh),
      mfaVerified,
      now,
      idleExpiresAt: new Date(
        Math.min(now.getTime() + policy.idleTimeoutMinutes * 60_000, absoluteExpiresAt.getTime()),
      ),
      absoluteExpiresAt,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return {
      accessToken: this.issueAccess(user.id, id, now),
      refreshToken: refresh,
      sessionId: id,
      absoluteExpiresAt,
    };
  }

  private idleUntil(policy: AuthPolicy, now: Date, s: { absolute_expires_at: Date }): Date {
    return new Date(
      Math.min(now.getTime() + policy.idleTimeoutMinutes * 60_000, s.absolute_expires_at.getTime()),
    );
  }

  private async expireIfDue(
    s: { id: string; idle_expires_at: Date; absolute_expires_at: Date },
    now: Date,
  ): Promise<void> {
    const reason = expiryReason(s, now);
    if (!reason) return;
    // Detached so the revocation sticks even though this request fails.
    await this.detached(() => this.repo.revokeSession(s.id, reason, now));
    throw unauthorized("auth.sessionExpired");
  }

  /** Own transaction, so the write survives the request failing afterwards. */
  private detached<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.runInTenant(this.db.tenantId, fn, { detached: true });
  }

  private issueAccess(userId: string, sessionId: string, now: Date): string {
    const iat = Math.floor(now.getTime() / 1000);
    const claims: AccessClaims = {
      sub: userId,
      tid: this.db.tenantId,
      sid: sessionId,
      iat,
      exp: iat + this.config.accessTtlSeconds,
    };
    return signJwt(claims, this.config.jwtKey);
  }

  private issueTicket(userId: string, purpose: "mfa" | "enrol", now: Date): string {
    const claims: MfaTicketClaims = {
      sub: userId,
      tid: this.db.tenantId,
      purpose,
      exp: Math.floor(now.getTime() / 1000) + this.config.mfaTicketTtlSeconds,
    };
    return signJwt({ ...claims, typ: "mfa_ticket" }, this.config.jwtKey);
  }

  private readTicket(ticket: string, purpose: "mfa" | "enrol", now: Date): MfaTicketClaims {
    const c = verifyJwt<MfaTicketClaims & { typ?: string }>(
      ticket,
      this.config.jwtKey,
      now.getTime(),
    );
    if (!c || c.typ !== "mfa_ticket" || c.purpose !== purpose || c.tid !== this.db.tenantId) {
      throw unauthorized("auth.mfa.ticketInvalid");
    }
    return c;
  }

  private enrolmentUser(who: { ticket?: string; principal?: Principal }, now: Date): string {
    if (who.principal) return who.principal.userId;
    if (who.ticket) return this.readTicket(who.ticket, "enrol", now).sub;
    throw unauthorized("auth.mfa.ticketInvalid");
  }

  private async usernameOf(userId: string): Promise<string> {
    const u = await this.repo.findUser(userId);
    if (!u) throw unauthorized("auth.mfa.ticketInvalid");
    return u.username;
  }
}
