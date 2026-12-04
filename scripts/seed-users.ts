/**
 * Seeds a tenant's built-in roles and its synthetic `users_sample` (seed/tenants/*.json) for
 * local dev and the build-phase staging environment (D-10: never in UAT or production).
 *
 * Called by db-seed.ts inside its per-tenant transaction, as the owner role, with
 * app.tenant_id already set (FORCE RLS applies to the owner too). Idempotent: existing roles,
 * users and postings are left alone, so edits made in the app survive a re-seed.
 *
 * The password comes from SEED_DEV_PASSWORD; there is no default in code. Users holding
 * approve/admin permissions are asked to enrol in MFA on first sign-in.
 */
import { hash } from "@node-rs/argon2";
import {
  BUILTIN_ROLE_CODES,
  BUILTIN_ROLE_TEMPLATES,
  checkPassword,
  DEFAULT_AUTH_POLICY,
  isPermissionCode,
  PLATFORM_PERMISSIONS,
} from "../packages/shared/src/index.js";
import type pg from "pg";

export interface SampleUser {
  username: string;
  name: string;
  email?: string;
  designation: string | null;
  scope: "ALL" | { departments?: string[]; offices?: string[] };
  roles: string[];
}

export interface CustomRoleSeed {
  code: string;
  name_en: string;
  permissions: string[];
}

const ROLE_NAMES: Record<string, string> = {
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

/** Postings in seed data start on this date (synthetic). */
const SEED_POSTING_FROM = "2020-01-01";

async function idsByCode(
  client: pg.ClientBase,
  table: "designations" | "departments" | "offices",
  tenantId: string,
  codes: string[],
): Promise<Map<string, string>> {
  if (codes.length === 0) return new Map();
  const exists = (await client.query<{ t: string | null }>("SELECT to_regclass($1) AS t", [table]))
    .rows[0]?.t;
  if (!exists) throw new Error(`seed-users: table ${table} is missing (run migrations first)`);
  const r = await client.query<{ id: string; code: string }>(
    `SELECT id, code FROM ${table} WHERE tenant_id = $1 AND code = ANY($2::text[])`,
    [tenantId, codes],
  );
  const map = new Map(r.rows.map((x) => [x.code, x.id]));
  const missing = codes.filter((c) => !map.has(c));
  if (missing.length) throw new Error(`seed-users: unknown ${table} ${missing.join(", ")}`);
  return map;
}

export async function seedCustomRoles(
  client: pg.ClientBase,
  tenantId: string,
  customRoles: CustomRoleSeed[],
): Promise<void> {
  for (const role of customRoles) {
    for (const p of role.permissions) {
      if (!isPermissionCode(p)) throw new Error(`seed-users: ${role.code} has unknown permission ${p}`);
    }
    const r = await client.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, code, name_en, is_builtin) VALUES ($1, $2, $3, false)
       ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id`,
      [tenantId, role.code, role.name_en],
    );
    const id = r.rows[0]?.id;
    if (!id) continue;
    await client.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_code)
       SELECT $1, $2, unnest($3::text[])`,
      [tenantId, id, role.permissions],
    );
  }
}

export async function seedBuiltinRoles(client: pg.ClientBase, tenantId: string): Promise<void> {
  for (const code of BUILTIN_ROLE_CODES) {
    const r = await client.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, code, name_en, is_builtin) VALUES ($1, $2, $3, true)
       ON CONFLICT (tenant_id, code) DO NOTHING RETURNING id`,
      [tenantId, code, ROLE_NAMES[code] ?? code],
    );
    const id = r.rows[0]?.id;
    if (!id) continue; // already there; never overwrite a tenant's edits
    await client.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission_code)
       SELECT $1, $2, unnest($3::text[])`,
      [tenantId, id, [...BUILTIN_ROLE_TEMPLATES[code]]],
    );
  }
}

