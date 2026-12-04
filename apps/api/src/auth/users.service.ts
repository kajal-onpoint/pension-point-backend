/**
 * Staff user administration owned by the auth module (it owns the users table). Story 0.4,
 * and the first-tenant-admin step of tenant setup (0.8): the platform calls createInvite
 * inside the new tenant's context.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { InviteCreateRequest, InviteCreated, UserView } from "@pp/shared";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";
import { AUTH_CONFIG, type AuthConfig } from "./auth.config";
import { AuthRepository } from "./auth.repository";
import { randomToken, sha256 } from "./crypto/tokens";
import { badRequest, conflict, istDate, isUniqueViolation, notFound } from "./errors";
import { uuidv7 } from "./ids";
import { CLOCK, type Clock } from "./ports";

@Injectable()
export class UsersService {
  constructor(
    @Inject(AuthRepository) private readonly repo: AuthRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  /**
   * Creates the user INVITED (no password) with one posting holding `roleCodes`, and returns
   * a single-use invite token. `by` is the acting user, or null for platform setup.
   */
  async createInvite(by: string | null, input: InviteCreateRequest): Promise<InviteCreated> {
    const now = this.clock.now();
    const userId = uuidv7(now.getTime());
    try {
      await this.repo.insertInvitedUser({
        id: userId,
        username: input.username,
        name: input.name,
        email: input.email,
        by,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("auth.invite.userExists");
      throw err;
    }
    await this.access.createPosting(by, {
      userId,
      designationId: input.designationId,
      scopeType: input.scopeType,
      scopeIds: input.scopeIds,
      fromDate: istDate(now),
      roleCodes: input.roleCodes,
    });
    const issued = await this.issue(by, userId, now);
    await this.audit.record({
      action: "auth.user_invited",
      entityType: "user",
      entityId: userId,
      after: { username: input.username, roleCodes: input.roleCodes, expiresAt: issued.expiresAt },
    });
    return issued;
  }

  /** A fresh link for a user who has not accepted yet; earlier links stop working. */
  async reissueInvite(by: string | null, userId: string): Promise<InviteCreated> {
    const user = await this.repo.findUser(userId);
    if (!user) throw notFound();
    if (user.status !== "INVITED") throw conflict("auth.invite.alreadyActive");
    const issued = await this.issue(by, userId, this.clock.now());
    await this.audit.record({
      action: "auth.invite_reissued",
      entityType: "user",
      entityId: userId,
      after: { expiresAt: issued.expiresAt },
    });
    return issued;
  }

  private async issue(by: string | null, userId: string, now: Date): Promise<InviteCreated> {
    const token = randomToken();
    const expiresAt = new Date(now.getTime() + this.config.inviteTtlHours * 3_600_000);
    await this.repo.replaceInvite({
      id: uuidv7(now.getTime()),
      userId,
      tokenHash: sha256(token),
      expiresAt,
      now,
      by,
    });
    return { userId, token, expiresAt: expiresAt.toISOString() };
  }

  // ---- user administration (story 1.2, PP-2-3) ----

  async list(): Promise<UserView[]> {
    const rows = await this.repo.listUsersWithPostings();
    return rows.map((u) => ({
      id: u.id,
      username: u.username,
      name: u.name,
      email: u.email,
      status: u.status,
      lastLoginAt: u.last_login_at ? u.last_login_at.toISOString() : null,
      postings: u.postings,
      version: u.version,
    }));
  }

  /**
   * Disables a user and ends their sessions at once. Their pending work stays with the stage, so
   * other eligible users pick it up (rerouting to a chosen fallback arrives with the queues, 1.12).
   */
  async deactivate(by: string, userId: string, reason: string): Promise<void> {
    if (by === userId) throw badRequest("auth.users.cannotDisableSelf");
    const user = await this.repo.findUser(userId);
    if (!user) throw notFound();
    if (!(await this.repo.setUserStatus(userId, ["ACTIVE", "INVITED"], "DISABLED", by))) {
      throw conflict("auth.users.alreadyDisabled");
    }
    await this.repo.revokeUserSessions(userId, "DISABLED", this.clock.now());
    await this.audit.record({
      action: "auth.user_disabled",
      entityType: "user",
      entityId: userId,
      before: { status: user.status },
      after: { status: "DISABLED" },
      reason,
    });
  }

  async reactivate(by: string, userId: string, reason: string): Promise<void> {
    const user = await this.repo.findUser(userId);
    if (!user) throw notFound();
    if (user.status !== "DISABLED") throw conflict("auth.users.notDisabled");
    // A user who never set a password goes back to INVITED and needs a fresh invite link.
    const to = user.password_hash ? "ACTIVE" : "INVITED";
    if (!(await this.repo.setUserStatus(userId, ["DISABLED"], to, by))) {
      throw conflict("auth.users.notDisabled");
    }
    await this.audit.record({
      action: "auth.user_enabled",
      entityType: "user",
      entityId: userId,
      before: { status: "DISABLED" },
      after: { status: to },
      reason,
    });
  }
}
