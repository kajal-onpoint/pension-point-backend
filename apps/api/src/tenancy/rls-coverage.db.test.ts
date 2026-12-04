/**
 * RLS coverage test (docs/13 §3.1, ADR-002). Runs against the fully migrated schema, so every
 * table any later migration adds is checked too.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_URL, HAS_DB, OWNER_URL, asApp, ensureTenants, type Fixture } from "../test-support/db";

describe.skipIf(!HAS_DB)("RLS coverage", () => {
  let owner: pg.Client;
  let fx: Fixture;

  beforeAll(async () => {
    fx = await ensureTenants();
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
  });

  it("every table with a tenant_id column has RLS enabled and forced, with a policy on tenant_id", async () => {
    const { rows } = await owner.query<{
      table_name: string;
      rls: boolean;
      forced: boolean;
      policies: number;
      nullable: string;
    }>(`
      SELECT c.table_name, k.relrowsecurity AS rls, k.relforcerowsecurity AS forced,
             (SELECT count(*)::int FROM pg_policies p
               WHERE p.schemaname = 'public' AND p.tablename = c.table_name
                 AND p.qual LIKE '%tenant_id%' AND p.with_check LIKE '%tenant_id%') AS policies,
             c.is_nullable AS nullable
        FROM information_schema.columns c
        JOIN pg_class k ON k.relname = c.table_name
        JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = c.table_schema
       WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND k.relkind IN ('r','p')`);
    expect(rows.length).toBeGreaterThan(0);
    const offenders = rows.filter(
      (r) => !r.rls || !r.forced || r.policies < 1 || r.nullable !== "NO",
    );
    expect(offenders.map((r) => r.table_name)).toEqual([]);
  });

  it("no platform table has a tenant_id column", async () => {
    const { rows } = await owner.query<{ table_name: string }>(`
      SELECT table_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'tenant_id'
         AND table_name IN (SELECT table_name FROM information_schema.columns
                             WHERE table_schema = 'public' AND column_name = 'owner_tenant_id')`);
    expect(rows).toEqual([]);
    for (const t of ["tenants", "tenant_domains", "platform_audit_events"]) {
      const r = await owner.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='tenant_id'",
        [t],
      );
      expect(r.rowCount, t).toBe(0);
    }
  });

  it("the runtime role cannot bypass RLS", async () => {
    const c = new pg.Client({ connectionString: APP_URL });
    await c.connect();
    try {
      const { rows } = await c.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    } finally {
      await c.end();
    }
  });

  it("resolve_tenant works with no tenant context, while platform tables stay closed", async () => {
    await asApp(null, async (c) => {
      const byCode = await c.query("SELECT id, code FROM resolve_tenant_code('tmc')");
      expect(byCode.rows).toEqual([{ id: fx.tmc, code: "TMC" }]);
      const byHost = await c.query("SELECT code FROM resolve_tenant('PENSION.THANE-TEST.EXAMPLE')");
      expect(byHost.rows).toEqual([{ code: "TMC" }]);
      const none = await c.query("SELECT * FROM resolve_tenant('nobody.example')");
      expect(none.rowCount).toBe(0);
    });
    for (const t of [
      "tenants",
      "tenant_domains",
      "platform_audit_events",
      "platform_users",
      "platform_sessions",
      "schema_migrations",
    ]) {
      await asApp(null, async (c) => {
        await expect(c.query(`SELECT * FROM ${t} LIMIT 1`)).rejects.toThrow(/permission denied/);
      });
    }
  });
});
