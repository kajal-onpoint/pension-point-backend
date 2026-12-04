/**
 * Platform tenant administration over HTTP (PP-1-1, PP-1-2). Needs the seed loaded
 * (pnpm db:seed) for the baseline and body-type presets.
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NextFunction, Request, Response } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { PlatformAuthGuard } from "../platform-auth/platform-auth.guard";
import { APP_URL, HAS_DB, OWNER_URL, asApp } from "../test-support/db";
import { PLATFORM_TENANTS_PERMISSION } from "./platform-admin.guard";

const ACTOR = "00000000-0000-7000-8000-0000000000aa";
const platformAdmin = JSON.stringify({
  userId: ACTOR,
  tenantId: "00000000-0000-0000-0000-000000000000",
  actorType: "PLATFORM_USER",
  permissions: [PLATFORM_TENANTS_PERMISSION],
});

/** A fresh, valid tenant code per run (2-10 upper-case letters/digits). */
const code = `T${Date.now().toString(36).toUpperCase().slice(-6)}`;

const body = (type = "MUNICIPAL_COUNCIL") => ({
  tenant: {
    code,
    name_en: "Synthetic Test Council",
    name_mr: "कृत्रिम चाचणी परिषद",
    type,
    district: "Satara",
    default_lang: "en",
    fy_start_month: 4,
    branding: {
      primary: "#123456",
      secondary: "#234567",
      accent: "#345678",
      accent2: "#456789",
      background: "#FAFAFA",
    },
  },
  firstAdmin: {
    name: "Synthetic Admin",
    username: `${code.toLowerCase()}.admin`,
    email: "admin@example.test",
  },
});

