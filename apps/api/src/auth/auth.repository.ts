/**
 * SQL for the auth module's own tables (users, staff_sessions, mfa_recovery_codes,
 * auth_policies). Every statement also filters by tenant_id (ADR-002: RLS is the safety
 * net, not the only guard).
 */
import { Inject, Injectable } from "@nestjs/common";
import { TenantDb } from "../tenancy/tenant-db.service";

export interface UserRow {
  id: string;
  tenant_id: string;
  username: string;
  name: string;
  email: string | null;
  preferred_language: "en" | "mr" | null;
  password_hash: string | null;
  password_changed_at: Date | null;
  must_change_password: boolean;
  mfa_secret_enc: string | null;
  mfa_enrolled_at: Date | null;
  mfa_last_step: string | null;
  status: "INVITED" | "ACTIVE" | "DISABLED";
  failed_attempts: number;
  locked_until: Date | null;
}

export interface SessionRow {
  id: string;
  user_id: string;
  refresh_hash: string;
  previous_refresh_hash: string | null;
  mfa_verified: boolean;
  last_seen_at: Date;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
}

export interface PolicyRow {
  max_failed_attempts: number | null;
  lockout_minutes: number | null;
  password_min_length: number | null;
  password_min_classes: number | null;
  password_max_age_days: number | null;
  idle_timeout_minutes: number | null;
  absolute_timeout_minutes: number | null;
  mfa_for_all_users: boolean | null;
}

const USER_COLS = `id, tenant_id, username, name, email, preferred_language, password_hash,
  password_changed_at, must_change_password, mfa_secret_enc, mfa_enrolled_at, mfa_last_step,
  status, failed_attempts, locked_until`;

export type SessionRevokeReason =
  "LOGOUT" | "REUSE" | "IDLE" | "ABSOLUTE" | "PASSWORD_CHANGE" | "DISABLED" | "ADMIN";

