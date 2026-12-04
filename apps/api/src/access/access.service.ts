/**
 * Roles, postings, delegations and scope checks (story 0.5 / PP-0-3).
 * Permission = role permissions ∩ data scope ∩ stage eligibility (the last is the workflow
 * module's job; it receives the same postings).
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  BUILTIN_ROLE_CODES,
  BUILTIN_ROLE_TEMPLATES,
  can,
  grantsOn,
  isActiveOn,
  isPermissionCode,
  resolveAccess,
  type AccessSnapshot,
  type Grant,
  type PermissionCode,
  type PostingInput,
  type ScopeType,
  type ScopedResource,
} from "@pp/shared";
import {
  badRequest,
  conflict,
  forbidden,
  isFkViolation,
  isUniqueViolation,
  istDate,
  notFound,
} from "../auth/errors";
import { uuidv7 } from "../auth/ids";
import { AuditService } from "../audit/audit.service";
import { CLOCK, type Clock, type Principal } from "../auth/ports";
import { AccessRepository, type RoleRow } from "./access.repository";

/** English role names for the built-in templates; tenants rename them freely. */
const BUILTIN_NAMES: Record<(typeof BUILTIN_ROLE_CODES)[number], string> = {
  TENANT_ADMIN: "Tenant administrator",
  CLERK: "Clerk",
  VERIFIER: "Verifier",
  APPROVER: "Approver",
  ACCOUNTS: "Accounts",
  AUDIT: "Audit",
  SANCTIONING_AUTHORITY: "Sanctioning authority",
  DISBURSING: "Pension disbursing",
  AUDITOR_READONLY: "Auditor (read-only)",
  LEADERSHIP_READONLY: "Leadership (read-only)",
  HELPDESK: "Helpdesk",
};