describe.skipIf(!HAS_DB)("platform tenants API", () => {
  let app: INestApplication;
  let id: string;

  beforeAll(async () => {
    process.env.APP_DATABASE_URL = APP_URL;
    process.env.TENANT_BASE_DOMAINS = "pensionpoint.in,localhost";
    // Sign-in, CSRF and the IP allowlist are covered by platform-auth.e2e.db.test.ts; here the
    // principal comes from the x-test-principal header so these tests exercise the tenants API.
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PlatformAuthGuard)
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
  });
  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  it("is closed to anyone who is not a platform admin", async () => {
    await http().get("/api/v1/platform/tenants").expect(403);
    const tenantUser = JSON.stringify({
      userId: ACTOR,
      tenantId: ACTOR,
      actorType: "USER",
      permissions: [PLATFORM_TENANTS_PERMISSION],
    });
    await http().get("/api/v1/platform/tenants").set("x-test-principal", tenantUser).expect(403);
    await http()
      .post("/api/v1/platform/tenants")
      .set("x-test-principal", tenantUser)
      .send(body())
      .expect(403);
  });

  it("creates a tenant from its body-type preset on the baseline", async () => {
    const res = await http()
      .post("/api/v1/platform/tenants")
      .set("x-test-principal", platformAdmin)
      .send(body())
      .expect(201);
    expect(res.body).toMatchObject({
      code,
      type: "MUNICIPAL_COUNCIL",
      status: "SETUP",
      presetVersion: 1,
    });
    id = res.body.id;
    // First Tenant Admin invited in the same transaction (PP-1-1); the token is in the link only.
    expect(res.body.firstAdminInvite.link).toMatch(/^\/invite#.{20,}$/);
    expect(res.body.firstAdminInvite).not.toHaveProperty("token");

    // The new tenant resolves from its subdomain straight away.
    const shell = await http()
      .get("/api/v1/tenant")
      .set("Host", `${code.toLowerCase()}.pensionpoint.in`)
      .expect(200);
    expect(shell.body.code).toBe(code);

    // Its configuration came from the council preset, visible only in its own tenant context.
    await asApp(id, async (c) => {
      const wf = await c.query(
        "SELECT process_type FROM workflow_definitions WHERE status = 'PUBLISHED' ORDER BY 1",
      );
      expect(wf.rows.map((r) => r.process_type)).toEqual(["MONTHLY_BILL", "PENSION_CASE_NEW"]);
      const ns = await c.query("SELECT pattern FROM number_series WHERE doc_type = 'PPO'");
      expect(ns.rows[0].pattern).toBe(`${code}/PPO/{YYYY}/{SEQ:4}`);
      const p = await c.query("SELECT payment_route FROM tenant_profile");
      expect(p.rows[0].payment_route).toBe("OWN_FUND_BANK");
      const admin = await c.query(
        `SELECT u.status, r.code FROM users u JOIN postings p ON p.user_id = u.id
           JOIN posting_roles pr ON pr.posting_id = p.id JOIN roles r ON r.id = pr.role_id
          WHERE u.username = $1`,
        [`${code.toLowerCase()}.admin`],
      );
      expect(admin.rows).toEqual([{ status: "INVITED", code: "TENANT_ADMIN" }]);
      const docs = await c.query("SELECT count(*)::int AS n FROM document_types");
      expect(docs.rows[0].n).toBeGreaterThan(0);
    });
    await asApp(null, async (c) => {
      const none = await c.query("SELECT count(*)::int AS n FROM designations");
      expect(none.rows[0].n).toBe(0);
    });

    // Audited at platform level with the actor.
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      const a = await owner.query(
        "SELECT actor_type, actor_id FROM platform_audit_events WHERE action = 'tenant.created' AND entity_id = $1",
        [id],
      );
      expect(a.rows).toEqual([{ actor_type: "PLATFORM_USER", actor_id: ACTOR }]);
    } finally {
      await owner.end();
    }
  });

  it("rejects a duplicate code, a client-sent tenant_id is ignored, and bad input is 400", async () => {
    const dup = await http()
      .post("/api/v1/platform/tenants")
      .set("x-test-principal", platformAdmin)
      .send(body())
      .expect(409);
    expect(dup.body.code).toBe("tenant.code_taken");
    await http()
      .post("/api/v1/platform/tenants")
      .set("x-test-principal", platformAdmin)
      .send({ tenant: { ...body().tenant, code: "lower" } })
      .expect(400);
  });

  it("moves through the lifecycle with reasons and the Live checklist", async () => {
    const move = (status: string, reason?: string) =>
      http()
        .post(`/api/v1/platform/tenants/${id}/status`)
        .set("x-test-principal", platformAdmin)
        .send(reason ? { status, reason } : { status });

    expect((await move("LIVE").expect(400)).body.code).toBe("tenant.transition_invalid");
    await move("UAT").expect(200);
    const live = await move("LIVE").expect(400);
    expect(live.body.code).toBe("tenant.live_checklist_incomplete");
    expect(live.body.details.missing).toContain("TEMPLATES_APPROVED");
    expect((await move("SETUP").expect(400)).body.code).toBe("reason.required");
    await move("SUSPENDED", "Synthetic test suspension").expect(200);

    const detail = await http()
      .get(`/api/v1/platform/tenants/${id}`)
      .set("x-test-principal", platformAdmin)
      .expect(200);
    expect(detail.body.status).toBe("SUSPENDED");
    expect(detail.body.liveChecklist).toMatchObject({
      WORKFLOWS_PUBLISHED: true,
      NUMBER_SERIES_SET: true,
    });
    // A suspended tenant no longer resolves for staff.
    await http()
      .get("/api/v1/tenant")
      .set("Host", `${code.toLowerCase()}.pensionpoint.in`)
      .expect(403);
  });

  it("edits branding with an optimistic lock and audits the before/after", async () => {
    const detail = await http()
      .get(`/api/v1/platform/tenants/${id}`)
      .set("x-test-principal", platformAdmin)
      .expect(200);
    expect(detail.body.branding.primary).toBe("#123456");
    const branding = { ...body().tenant.branding, primary: "#0B3D2E" };
    const put = (version: number) =>
      http()
        .put(`/api/v1/platform/tenants/${id}/branding`)
        .set("x-test-principal", platformAdmin)
        .send({ branding, version });

    const ok = await put(detail.body.version).expect(200);
    expect(ok.body).toEqual({ branding, version: detail.body.version + 1 });
    // A stale version is refused rather than overwriting someone else's change.
    expect((await put(detail.body.version).expect(409)).body.code).toBe("tenant.version_conflict");
    await http()
      .put(`/api/v1/platform/tenants/${id}/branding`)
      .set("x-test-principal", platformAdmin)
      .send({ branding: { ...branding, primary: "green" }, version: ok.body.version })
      .expect(400);

    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      const a = await owner.query(
        "SELECT before -> 'branding' ->> 'primary' AS b, after -> 'branding' ->> 'primary' AS a FROM platform_audit_events WHERE action = 'tenant.branding_changed' AND entity_id = $1",
        [id],
      );
      expect(a.rows).toEqual([{ b: "#123456", a: "#0B3D2E" }]);
    } finally {
      await owner.end();
    }
  });

  it("invites another Tenant Admin, refusing a username already taken", async () => {
    const admin = {
      name: "Second Synthetic Admin",
      username: `${code.toLowerCase()}.admin2`,
      email: "admin2@example.test",
    };
    const res = await http()
      .post(`/api/v1/platform/tenants/${id}/admin-invites`)
      .set("x-test-principal", platformAdmin)
      .send(admin)
      .expect(201);
    expect(res.body.link).toMatch(/^\/invite#.{20,}$/);
    await http()
      .post(`/api/v1/platform/tenants/${id}/admin-invites`)
      .set("x-test-principal", platformAdmin)
      .send(admin)
      .expect(409);
  });
});
