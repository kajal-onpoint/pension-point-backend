/** SQL for roles, role_permissions, postings, posting_roles and delegations. */
import { Inject, Injectable } from "@nestjs/common";
import type { DelegationInput, PostingInput, ScopeType } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";

interface PostingRow {
  id: string;
  user_id: string;
  designation_id: string | null;
  scope_type: ScopeType;
  scope_ids: string[];
  from_date: string;
  to_date: string | null;
  role_codes: string[] | null;
  permissions: string[] | null;
}

export interface RoleRow {
  id: string;
  code: string;
  name_en: string;
  name_mr: string | null;
  is_builtin: boolean;
  active: boolean;
  permissions: string[];
  version: number;
}

export interface DelegationRow {
  id: string;
  from_posting_id: string;
  to_user_id: string;
  from_date: string;
  to_date: string;
  reason: string;
  revoked_at: Date | null;
}

// Dates come back as text (YYYY-MM-DD) so no timezone shifts happen in JS.
const POSTING_SELECT = `
  SELECT p.id, p.user_id, p.designation_id, p.scope_type, p.scope_ids::text[] AS scope_ids,
         p.from_date::text AS from_date, p.to_date::text AS to_date,
         array_remove(array_agg(DISTINCT r.code), NULL) AS role_codes,
         array_remove(array_agg(DISTINCT rp.permission_code), NULL) AS permissions
    FROM postings p
    LEFT JOIN posting_roles pr ON pr.posting_id = p.id AND pr.tenant_id = p.tenant_id
    LEFT JOIN roles r ON r.id = pr.role_id AND r.tenant_id = p.tenant_id AND r.active
    LEFT JOIN role_permissions rp ON rp.role_id = r.id AND rp.tenant_id = p.tenant_id`;

function toInput(r: PostingRow): PostingInput {
  return {
    postingId: r.id,
    designationId: r.designation_id,
    scopeType: r.scope_type,
    scopeIds: r.scope_ids,
    fromDate: r.from_date,
    toDate: r.to_date,
    roleCodes: r.role_codes ?? [],
    permissions: r.permissions ?? [],
  };
}