export async function seedUsers(
  client: pg.ClientBase,
  tenantId: string,
  usersSample: SampleUser[],
  password: string,
  customRoles: CustomRoleSeed[] = [],
): Promise<{ created: number; skipped: number }> {
  const problems = checkPassword(DEFAULT_AUTH_POLICY, password);
  if (problems.length) throw new Error(`SEED_DEV_PASSWORD fails the password policy: ${problems}`);
  await seedBuiltinRoles(client, tenantId);
  if (customRoles.length > 0) await seedCustomRoles(client, tenantId, customRoles);

  const passwordHash = await hash(password, {
    algorithm: 2, // Algorithm.Argon2id (a const enum, not importable under isolatedModules)
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  const designations = await idsByCode(client, "designations", tenantId, [
    ...new Set(usersSample.flatMap((u) => (u.designation ? [u.designation] : []))),
  ]);
  const departments = await idsByCode(client, "departments", tenantId, [
    ...new Set(usersSample.flatMap((u) => (u.scope === "ALL" ? [] : (u.scope.departments ?? [])))),
  ]);
  const offices = await idsByCode(client, "offices", tenantId, [
    ...new Set(usersSample.flatMap((u) => (u.scope === "ALL" ? [] : (u.scope.offices ?? [])))),
  ]);
  const roles = new Map(
    (
      await client.query<{ id: string; code: string }>(
        `SELECT id, code FROM roles WHERE tenant_id = $1`,
        [tenantId],
      )
    ).rows.map((r) => [r.code, r.id]),
  );

  let created = 0;
  let skipped = 0;
  for (const u of usersSample) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO users (tenant_id, username, name, email, password_hash, password_changed_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (tenant_id, lower(username)) DO NOTHING RETURNING id`,
      [tenantId, u.username, u.name, u.email ?? null, passwordHash],
    );
    const userId = ins.rows[0]?.id;
    if (!userId) {
      skipped++;
      continue;
    }
    let scopeType: "ALL" | "DEPARTMENTS" | "OFFICES" = "ALL";
    let scopeIds: string[] = [];
    if (u.scope !== "ALL") {
      if (u.scope.departments?.length) {
        scopeType = "DEPARTMENTS";
        scopeIds = u.scope.departments.map((c) => departments.get(c)!);
      } else if (u.scope.offices?.length) {
        scopeType = "OFFICES";
        scopeIds = u.scope.offices.map((c) => offices.get(c)!);
      }
    }
    const p = await client.query<{ id: string }>(
      `INSERT INTO postings (tenant_id, user_id, designation_id, scope_type, scope_ids, from_date)
       VALUES ($1, $2, $3, $4, $5::uuid[], $6) RETURNING id`,
      [
        tenantId,
        userId,
        u.designation ? designations.get(u.designation)! : null,
        scopeType,
        scopeIds,
        SEED_POSTING_FROM,
      ],
    );
    for (const code of u.roles) {
      const roleId = roles.get(code);
      if (!roleId) throw new Error(`seed-users: ${u.username} has unknown role ${code}`);
      await client.query(
        `INSERT INTO posting_roles (tenant_id, posting_id, role_id) VALUES ($1, $2, $3)`,
        [tenantId, p.rows[0]!.id, roleId],
      );
    }
    created++;
  }
  return { created, skipped };
}

/** Synthetic onPoint platform admin for the demo console (build phase only, like users_sample). */
export const SAMPLE_PLATFORM_USER = { username: "onpoint.admin", name: "onPoint Demo Admin" };

/**
 * Creates the sample platform admin with every platform permission. Idempotent: an existing
 * user (and its password or MFA) is left alone.
 */
export async function seedPlatformUser(client: pg.ClientBase, password: string): Promise<boolean> {
  const problems = checkPassword(DEFAULT_AUTH_POLICY, password);
  if (problems.length) throw new Error(`SEED_DEV_PASSWORD fails the password policy: ${problems}`);
  const passwordHash = await hash(password, {
    algorithm: 2,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  const r = await client.query(
    `INSERT INTO platform_users (username, name, password_hash, permissions)
     VALUES ($1, $2, $3, $4) ON CONFLICT (lower(username)) DO NOTHING`,
    [
      SAMPLE_PLATFORM_USER.username,
      SAMPLE_PLATFORM_USER.name,
      passwordHash,
      [...PLATFORM_PERMISSIONS],
    ],
  );
  return (r.rowCount ?? 0) > 0;
}
