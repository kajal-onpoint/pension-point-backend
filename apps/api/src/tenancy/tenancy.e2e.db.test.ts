/**
 * HTTP-level tenancy and audit viewer tests (PP-0-1, PP-0-4): the real AppModule, real
 * Postgres, requests distinguished only by Host header.
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NextFunction, Request, Response } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { AuditService } from "../audit/audit.service";
import { AuthGuard } from "../auth/auth.guard";
import { APP_URL, HAS_DB, ensureTenants, type Fixture } from "../test-support/db";
import { TenantDb } from "./tenant-db.service";

describe.skipIf(!HAS_DB)("tenancy over HTTP", () => {
  let app: INestApplication;
  let fx: Fixture;
  const tag = `http-${Date.now()}`;

  beforeAll(async () => {
    fx = await ensureTenants();
    process.env.APP_DATABASE_URL = APP_URL;
    process.env.TENANT_BASE_DOMAINS = "pensionpoint.in,localhost";
    // This suite tests tenancy and the audit viewer, not login: swap the real AuthGuard for a
    // stand-in that trusts a test header (auth itself is covered in auth/auth.e2e.db.test.ts).
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    // A test header becomes req.principal.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const h = req.headers["x-test-principal"];
      if (typeof h === "string") req.principal = JSON.parse(h);
      next();
    });
    app.setGlobalPrefix("api/v1");
    await app.init();

    const db = app.get(TenantDb);
    const audit = app.get(AuditService);
    await db.runInTenant(fx.tmc, () =>
      audit.record({ action: "test.http", entityType: "probe", entityId: tag }),
    );
    await db.runInTenant(fx.kmc, () =>
      audit.record({ action: "test.http", entityType: "probe", entityId: tag }),
    );
    await db.runInTenant(fx.kmc, () =>
      audit.record({ action: "test.http_other", entityType: "probe", entityId: `${tag}-2` }),
    );
  });
  afterAll(async () => {
    await app?.close();
  });

  const auditor = (tenantId: string, permissions = ["audit.view"]): string =>
    JSON.stringify({ userId: "00000000-0000-7000-8000-000000000001", tenantId, permissions });

  it("health needs no tenant", async () => {
    await request(app.getHttpServer()).get("/api/v1/health").set("Host", "localhost").expect(200);
  });

  it("resolves the tenant from the subdomain, a custom domain, or the mobile header", async () => {
    const http = request(app.getHttpServer());
    expect(
      (await http.get("/api/v1/tenant").set("Host", "tmc.pensionpoint.in").expect(200)).body.code,
    ).toBe("TMC");
    expect(
      (await http.get("/api/v1/tenant").set("Host", "kmc.localhost:3000").expect(200)).body.code,
    ).toBe("KMC");
    expect(
      (await http.get("/api/v1/tenant").set("Host", "pension.thane-test.example").expect(200)).body
        .code,
    ).toBe("TMC");
    expect(
      (
        await http
          .get("/api/v1/tenant")
          .set("Host", "api.pensionpoint.in")
          .set("X-Tenant-Code", "kmc")
          .expect(200)
      ).body.code,
    ).toBe("KMC");
  });

  it("unknown host is 404, suspended tenant is 403, conflicting header is 400", async () => {
    const http = request(app.getHttpServer());
    const nf = await http.get("/api/v1/tenant").set("Host", "nope.pensionpoint.in").expect(404);
    expect(nf.body).toMatchObject({ code: "tenant.not_found", message: "errors.tenant.not_found" });
    await http.get("/api/v1/tenant").set("Host", "admin.pensionpoint.in").expect(404);
    await http.get("/api/v1/tenant").set("Host", "zzt.pensionpoint.in").expect(403);
    await http
      .get("/api/v1/tenant")
      .set("Host", "tmc.pensionpoint.in")
      .set("X-Tenant-Code", "KMC")
      .expect(400);
  });

  it("the audit viewer is closed without a principal or permission", async () => {
    const http = request(app.getHttpServer());
    await http.get("/api/v1/audit-events").set("Host", "tmc.pensionpoint.in").expect(401);
    await http
      .get("/api/v1/audit-events")
      .set("Host", "tmc.pensionpoint.in")
      .set("x-test-principal", auditor(fx.tmc, ["case.view.all"]))
      .expect(403);
    // A KMC session presented on the TMC host is refused.
    await http
      .get("/api/v1/audit-events")
      .set("Host", "tmc.pensionpoint.in")
      .set("x-test-principal", auditor(fx.kmc))
      .expect(403);
  });

  it("TMC's auditor sees only TMC events; KMC's only KMC's", async () => {
    const http = request(app.getHttpServer());
    const tmc = await http
      .get(`/api/v1/audit-events?entityType=probe&entityId=${tag}`)
      .set("Host", "tmc.pensionpoint.in")
      .set("x-test-principal", auditor(fx.tmc))
      .expect(200);
    expect(tmc.body.items).toHaveLength(1);

    const kmc = await http
      .get("/api/v1/audit-events?entityType=probe")
      .set("Host", "kmc.pensionpoint.in")
      .set("x-test-principal", auditor(fx.kmc))
      .expect(200);
    const ids = kmc.body.items.map((i: { entityId: string }) => i.entityId);
    expect(ids).toEqual(expect.arrayContaining([tag, `${tag}-2`]));
    expect(tmc.body.items[0].id).not.toBeOneOf(kmc.body.items.map((i: { id: string }) => i.id));
  });

  it("filters, pages with a cursor, and validates the query", async () => {
    const http = request(app.getHttpServer());
    const host = "kmc.pensionpoint.in";
    const p = auditor(fx.kmc);
    const first = await http
      .get("/api/v1/audit-events?entityType=probe&limit=1")
      .set("Host", host)
      .set("x-test-principal", p)
      .expect(200);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await http
      .get(`/api/v1/audit-events?entityType=probe&limit=1&cursor=${first.body.nextCursor}`)
      .set("Host", host)
      .set("x-test-principal", p)
      .expect(200);
    expect(second.body.items[0].id < first.body.items[0].id).toBe(true);

    const byAction = await http
      .get("/api/v1/audit-events?action=test.http_other")
      .set("Host", host)
      .set("x-test-principal", p)
      .expect(200);
    expect(
      byAction.body.items.every((i: { action: string }) => i.action === "test.http_other"),
    ).toBe(true);

    const bad = await http
      .get("/api/v1/audit-events?tenantId=x")
      .set("Host", host)
      .set("x-test-principal", p)
      .expect(400);
    expect(bad.body.code).toBe("validation.failed");
  });

  it("request transactions really carry the tenant: a raw pool without context sees nothing", async () => {
    const pool = new pg.Pool({ connectionString: APP_URL, max: 1 });
    try {
      const r = await pool.query("SELECT count(*)::int AS n FROM audit_events");
      expect(r.rows[0].n).toBe(0);
    } finally {
      await pool.end();
    }
  });
});