@Injectable()
export class AccessRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  async postingsOfUser(userId: string): Promise<PostingInput[]> {
    const r = await this.db.query<PostingRow>(
      `${POSTING_SELECT} WHERE p.tenant_id = $1 AND p.user_id = $2 GROUP BY p.id ORDER BY p.from_date`,
      [this.t, userId],
    );
    return r.map(toInput);
  }

  /** Unrevoked delegations to the user, with the delegator's posting expanded. */
  async delegationsToUser(userId: string): Promise<DelegationInput[]> {
    const d = await this.db.query<DelegationRow>(
      `SELECT id, from_posting_id, to_user_id, from_date::text AS from_date, to_date::text AS to_date,
              reason, revoked_at
         FROM delegations WHERE tenant_id = $1 AND to_user_id = $2 AND revoked_at IS NULL`,
      [this.t, userId],
    );
    if (d.length === 0) return [];
    const ids = d.map((x) => x.from_posting_id);
    const p = await this.db.query<PostingRow>(
      `${POSTING_SELECT} WHERE p.tenant_id = $1 AND p.id = ANY($2::uuid[]) GROUP BY p.id`,
      [this.t, ids],
    );
    const byId = new Map(p.map((x) => [x.id, toInput(x)]));
    return d.flatMap((x) => {
      const posting = byId.get(x.from_posting_id);
      return posting
        ? [{ delegationId: x.id, fromDate: x.from_date, toDate: x.to_date, posting }]
        : [];
    });
  }

  async findPosting(id: string): Promise<(PostingInput & { userId: string }) | null> {
    const r = await this.db.query<PostingRow>(
      `${POSTING_SELECT} WHERE p.tenant_id = $1 AND p.id = $2 GROUP BY p.id`,
      [this.t, id],
    );
    const row = r[0];
    return row ? { ...toInput(row), userId: row.user_id } : null;
  }

  // ---- roles ----

  async listRoles(): Promise<RoleRow[]> {
    const r = await this.db.query<RoleRow>(
      `SELECT r.id, r.code, r.name_en, r.name_mr, r.is_builtin, r.active, r.version,
              COALESCE(array_agg(rp.permission_code ORDER BY rp.permission_code)
                       FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id AND rp.tenant_id = r.tenant_id
        WHERE r.tenant_id = $1 GROUP BY r.id ORDER BY r.code`,
      [this.t],
    );
    return r;
  }

  async findRole(id: string): Promise<RoleRow | null> {
    return (await this.listRoles()).find((r) => r.id === id) ?? null;
  }

  async roleIdsByCode(codes: readonly string[]): Promise<Map<string, string>> {
    const r = await this.db.query<{ id: string; code: string }>(
      `SELECT id, code FROM roles WHERE tenant_id = $1 AND code = ANY($2::text[]) AND active`,
      [this.t, codes],
    );
    return new Map(r.map((x) => [x.code, x.id]));
  }

  async insertRole(role: {
    id: string;
    code: string;
    nameEn: string;
    nameMr: string | null;
    isBuiltin: boolean;
    by: string | null;
  }): Promise<boolean> {
    const r = await this.db.query(
      `INSERT INTO roles (id, tenant_id, code, name_en, name_mr, is_builtin, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) ON CONFLICT (tenant_id, code) DO NOTHING RETURNING 1`,
      [role.id, this.t, role.code, role.nameEn, role.nameMr, role.isBuiltin, role.by],
    );
    return r.length > 0;
  }

  /** Replaces the role's permission set. Optimistic lock on roles.version. */
  async setRolePermissions(
    roleId: string,
    codes: readonly string[],
    expectedVersion: number | null,
    by: string | null,
  ): Promise<boolean> {
    const u = await this.db.query(
      `UPDATE roles SET version = version + 1, updated_at = now(), updated_by = $4
        WHERE tenant_id = $1 AND id = $2 AND ($3::int IS NULL OR version = $3::int) RETURNING 1`,
      [this.t, roleId, expectedVersion, by],
    );
    if (u.length === 0) return false;
    await this.db.query(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2`, [
      this.t,
      roleId,
    ]);
    if (codes.length > 0) {
      await this.db.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission_code, created_by)
         SELECT $1, $2, unnest($3::text[]), $4`,
        [this.t, roleId, codes, by],
      );
    }
    return true;
  }

  // ---- postings ----

  async insertPosting(p: {
    id: string;
    userId: string;
    designationId: string | null;
    scopeType: ScopeType;
    scopeIds: readonly string[];
    isActing: boolean;
    fromDate: string;
    toDate: string | null;
    roleIds: readonly string[];
    by: string | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO postings (id, tenant_id, user_id, designation_id, scope_type, scope_ids, is_acting,
         from_date, to_date, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9, $10, $10)`,
      [
        p.id,
        this.t,
        p.userId,
        p.designationId,
        p.scopeType,
        p.scopeIds,
        p.isActing,
        p.fromDate,
        p.toDate,
        p.by,
      ],
    );
    for (const roleId of p.roleIds) {
      await this.db.query(
        `INSERT INTO posting_roles (tenant_id, posting_id, role_id, created_by) VALUES ($1, $2, $3, $4)`,
        [this.t, p.id, roleId, p.by],
      );
    }
  }

  async endPosting(id: string, toDate: string, by: string | null): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE postings SET to_date = $3, updated_at = now(), updated_by = $4, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND from_date <= $3 AND (to_date IS NULL OR to_date > $3) RETURNING 1`,
      [this.t, id, toDate, by],
    );
    return r.length > 0;
  }

  // ---- delegations ----

  async insertDelegation(d: {
    id: string;
    fromPostingId: string;
    toUserId: string;
    fromDate: string;
    toDate: string;
    reason: string;
    by: string | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO delegations (id, tenant_id, from_posting_id, to_user_id, from_date, to_date, reason,
         created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
      [d.id, this.t, d.fromPostingId, d.toUserId, d.fromDate, d.toDate, d.reason, d.by],
    );
  }

  async listDelegations(): Promise<DelegationRow[]> {
    const r = await this.db.query<DelegationRow>(
      `SELECT id, from_posting_id, to_user_id, from_date::text AS from_date, to_date::text AS to_date,
              reason, revoked_at FROM delegations WHERE tenant_id = $1 ORDER BY from_date DESC`,
      [this.t],
    );
    return r;
  }

  async findDelegation(id: string): Promise<DelegationRow | null> {
    const r = await this.db.query<DelegationRow>(
      `SELECT id, from_posting_id, to_user_id, from_date::text AS from_date, to_date::text AS to_date,
              reason, revoked_at FROM delegations WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  async revokeDelegation(id: string, reason: string, by: string | null): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE delegations SET revoked_at = now(), revoked_reason = $3, updated_at = now(),
              updated_by = $4, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING 1`,
      [this.t, id, reason, by],
    );
    return r.length > 0;
  }
}