@Injectable()
export class AccessService {
  constructor(
    @Inject(AccessRepository) private readonly repo: AccessRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  today(): string {
    return istDate(this.clock.now());
  }

  async snapshot(userId: string): Promise<AccessSnapshot> {
    const [postings, delegations] = await Promise.all([
      this.repo.postingsOfUser(userId),
      this.repo.delegationsToUser(userId),
    ]);
    return resolveAccess({ postings, delegations, today: this.today() });
  }

  /** Postings the user acts under today: their own, then delegated ones ("for" someone). */
  async postingSummaries(userId: string) {
    const today = this.today();
    const [postings, delegations] = await Promise.all([
      this.repo.postingsOfUser(userId),
      this.repo.delegationsToUser(userId),
    ]);
    const summary = (p: PostingInput, delegated: boolean) => ({
      postingId: p.postingId,
      designationId: p.designationId,
      scopeType: p.scopeType,
      roleCodes: [...p.roleCodes],
      delegated,
    });
    return [
      ...postings
        .filter((p) => isActiveOn(p.fromDate, p.toDate, today))
        .map((p) => summary(p, false)),
      ...delegations
        .filter((d) => isActiveOn(d.fromDate, d.toDate, today))
        .filter((d) => isActiveOn(d.posting.fromDate, d.posting.toDate, today))
        .map((d) => summary(d.posting, true)),
    ];
  }

  /**
   * Returns the grant that allows the action on this resource, or audits the denial
   * (in its own transaction, so it survives the 403) and throws.
   */
  async assertOn(
    principal: Principal,
    permission: PermissionCode,
    resource: ScopedResource & { entityType: string; entityId?: string },
  ): Promise<Grant> {
    const g = grantsOn(principal.access, permission, resource);
    // Prefer acting under one's own posting over a delegated one.
    const own = g.find((x) => !x.delegationId);
    const chosen = own ?? g[0];
    if (chosen) return chosen;
    await this.audit.recordDetached({
      action: "access.denied",
      entityType: resource.entityType,
      entityId: resource.entityId ?? null,
      after: { permission, scoped: true },
    });
    throw forbidden("access.outOfScope");
  }

  // ---- roles ----

  /** Copies the built-in role templates into the tenant. Idempotent; never overwrites edits. */
  async ensureBuiltinRoles(by: string | null = null): Promise<number> {
    let created = 0;
    for (const code of BUILTIN_ROLE_CODES) {
      const id = uuidv7();
      const inserted = await this.repo.insertRole({
        id,
        code,
        nameEn: BUILTIN_NAMES[code],
        nameMr: null,
        isBuiltin: true,
        by,
      });
      if (inserted) {
        await this.repo.setRolePermissions(id, BUILTIN_ROLE_TEMPLATES[code], null, by);
        created++;
      }
    }
    return created;
  }

  listRoles(): Promise<RoleRow[]> {
    return this.repo.listRoles();
  }

  async createRole(
    by: string,
    input: { code: string; nameEn: string; nameMr?: string | null; permissions: string[] },
  ): Promise<RoleRow> {
    const codes = validateCodes(input.permissions);
    const id = uuidv7();
    const ok = await this.repo.insertRole({
      id,
      code: input.code,
      nameEn: input.nameEn,
      nameMr: input.nameMr ?? null,
      isBuiltin: false,
      by,
    });
    if (!ok) throw conflict("access.role.codeTaken");
    await this.repo.setRolePermissions(id, codes, null, by);
    const role = await this.repo.findRole(id);
    await this.audit.record({
      action: "access.role_created",
      entityType: "role",
      entityId: id,
      after: role,
    });
    return role!;
  }

  async setRolePermissions(
    by: string,
    roleId: string,
    permissions: string[],
    expectedVersion: number,
    reason: string,
  ): Promise<RoleRow> {
    const before = await this.repo.findRole(roleId);
    if (!before) throw notFound();
    const codes = validateCodes(permissions);
    if (!(await this.repo.setRolePermissions(roleId, codes, expectedVersion, by))) {
      throw conflict("common.staleVersion");
    }
    const after = await this.repo.findRole(roleId);
    await this.audit.record({
      action: "access.role_permissions_changed",
      entityType: "role",
      entityId: roleId,
      before: { permissions: before.permissions },
      after: { permissions: after!.permissions },
      reason,
    });
    return after!;
  }

  // ---- postings ----

  async createPosting(
    by: string | null,
    input: {
      userId: string;
      designationId: string | null;
      scopeType: ScopeType;
      scopeIds: string[];
      isActing?: boolean;
      fromDate: string;
      toDate?: string | null;
      roleCodes: string[];
    },
  ): Promise<string> {
    if ((input.scopeType === "ALL") !== (input.scopeIds.length === 0)) {
      throw badRequest("access.posting.scopeMismatch");
    }
    const roleIds = await this.repo.roleIdsByCode(input.roleCodes);
    const missing = input.roleCodes.filter((c) => !roleIds.has(c));
    if (missing.length) throw badRequest("access.posting.unknownRole", { roles: missing });
    const id = uuidv7();
    try {
      await this.repo.insertPosting({
        id,
        userId: input.userId,
        designationId: input.designationId,
        scopeType: input.scopeType,
        scopeIds: input.scopeIds,
        isActing: input.isActing ?? false,
        fromDate: input.fromDate,
        toDate: input.toDate ?? null,
        roleIds: [...roleIds.values()],
        by,
      });
    } catch (err) {
      if (isFkViolation(err)) throw badRequest("access.posting.unknownReference");
      throw err;
    }
    await this.audit.record({
      action: "access.posting_created",
      entityType: "posting",
      entityId: id,
      after: { ...input, id },
    });
    return id;
  }

  async endPosting(by: string, postingId: string, toDate: string, reason: string): Promise<void> {
    const before = await this.repo.findPosting(postingId);
    if (!before) throw notFound();
    if (!(await this.repo.endPosting(postingId, toDate, by))) {
      throw badRequest("access.posting.invalidEndDate");
    }
    await this.audit.record({
      action: "access.posting_ended",
      entityType: "posting",
      entityId: postingId,
      before: { toDate: before.toDate },
      after: { toDate },
      reason,
    });
  }

  // ---- delegations ----

  async createDelegation(
    principal: Principal,
    input: {
      fromPostingId: string;
      toUserId: string;
      fromDate: string;
      toDate: string;
      reason: string;
    },
  ) {
    const posting = await this.repo.findPosting(input.fromPostingId);
    if (!posting) throw notFound();
    await this.assertMayDelegate(principal, posting.userId, input.fromPostingId);
    if (posting.userId === input.toUserId) throw badRequest("access.delegation.toSelf");
    if (input.toDate < input.fromDate) throw badRequest("access.delegation.dates");
    if (
      input.fromDate < posting.fromDate ||
      (posting.toDate !== null && input.toDate > posting.toDate)
    ) {
      throw badRequest("access.delegation.outsidePosting");
    }
    const id = uuidv7();
    try {
      await this.repo.insertDelegation({ id, ...input, by: principal.userId });
    } catch (err) {
      if (isFkViolation(err)) throw badRequest("access.delegation.unknownUser");
      if (isUniqueViolation(err)) throw conflict("access.delegation.duplicate");
      throw err;
    }
    await this.audit.record({
      action: "access.delegation_created",
      entityType: "delegation",
      entityId: id,
      after: { id, ...input },
      reason: input.reason,
    });
    return id;
  }

  listDelegations() {
    return this.repo.listDelegations();
  }

  async revokeDelegation(principal: Principal, id: string, reason: string): Promise<void> {
    const d = await this.repo.findDelegation(id);
    if (!d) throw notFound();
    const posting = await this.repo.findPosting(d.from_posting_id);
    await this.assertMayDelegate(principal, posting?.userId ?? null, d.from_posting_id);
    if (!(await this.repo.revokeDelegation(id, reason, principal.userId))) {
      throw conflict("access.delegation.alreadyRevoked");
    }
    await this.audit.record({
      action: "access.delegation_revoked",
      entityType: "delegation",
      entityId: id,
      reason,
    });
  }

  /** delegation.manage, or the user who holds the posting being delegated. */
  private async assertMayDelegate(
    principal: Principal,
    postingUserId: string | null,
    postingId: string,
  ): Promise<void> {
    if (can(principal.access, "delegation.manage") || postingUserId === principal.userId) return;
    await this.audit.recordDetached({
      action: "access.denied",
      entityType: "posting",
      entityId: postingId,
      after: { permission: "delegation.manage" },
    });
    throw forbidden("access.forbidden");
  }
}

function validateCodes(codes: string[]): PermissionCode[] {
  const unknown = codes.filter((c) => !isPermissionCode(c));
  if (unknown.length) throw badRequest("access.role.unknownPermission", { permissions: unknown });
  return [...new Set(codes)] as PermissionCode[];
}
