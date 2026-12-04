/**
 * Isolation test (docs/13 §3.2): TMC data is invisible and unwritable from KMC context and
 * from no context, at the SQL level and through TenantDb. Plus append-only audit guarantees.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditService } from "../audit/audit.service";
import { PlatformAuditService } from "../audit/platform-audit.service";
import {
  APP_URL,
  HAS_DB,
  OWNER_URL,
  asApp,
  ensureTenants,
  errorOf,
  type Fixture,
} from "../test-support/db";
import { TenantDb } from "./tenant-db.service";

const INSERT = `INSERT INTO audit_events (tenant_id, actor_type, action, entity_type, entity_id)
                VALUES ($1, 'SYSTEM', 'test.isolation', 'test_entity', $2) RETURNING id`;

describe.skipIf(!HAS_DB)("tenant isolation", () => {
  let fx: Fixture;
  let pool: pg.Pool;
  let db: TenantDb;
  let audit: AuditService;
  const marker = `m-${Date.now()}`;

  beforeAll(async () => {
    fx = await ensureTenants();
    pool = new pg.Pool({ connectionString: APP_URL, max: 4 });
    db = new TenantDb(pool);
    audit = new AuditService(db);
    // A committed TMC row that every assertion below tries to reach from elsewhere.
    await db.runInTenant(fx.tmc, () =>
      audit.record({
        action: "test.isolation",
        entityType: "test_entity",
        entityId: marker,
        after: { n: 1 },
      }),
    );
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("TMC context sees its own row", async () => {
    const n = await asApp(
      fx.tmc,
      async (c) =>
        (await c.query("SELECT 1 FROM audit_events WHERE entity_id = $1", [marker])).rowCount,
    );
    expect(n).toBe(1);
  });

  it("KMC context sees zero TMC rows, even when asking for TMC's tenant_id", async () => {
    await asApp(fx.kmc, async (c) => {
      const all = await c.query("SELECT 1 FROM audit_events WHERE entity_id = $1", [marker]);
      expect(all.rowCount).toBe(0);
      const explicit = await c.query("SELECT 1 FROM audit_events WHERE tenant_id = $1", [fx.tmc]);
      expect(explicit.rowCount).toBe(0);
    });
  });

  it("no tenant context sees nothing (fail closed)", async () => {
    await asApp(null, async (c) => {
      const r = await c.query("SELECT count(*)::int AS n FROM audit_events");
      expect(r.rows[0].n).toBe(0);
    });
  });

  it("KMC context cannot write a row for TMC (WITH CHECK)", async () => {
    await asApp(fx.kmc, async (c) => {
      expect(await errorOf(c, INSERT, [fx.tmc, "forged"])).toMatch(/row-level security/);
      expect(await errorOf(c, INSERT, [fx.kmc, "own"])).toBeNull();
    });
  });

  it("a SET LOCAL tenant does not leak to the next transaction on the same connection", async () => {
    const c = new pg.Client({ connectionString: APP_URL });
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [fx.tmc]);
      await c.query("COMMIT");
      const r = await c.query("SELECT count(*)::int AS n FROM audit_events");
      expect(r.rows[0].n).toBe(0);
    } finally {
      await c.end();
    }
  });

  it("TenantDb refuses to run without context and scopes each run to its tenant", async () => {
    await expect(db.query("SELECT 1")).rejects.toThrow();
    const seenFromKmc = await db.runInTenant(fx.kmc, () =>
      db.query("SELECT 1 FROM audit_events WHERE entity_id = $1", [marker]),
    );
    expect(seenFromKmc).toHaveLength(0);
    await expect(
      db.runInTenant(fx.kmc, () => db.runInTenant(fx.tmc, async () => 1)),
    ).rejects.toThrow(/different tenant/);
  });

  it("a failed unit of work rolls back its audit row; a detached audit row survives", async () => {
    const tag = `rb-${Date.now()}`;
    await expect(
      db.runInTenant(fx.tmc, async () => {
        await audit.record({
          action: "test.rolled_back",
          entityType: "test_entity",
          entityId: tag,
        });
        await audit.recordDetached({
          action: "test.detached",
          entityType: "test_entity",
          entityId: tag,
        });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const rows = await asApp(
      fx.tmc,
      async (c) =>
        (await c.query("SELECT action FROM audit_events WHERE entity_id = $1", [tag])).rows,
    );
    expect(rows).toEqual([{ action: "test.detached" }]);
  });

  it("audit_events is append-only for the runtime role and for the owner", async () => {
    await asApp(fx.tmc, async (c) => {
      expect(await errorOf(c, "UPDATE audit_events SET reason = 'x'")).toMatch(/permission denied/);
      expect(await errorOf(c, "DELETE FROM audit_events")).toMatch(/permission denied/);
      expect(await errorOf(c, "TRUNCATE audit_events")).toMatch(/permission denied/);
    });
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [fx.tmc]);
      // The owner can see the row (it is subject to FORCE RLS like everyone) but cannot change it.
      expect(await errorOf(owner, "UPDATE audit_events SET reason = 'x'")).toMatch(/append-only/);
      expect(await errorOf(owner, "DELETE FROM audit_events")).toMatch(/append-only/);
      expect(await errorOf(owner, "TRUNCATE audit_events")).toMatch(/append-only/);
      await owner.query("ROLLBACK");
    } finally {
      await owner.end();
    }
  });

  it("platform audit is writable only through its function and not readable by the runtime role", async () => {
    const platform = new PlatformAuditService(pool);
    const id = await platform.record(
      {
        action: "platform.tenant_viewed",
        entityType: "tenant",
        entityId: fx.tmc,
        ownerTenantId: fx.tmc,
      },
      { ip: "10.0.0.1" },
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await asApp(null, async (c) => {
      expect(await errorOf(c, "SELECT * FROM platform_audit_events")).toMatch(/permission denied/);
      expect(
        await errorOf(
          c,
          "INSERT INTO platform_audit_events (actor_type, action, entity_type) VALUES ('SYSTEM','x.y','t')",
        ),
      ).toMatch(/permission denied/);
    });
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      const r = await owner.query(
        "SELECT action, host(ip) AS ip FROM platform_audit_events WHERE id = $1",
        [id],
      );
      expect(r.rows).toEqual([{ action: "platform.tenant_viewed", ip: "10.0.0.1" }]);
      await owner.query("BEGIN");
      expect(await errorOf(owner, "UPDATE platform_audit_events SET reason = 'x'")).toMatch(
        /append-only/,
      );
      expect(await errorOf(owner, "DELETE FROM platform_audit_events")).toMatch(/append-only/);
      await owner.query("ROLLBACK");
    } finally {
      await owner.end();
    }
  });

  it("audit writes redact secrets and mask bank accounts", async () => {
    const tag = `pii-${Date.now()}`;
    await db.runInTenant(fx.tmc, () =>
      audit.record({
        action: "test.pii",
        entityType: "test_entity",
        entityId: tag,
        after: {
          password: "hunter2",
          bank_account_no: "123456789012",
          aadhaar_last4: "1234",
          name: "A",
        },
      }),
    );
    const r = await asApp(
      fx.tmc,
      async (c) =>
        (await c.query("SELECT after FROM audit_events WHERE entity_id = $1", [tag])).rows[0].after,
    );
    expect(r).toEqual({
      password: "[REDACTED]",
      bank_account_no: "••9012",
      aadhaar_last4: "1234",
      name: "A",
    });
  });
});