@Injectable()
export class AuthRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  async policy(): Promise<PolicyRow | null> {
    const r = await this.db.query<PolicyRow>(
      `SELECT max_failed_attempts, lockout_minutes, password_min_length, password_min_classes,
              password_max_age_days, idle_timeout_minutes, absolute_timeout_minutes, mfa_for_all_users
         FROM auth_policies WHERE tenant_id = $1`,
      [this.t],
    );
    return r[0] ?? null;
  }

  /** Username or email, case-insensitive. Locks the row for the attempt counter. */
  async findUserForLogin(login: string): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM users
        WHERE tenant_id = $1 AND (lower(username) = lower($2) OR lower(email) = lower($2))
        ORDER BY (lower(username) = lower($2)) DESC LIMIT 1 FOR UPDATE`,
      [this.t, login],
    );
    return r[0] ?? null;
  }

  // ---- invites ----

  async insertInvitedUser(u: {
    id: string;
    username: string;
    name: string;
    email: string;
    by: string | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO users (id, tenant_id, username, name, email, status, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, 'INVITED', $6, $6)`,
      [u.id, this.t, u.username, u.name, u.email, u.by],
    );
  }

  /** Any earlier link for the same user stops working when a new one is issued. */
  async replaceInvite(i: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
    by: string | null;
  }): Promise<void> {
    await this.db.query(
      `UPDATE user_invites SET revoked_at = $3
        WHERE tenant_id = $1 AND user_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
      [this.t, i.userId, i.now],
    );
    await this.db.query(
      `INSERT INTO user_invites (id, tenant_id, user_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [i.id, this.t, i.userId, i.tokenHash, i.expiresAt, i.by],
    );
  }

  /** Locks the invite so two accepts of the same link cannot both succeed. */
  async findInviteForAccept(tokenHash: string): Promise<{
    id: string;
    user_id: string;
    expires_at: Date;
    accepted_at: Date | null;
    revoked_at: Date | null;
  } | null> {
    const r = await this.db.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      accepted_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, accepted_at, revoked_at FROM user_invites
        WHERE tenant_id = $1 AND token_hash = $2 FOR UPDATE`,
      [this.t, tokenHash],
    );
    return r[0] ?? null;
  }

  async acceptInvite(inviteId: string, userId: string, hash: string, now: Date): Promise<void> {
    await this.db.query(
      `UPDATE user_invites SET accepted_at = $3 WHERE tenant_id = $1 AND id = $2`,
      [this.t, inviteId, now],
    );
    await this.db.query(
      `UPDATE users SET status = 'ACTIVE', password_hash = $3, password_changed_at = $4,
              must_change_password = false, failed_attempts = 0, locked_until = NULL,
              updated_at = now(), updated_by = $2, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'INVITED'`,
      [this.t, userId, hash, now],
    );
  }

  async findUser(id: string): Promise<UserRow | null> {
    const r = await this.db.query<UserRow>(
      `SELECT ${USER_COLS} FROM users WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  async recordFailure(userId: string, lockUntil: Date | null): Promise<number> {
    const r = await this.db.query<{ failed_attempts: number }>(
      `UPDATE users SET failed_attempts = failed_attempts + 1,
              locked_until = COALESCE($3, locked_until), updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING failed_attempts`,
      [this.t, userId, lockUntil],
    );
    return r[0]?.failed_attempts ?? 0;
  }

  async setLock(userId: string, lockUntil: Date): Promise<void> {
    await this.db.query(
      `UPDATE users SET locked_until = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId, lockUntil],
    );
  }

  async recordSuccessReset(userId: string): Promise<void> {
    await this.db.query(
      `UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId],
    );
  }

  async recordSuccess(userId: string, now: Date): Promise<void> {
    await this.db.query(
      `UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = $3,
              updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId, now],
    );
  }

  async updatePasswordHash(userId: string, hash: string, now: Date, byUser: string | null) {
    await this.db.query(
      `UPDATE users SET password_hash = $3, password_changed_at = $4, must_change_password = false,
              updated_at = now(), updated_by = $5, version = version + 1
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId, hash, now, byUser],
    );
  }

  /** Rehash on login keeps password_changed_at (not a password change). */
  async upgradeHash(userId: string, hash: string): Promise<void> {
    await this.db.query(`UPDATE users SET password_hash = $3 WHERE tenant_id = $1 AND id = $2`, [
      this.t,
      userId,
      hash,
    ]);
  }

  async setMfaSecret(userId: string, sealed: string | null): Promise<void> {
    await this.db.query(
      `UPDATE users SET mfa_secret_enc = $3, mfa_enrolled_at = NULL, mfa_last_step = NULL,
              updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId, sealed],
    );
  }

  async markMfaEnrolled(userId: string, now: Date, step: number): Promise<void> {
    await this.db.query(
      `UPDATE users SET mfa_enrolled_at = $3, mfa_last_step = $4, updated_at = now(),
              version = version + 1 WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId, now, step],
    );
  }

  async setMfaLastStep(userId: string, step: number): Promise<void> {
    await this.db.query(`UPDATE users SET mfa_last_step = $3 WHERE tenant_id = $1 AND id = $2`, [
      this.t,
      userId,
      step,
    ]);
  }

  async replaceRecoveryCodes(userId: string, rows: { id: string; hash: string }[]) {
    await this.db.query(`DELETE FROM mfa_recovery_codes WHERE tenant_id = $1 AND user_id = $2`, [
      this.t,
      userId,
    ]);
    for (const r of rows) {
      await this.db.query(
        `INSERT INTO mfa_recovery_codes (id, tenant_id, user_id, code_hash) VALUES ($1, $2, $3, $4)`,
        [r.id, this.t, userId, r.hash],
      );
    }
  }

  /** Marks the code used; returns false if it does not exist or was used already. */
  async consumeRecoveryCode(userId: string, hash: string, now: Date): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE mfa_recovery_codes SET used_at = $4
        WHERE tenant_id = $1 AND user_id = $2 AND code_hash = $3 AND used_at IS NULL
        RETURNING 1`,
      [this.t, userId, hash, now],
    );
    return r.length > 0;
  }

  async remainingRecoveryCodes(userId: string): Promise<number> {
    const r = await this.db.query<{ n: string }>(
      `SELECT count(*) AS n FROM mfa_recovery_codes
        WHERE tenant_id = $1 AND user_id = $2 AND used_at IS NULL`,
      [this.t, userId],
    );
    return Number(r[0]?.n ?? 0);
  }

  // ---- sessions ----

  async createSession(s: {
    id: string;
    userId: string;
    refreshHash: string;
    mfaVerified: boolean;
    now: Date;
    idleExpiresAt: Date;
    absoluteExpiresAt: Date;
    ip: string | null;
    userAgent: string | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO staff_sessions (id, tenant_id, user_id, refresh_hash, mfa_verified, created_at,
         last_seen_at, idle_expires_at, absolute_expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10)`,
      [
        s.id,
        this.t,
        s.userId,
        s.refreshHash,
        s.mfaVerified,
        s.now,
        s.idleExpiresAt,
        s.absoluteExpiresAt,
        s.ip,
        s.userAgent ? s.userAgent.slice(0, 512) : null,
      ],
    );
  }

  async findSession(id: string): Promise<SessionRow | null> {
    const r = await this.db.query<SessionRow>(
      `SELECT id, user_id, refresh_hash, previous_refresh_hash, mfa_verified, last_seen_at,
              idle_expires_at, absolute_expires_at, revoked_at
         FROM staff_sessions WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  /** Current or previous refresh hash; FOR UPDATE serialises concurrent refreshes. */
  async findSessionByRefresh(hash: string): Promise<(SessionRow & { reused: boolean }) | null> {
    const r = await this.db.query<SessionRow & { reused: boolean }>(
      `SELECT id, user_id, refresh_hash, previous_refresh_hash, mfa_verified, last_seen_at,
              idle_expires_at, absolute_expires_at, revoked_at,
              (refresh_hash <> $2) AS reused
         FROM staff_sessions
        WHERE tenant_id = $1 AND (refresh_hash = $2 OR previous_refresh_hash = $2)
        FOR UPDATE`,
      [this.t, hash],
    );
    return r[0] ?? null;
  }

  async rotateRefresh(id: string, newHash: string, now: Date, idleExpiresAt: Date) {
    await this.db.query(
      `UPDATE staff_sessions SET previous_refresh_hash = refresh_hash, refresh_hash = $3,
              last_seen_at = $4, idle_expires_at = $5
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, newHash, now, idleExpiresAt],
    );
  }

  async touch(id: string, now: Date, idleExpiresAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE staff_sessions SET last_seen_at = $3, idle_expires_at = LEAST($4, absolute_expires_at)
        WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL`,
      [this.t, id, now, idleExpiresAt],
    );
  }

  async markSessionMfa(id: string): Promise<void> {
    await this.db.query(
      `UPDATE staff_sessions SET mfa_verified = true WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
  }

  async revokeSession(id: string, reason: SessionRevokeReason, now: Date): Promise<void> {
    await this.db.query(
      `UPDATE staff_sessions SET revoked_at = $3, revoked_reason = $4
        WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL`,
      [this.t, id, now, reason],
    );
  }

  async revokeUserSessions(
    userId: string,
    reason: SessionRevokeReason,
    now: Date,
    exceptSessionId?: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE staff_sessions SET revoked_at = $3, revoked_reason = $4
        WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
          AND ($5::uuid IS NULL OR id <> $5::uuid)`,
      [this.t, userId, now, reason, exceptSessionId ?? null],
    );
  }

  // ---- user administration (story 1.2) ----

  /** Staff users with their postings, designation and scope names resolved. No secrets. */
  async listUsersWithPostings(): Promise<UserListRow[]> {
    return this.db.query<UserListRow>(
      `SELECT u.id, u.username, u.name, u.email, u.status, u.last_login_at, u.version,
              coalesce(json_agg(json_build_object(
                'id', p.id,
                'designationId', p.designation_id,
                'designationName', d.name_en,
                'scopeType', p.scope_type,
                'scopeIds', p.scope_ids,
                'scopeNames', coalesce((
                  SELECT array_agg(x.name_en ORDER BY x.name_en) FROM (
                    SELECT name_en FROM departments
                     WHERE tenant_id = p.tenant_id AND id = ANY(p.scope_ids) AND p.scope_type = 'DEPARTMENTS'
                    UNION ALL
                    SELECT name_en FROM offices
                     WHERE tenant_id = p.tenant_id AND id = ANY(p.scope_ids) AND p.scope_type = 'OFFICES'
                  ) x), '{}'),
                'roleCodes', coalesce((
                  SELECT array_agg(r.code ORDER BY r.code) FROM posting_roles pr
                    JOIN roles r ON r.id = pr.role_id AND r.tenant_id = pr.tenant_id
                   WHERE pr.posting_id = p.id AND pr.tenant_id = p.tenant_id), '{}'),
                'isActing', p.is_acting,
                'fromDate', p.from_date::text,
                'toDate', p.to_date::text
              ) ORDER BY p.from_date DESC) FILTER (WHERE p.id IS NOT NULL), '[]') AS postings
         FROM users u
         LEFT JOIN postings p ON p.user_id = u.id AND p.tenant_id = u.tenant_id
         LEFT JOIN designations d ON d.id = p.designation_id AND d.tenant_id = p.tenant_id
        WHERE u.tenant_id = $1
        GROUP BY u.id
        ORDER BY u.status = 'DISABLED', lower(u.name)`,
      [this.t],
    );
  }

  /** ACTIVE <-> DISABLED (an INVITED user is disabled too, which voids the invite). */
  async setUserStatus(
    userId: string,
    from: readonly UserRow["status"][],
    to: UserRow["status"],
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE users SET status = $3, updated_at = now(), updated_by = $4, version = version + 1,
              failed_attempts = CASE WHEN $3 = 'ACTIVE' THEN 0 ELSE failed_attempts END,
              locked_until = CASE WHEN $3 = 'ACTIVE' THEN NULL ELSE locked_until END
        WHERE tenant_id = $1 AND id = $2 AND status = ANY($5::text[])
        RETURNING id`,
      [this.t, userId, to, by, from],
    );
    return r.length === 1;
  }
}

export interface UserListRow {
  id: string;
  username: string;
  name: string;
  email: string | null;
  status: "INVITED" | "ACTIVE" | "DISABLED";
  last_login_at: Date | null;
  version: number;
  postings: {
    id: string;
    designationId: string | null;
    designationName: string | null;
    scopeType: "ALL" | "DEPARTMENTS" | "OFFICES";
    scopeIds: string[];
    scopeNames: string[];
    roleCodes: string[];
    isActing: boolean;
    fromDate: string;
    toDate: string | null;
  }[];
}
