/**
 * Tenant admin configuration over HTTP (stories 1.1-1.3): permissions, tenant isolation,
 * optimistic locking, audit, number-series maker-checker and safe increment. Real AppModule and
 * Postgres; the principal comes from a test header (login is covered in auth.e2e.db.test.ts).
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { BUILTIN_ROLE_TEMPLATES, resolveAccess, type PermissionCode } from "@pp/shared";
import type { NextFunction, Request, Response } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { AuthGuard } from "../auth/auth.guard";
import { TenantDb } from "../tenancy/tenant-db.service";
import { APP_URL, HAS_DB, OWNER_URL, ensureTenants, type Fixture } from "../test-support/db";
import { ConfigService } from "./config.service";

const ADMIN = "00000000-0000-7000-8000-00000000a001";
const CHECKER = "00000000-0000-7000-8000-00000000a002";
const CLERK = "00000000-0000-7000-8000-00000000a003";

function principal(userId: string, tenantId: string, permissions: readonly PermissionCode[]) {
  return {
    userId,
    tenantId,
    sessionId: "00000000-0000-7000-8000-0000000000ff",
    username: "synthetic",
    postingIds: [],
    mfaVerified: true,
    mustChangePassword: false,
    permissions: [...permissions],
    access: resolveAccess({
      postings: [
        {
          postingId: `00000000-0000-7000-8000-${userId.slice(-12)}`,
          designationId: null,
          scopeType: "ALL",
          scopeIds: [],
          fromDate: "2020-01-01",
          toDate: null,
          roleCodes: [],
          permissions: [...permissions],
        },
      ],
      today: "2026-12-01",
    }),
  };
}

describe.skipIf(!HAS_DB)("tenant admin configuration API", () => {
  let app: INestApplication;
  let fx: Fixture;
  const tag = Date.now().toString(36).toUpperCase();
  const docType = `T${tag}`;
  let seriesId: string;

  const as = (userId: string, perms: readonly PermissionCode[], tenantId = fx.tmc) => ({
    "x-tenant-code": tenantId === fx.tmc ? "TMC" : "KMC",
    "x-test-principal": JSON.stringify(principal(userId, tenantId, perms)),
  });
  const admin = () => as(ADMIN, BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN);
  const checker = () => as(CHECKER, BUILTIN_ROLE_TEMPLATES.ACCOUNTS);
  const clerk = () => as(CLERK, BUILTIN_ROLE_TEMPLATES.CLERK);
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    fx = await ensureTenants();
    process.env.APP_DATABASE_URL = APP_URL;
    process.env.TENANT_BASE_DOMAINS = "pensionpoint.in,localhost";
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      const h = req.headers["x-test-principal"];
      if (typeof h === "string") req.principal = JSON.parse(h);
      next();
    });
    app.setGlobalPrefix("api/v1");
    await app.init();

    // Fixture rows the suite owns, so it never edits seeded series or masters.
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [fx.tmc]);
      await owner.query(
        `INSERT INTO tenant_profile (tenant_id, payment_route, bill_template, payment_file_format)
         VALUES ($1, 'OWN_FUND_BANK', 'CONSOLIDATED_PENSION_BILL', 'CSV_GENERIC')
         ON CONFLICT (tenant_id) DO NOTHING`,
        [fx.tmc],
      );
      const r = await owner.query<{ id: string }>(
        `INSERT INTO number_series (tenant_id, doc_type, pattern, reset_policy)
         VALUES ($1, $2, 'TST/{FY}/{SEQ:3}', 'FINANCIAL_YEAR') RETURNING id`,
        [fx.tmc, docType],
      );
      seriesId = r.rows[0]!.id;
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
  });
  afterAll(async () => {
    await app?.close();
  });

  it("needs config permissions: a clerk can neither read nor edit", async () => {
    await http().get("/api/v1/config/departments").set(clerk()).expect(403);
    await http()
      .post("/api/v1/config/departments")
      .set(clerk())
      .send({ code: `D${tag}`, nameEn: "Synthetic Dept" })
      .expect(403);
  });

  it("creates and edits a department with optimistic locking, isolated per tenant", async () => {
    const code = `D${tag}`;
    const created = await http()
      .post("/api/v1/config/departments")
      .set(admin())
      .send({ code, nameEn: "Synthetic Department", nameMr: "कृत्रिम विभाग" })
      .expect(201);
    const id = created.body.id as string;

    await http()
      .post("/api/v1/config/departments")
      .set(admin())
      .send({ code, nameEn: "Duplicate" })
      .expect(409);

    const list = await http().get("/api/v1/config/departments").set(admin()).expect(200);
    const row = (list.body as { id: string; version: number; code: string }[]).find(
      (d) => d.id === id,
    );
    expect(row?.code).toBe(code);

    await http()
      .put(`/api/v1/config/departments/${id}`)
      .set(admin())
      .send({ code, nameEn: "Renamed Department", active: false, version: row!.version })
      .expect(204);
    // Same version again is stale.
    await http()
      .put(`/api/v1/config/departments/${id}`)
      .set(admin())
      .send({ code, nameEn: "Stale", active: true, version: row!.version })
      .expect(409);

    // KMC cannot see or edit TMC's department.
    const kmc = as(ADMIN, BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN, fx.kmc);
    const other = await http().get("/api/v1/config/departments").set(kmc).expect(200);
    expect((other.body as { id: string }[]).some((d) => d.id === id)).toBe(false);
    await http()
      .put(`/api/v1/config/departments/${id}`)
      .set(kmc)
      .send({ code, nameEn: "Hijack", active: true, version: row!.version + 1 })
      .expect(404);

    const audit = await http()
      .get(`/api/v1/audit-events?entityType=department&entityId=${id}`)
      .set(as(ADMIN, ["audit.view"]))
      .expect(200);
    const actions = JSON.stringify(audit.body);
    expect(actions).toContain("config.department_created");
    expect(actions).toContain("config.department_updated");
  });

  it("rejects an unsafe number-series pattern and enforces maker-checker", async () => {
    const list = await http().get("/api/v1/config/number-series").set(admin()).expect(200);
    const s = (list.body as { id: string; version: number; nextPreview: string }[]).find(
      (x) => x.id === seriesId,
    )!;
    expect(s.nextPreview).toMatch(/^TST\/\d{4}-\d{2}\/001$/);

    // No {SEQ}: could issue the same number twice.
    const bad = await http()
      .post(`/api/v1/config/number-series/${seriesId}/propose`)
      .set(admin())
      .send({
        pattern: "TST/{FY}",
        resetPolicy: "FINANCIAL_YEAR",
        version: s.version,
        reason: "Synthetic test",
      })
      .expect(400);
    expect(JSON.stringify(bad.body)).toContain("config.numberSeries.missingSeq");

    // Yearly reset without a year in the pattern.
    await http()
      .post(`/api/v1/config/number-series/${seriesId}/propose`)
      .set(admin())
      .send({
        pattern: "TST/{SEQ:4}",
        resetPolicy: "YEARLY",
        version: s.version,
        reason: "Synthetic test",
      })
      .expect(400);

    await http()
      .post(`/api/v1/config/number-series/${seriesId}/propose`)
      .set(admin())
      .send({
        pattern: "TST/{YYYY}/{SEQ:4}",
        resetPolicy: "YEARLY",
        version: s.version,
        reason: "Synthetic test",
      })
      .expect(204);

    // A reason is required in the API, not only the UI.
    await http()
      .post(`/api/v1/config/number-series/${seriesId}/propose`)
      .set(admin())
      .send({ pattern: "TST/{YYYY}/{SEQ:5}", resetPolicy: "YEARLY", version: s.version + 1 })
      .expect(400);

    // The tenant admin lacks publish; a publisher who is also the maker is refused too.
    await http()
      .post(`/api/v1/config/number-series/${seriesId}/approve`)
      .set(admin())
      .send({ version: s.version + 1 })
      .expect(403);
    const makerChecker = as(ADMIN, [
      ...BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN,
      "config.number_series.publish",
    ]);
    await http()
      .post(`/api/v1/config/number-series/${seriesId}/approve`)
      .set(makerChecker)
      .send({ version: s.version + 1 })
      .expect(403);

    await http()
      .post(`/api/v1/config/number-series/${seriesId}/approve`)
      .set(checker())
      .send({ version: s.version + 1 })
      .expect(204);
    const after = await http().get("/api/v1/config/number-series").set(admin()).expect(200);
    const s2 = (after.body as { id: string; pattern: string; pending: unknown }[]).find(
      (x) => x.id === seriesId,
    )!;
    expect(s2.pattern).toBe("TST/{YYYY}/{SEQ:4}");
    expect(s2.pending).toBeNull();
  });

  it("issues numbers atomically without reuse", async () => {
    const db = app.get(TenantDb);
    const svc = app.get(ConfigService);
    const issue = () =>
      db.runInTenant(fx.tmc, () => svc.issueNumber(docType, { date: "2026-12-01" }));
    const results = await Promise.all([issue(), issue(), issue(), issue(), issue()]);
    const numbers = results.map((r) => r.number);
    expect(new Set(numbers).size).toBe(5);
    expect(numbers.sort()).toEqual([
      "TST/2026/0001",
      "TST/2026/0002",
      "TST/2026/0003",
      "TST/2026/0004",
      "TST/2026/0005",
    ]);
    // A new year starts again at 1 because the pattern shows the year.
    const next = await db.runInTenant(fx.tmc, () =>
      svc.issueNumber(docType, { date: "2027-01-02" }),
    );
    expect(next.number).toBe("TST/2027/0001");
  });

  it("updates cycle settings only with a reason and a valid cut-off", async () => {
    const cur = await http().get("/api/v1/config/cycle-settings").set(admin());
    if (cur.status === 404) return; // fixture tenant without seed
    const c = cur.body as Record<string, unknown> & { version: number; openDay: number };
    const { version, ...rest } = c;
    await http()
      .put("/api/v1/config/cycle-settings")
      .set(admin())
      .send({ ...rest, version })
      .expect(400);
    await http()
      .put("/api/v1/config/cycle-settings")
      .set(admin())
      .send({ ...rest, openDay: 20, cutoffDay: 10, version, reason: "Synthetic test" })
      .expect(400);
    await http()
      .put("/api/v1/config/cycle-settings")
      .set(admin())
      .send({ ...rest, version, reason: "Synthetic round trip" })
      .expect(204);
  });

  it("round-trips the profile and branding through the API", async () => {
    const p = await http().get("/api/v1/config/profile").set(admin()).expect(200);
    const body = p.body as {
      productNameEn: string | null;
      productNameMr: string | null;
      fyStartMonth: number;
      details: Record<string, unknown>;
      version: number;
      branding: Record<string, string>;
      brandingVersion: number;
    };
    await http()
      .put("/api/v1/config/profile")
      .set(admin())
      .send({
        productNameEn: body.productNameEn ?? "TMC – Pension Point",
        productNameMr: body.productNameMr,
        fyStartMonth: body.fyStartMonth,
        details: body.details,
        version: body.version,
      })
      .expect(204);
    const { primary, secondary, accent, accent2, background } = body.branding;
    await http()
      .put("/api/v1/config/branding")
      .set(admin())
      .send({
        colours: { primary, secondary, accent, accent2, background },
        version: body.brandingVersion,
      })
      .expect(400); // reason required
    const ok = await http()
      .put("/api/v1/config/branding")
      .set(admin())
      .send({
        colours: { primary, secondary, accent, accent2, background },
        version: body.brandingVersion,
        reason: "Synthetic round trip",
      })
      .expect(200);
    expect(ok.body.version).toBe(body.brandingVersion + 1);
  });

  it("lists users with postings and disables / re-enables one with a reason", async () => {
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    let userId: string;
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [fx.tmc]);
      const u = await owner.query<{ id: string }>(
        `INSERT INTO users (tenant_id, username, name, password_hash, status)
         VALUES ($1, $2, 'Synthetic Staff', 'x', 'ACTIVE') RETURNING id`,
        [fx.tmc, `syn.${tag.toLowerCase()}`],
      );
      userId = u.rows[0]!.id;
      await owner.query(
        `INSERT INTO postings (tenant_id, user_id, scope_type, from_date) VALUES ($1, $2, 'ALL', '2026-01-01')`,
        [fx.tmc, userId],
      );
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
    const list = await http().get("/api/v1/users").set(admin()).expect(200);
    const me = (list.body as { id: string; status: string; postings: unknown[] }[]).find(
      (x) => x.id === userId,
    );
    expect(me?.status).toBe("ACTIVE");
    expect(me?.postings).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain("password");

    await http().get("/api/v1/users").set(clerk()).expect(403);
    await http().post(`/api/v1/users/${userId}/deactivate`).set(admin()).send({}).expect(400);
    await http()
      .post(`/api/v1/users/${userId}/deactivate`)
      .set(admin())
      .send({ reason: "Synthetic transfer out" })
      .expect(204);
    await http()
      .post(`/api/v1/users/${userId}/reactivate`)
      .set(admin())
      .send({ reason: "Synthetic transfer back" })
      .expect(204);
    await http()
      .post(`/api/v1/users/${ADMIN}/deactivate`)
      .set(admin())
      .send({ reason: "Cannot disable myself" })
      .expect(400);
  });
});
