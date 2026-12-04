/**
 * GR configuration over HTTP (story 1.7, brief Part 3 §3.1): state GR adoption with the tenant's
 * own date, tenant-recorded GRs with rule changes, maker-checker, amendments, the rules-in-force
 * view, tenant isolation and audit. Runs on a fresh synthetic tenant on the real baseline, so it
 * never changes the seeded TMC/KMC demo state.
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
import { APP_URL, HAS_DB, OWNER_URL, ensureTenants, type Fixture } from "../test-support/db";

const MAKER = "00000000-0000-7000-8000-00000000b001";
const CHECKER = "00000000-0000-7000-8000-00000000b002";
const CLERK = "00000000-0000-7000-8000-00000000b003";

function principal(userId: string, tenantId: string, permissions: readonly PermissionCode[]) {
  return {
    userId,
    tenantId,
    sessionId: "00000000-0000-7000-8000-0000000000fe",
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

interface Entry {
  source: string;
  id: string;
  grNo: string;
  state: string;
  pendingAdoption: { id: string; version: number } | null;
  tenantGr: { version: number; status: string } | null;
}
interface InForce {
  ruleKey: string;
  value: unknown;
  source: string;
  gr: { kind: string; grNo: string } | null;
}

describe.skipIf(!HAS_DB)("GR configuration API", () => {
  let app: INestApplication;
  let fx: Fixture;
  let tenantId: string;
  const code = `G${Date.now().toString(36).toUpperCase().slice(-7)}`;
  const DR60 = "[GR no. to confirm] DR 60% from 1 Jan 2026";

  const as = (
    userId: string,
    perms: readonly PermissionCode[],
    t = () => tenantId,
    c = () => code,
  ) => ({
    "x-tenant-code": c(),
    "x-test-principal": JSON.stringify(principal(userId, t(), perms)),
  });
  const maker = () => as(MAKER, BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN);
  const checker = () => as(CHECKER, BUILTIN_ROLE_TEMPLATES.ACCOUNTS);
  const clerk = () => as(CLERK, BUILTIN_ROLE_TEMPLATES.CLERK);
  const otherTenant = () =>
    as(
      CHECKER,
      BUILTIN_ROLE_TEMPLATES.ACCOUNTS,
      () => fx.kmc,
      () => "KMC",
    );
  const http = () => request(app.getHttpServer());
  const register = async () =>
    (await http().get("/api/v1/rules/government-resolutions").set(maker()).expect(200))
      .body as Entry[];
  const inForce = async (date: string) =>
    (await http().get(`/api/v1/rules/in-force?date=${date}`).set(maker()).expect(200))
      .body as InForce[];
  const dr = async (date: string) => (await inForce(date)).find((r) => r.ruleKey === "dr_rate");

  beforeAll(async () => {
    fx = await ensureTenants();
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      const r = await owner.query<{ id: string }>(
        `INSERT INTO tenants (code, name_en, name_mr, type, status, baseline_id)
         VALUES ($1, 'GR Test Body (synthetic)', 'GR Test Body', 'MUNICIPAL_CORPORATION', 'LIVE',
                 (SELECT id FROM baselines LIMIT 1)) RETURNING id`,
        [code],
      );
      tenantId = r.rows[0]!.id;
    } finally {
      await owner.end();
    }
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
  });
  afterAll(async () => {
    await app?.close();
  });

  it("lists the catalogue of configurable rules, with option choices", async () => {
    const cat = (await http().get("/api/v1/rules/catalogue").set(maker()).expect(200)).body as {
      key: string;
      options: { code: string }[] | null;
    }[];
    const gb = cat.find((c) => c.key === "gratuity_emoluments_basis");
    expect(gb?.options?.map((o) => o.code)).toContain("BASIC_PLUS_DA");
    expect(cat.some((c) => c.key === "notional_increment_rule")).toBe(true);
    await http().get("/api/v1/rules/catalogue").set(clerk()).expect(403);
  });

  it("a new tenant has adopted nothing, so GR-linked rules are not in force yet", async () => {
    const grs = await register();
    const dr60 = grs.find((g) => g.grNo === DR60);
    expect(dr60?.state).toBe("NOT_ADOPTED");
    expect(grs.find((g) => g.grNo.includes("Rs 20 lakh"))?.state).toBe("NOT_STAGED");
    expect(await dr("2026-05-01")).toBeUndefined();
    // statutory base rules (no GR) are always in force
    expect((await inForce("2026-05-01")).find((r) => r.ruleKey === "pension_rate")?.gr?.kind).toBe(
      "BASE",
    );
  });

  it("adopts a state GR from the tenant's own date after a second user approves", async () => {
    const gr = (await register()).find((g) => g.grNo === DR60)!;
    const impact = await http()
      .get(`/api/v1/rules/government-resolutions/${gr.id}/impact?effectiveFrom=2026-04-01`)
      .set(maker())
      .expect(200);
    expect(impact.body).toContainEqual(
      expect.objectContaining({ ruleKey: "dr_rate", from: "2026-04-01", before: null, after: 0.6 }),
    );

    await http()
      .post("/api/v1/rules/adoptions")
      .set(maker())
      .send({ governmentResolutionId: gr.id, decision: "DECLINED" })
      .expect(400); // a decline needs a reason
    await http()
      .post("/api/v1/rules/adoptions")
      .set(clerk())
      .send({ governmentResolutionId: gr.id, decision: "ADOPTED" })
      .expect(403);
    const { body } = await http()
      .post("/api/v1/rules/adoptions")
      .set(maker())
      .send({
        governmentResolutionId: gr.id,
        decision: "ADOPTED",
        effectiveFrom: "2026-04-01",
        resolutionRef: "GB/SYN/1",
      })
      .expect(201);
    await http()
      .post("/api/v1/rules/adoptions")
      .set(maker())
      .send({ governmentResolutionId: gr.id, decision: "ADOPTED" })
      .expect(409); // one pending proposal per GR
    expect((await register()).find((g) => g.id === gr.id)?.state).toBe("PENDING_APPROVAL");
    expect(await dr("2026-05-01")).toBeUndefined(); // not in force until approved

    await http()
      .post(`/api/v1/rules/adoptions/${body.id}/approve`)
      .set(as(MAKER, [...BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN, "rules.activate"]))
      .send({ version: 1 })
      .expect(403); // the maker cannot approve their own proposal
    await http()
      .post(`/api/v1/rules/adoptions/${body.id}/approve`)
      .set(checker())
      .send({ version: 1 })
      .expect(204);

    expect((await dr("2026-05-01"))?.value).toBe(0.6);
    expect((await dr("2026-05-01"))?.gr).toMatchObject({ kind: "STATE", grNo: DR60 });
    expect(await dr("2026-03-01")).toBeUndefined(); // the tenant's date, not the state's
  });

  let tgrId: string;
  const local = {
    kind: "LOCAL_RESOLUTION",
    grNo: "GB-SYN-2026-14",
    grDate: "2026-06-15",
    subjectEn: "DR at 62% from 1 July 2026 (synthetic)",
    grType: "DR",
    payCommission: "7PC",
    effectiveFrom: "2026-07-01",
    ruleChanges: [{ ruleKey: "dr_rate", value: 0.62 }],
  };

  it("records a GR of the tenant's own and refuses unknown rules or bad values", async () => {
    await http()
      .post("/api/v1/rules/tenant-grs")
      .set(maker())
      .send({ ...local, ruleChanges: [{ ruleKey: "no_such_rule", value: 1 }] })
      .expect(400);
    await http()
      .post("/api/v1/rules/tenant-grs")
      .set(maker())
      .send({
        ...local,
        ruleChanges: [{ ruleKey: "gratuity_emoluments_basis", value: "BASIC_PLUS_HRA" }],
      })
      .expect(400);
    const r = await http().post("/api/v1/rules/tenant-grs").set(maker()).send(local).expect(201);
    tgrId = r.body.id;
    await http().get(`/api/v1/rules/tenant-grs/${tgrId}`).set(otherTenant()).expect(404);
  });

  it("applies the tenant GR by date after maker-checker, with a reason on rejection", async () => {
    await http()
      .post(`/api/v1/rules/tenant-grs/${tgrId}/submit`)
      .set(maker())
      .send({ version: 1 })
      .expect(204);
    await http()
      .post(`/api/v1/rules/tenant-grs/${tgrId}/reject`)
      .set(checker())
      .send({ version: 2 })
      .expect(400); // reason required
    await http()
      .post(`/api/v1/rules/tenant-grs/${tgrId}/approve`)
      .set(as(MAKER, [...BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN, "rules.activate"]))
      .send({ version: 2 })
      .expect(403);
    await http()
      .post(`/api/v1/rules/tenant-grs/${tgrId}/approve`)
      .set(checker())
      .send({ version: 2 })
      .expect(204);
    expect((await dr("2026-05-01"))?.value).toBe(0.6);
    const aug = await dr("2026-08-01");
    expect(aug?.value).toBe(0.62);
    expect(aug?.gr).toMatchObject({ kind: "TENANT", grNo: "GB-SYN-2026-14" });
  });

  it("an approved GR is changed only through an amendment, which supersedes it", async () => {
    await http().put(`/api/v1/rules/tenant-grs/${tgrId}`).set(maker()).send(local).expect(409);
    const a = await http()
      .post(`/api/v1/rules/tenant-grs/${tgrId}/amend`)
      .set(maker())
      .send({
        ...local,
        grNo: "GB-SYN-2026-14 (corrigendum)",
        ruleChanges: [{ ruleKey: "dr_rate", value: 0.63 }],
      })
      .expect(201);
    await http()
      .post(`/api/v1/rules/tenant-grs/${a.body.id}/submit`)
      .set(maker())
      .send({ version: 1 })
      .expect(204);
    await http()
      .post(`/api/v1/rules/tenant-grs/${a.body.id}/approve`)
      .set(checker())
      .send({ version: 2 })
      .expect(204);
    expect((await dr("2026-08-01"))?.value).toBe(0.63);
    const grs = await register();
    expect(grs.find((g) => g.id === tgrId)?.state).toBe("SUPERSEDED");
    expect(grs.find((g) => g.id === a.body.id)?.state).toBe("ACTIVE");
  });

  it("records every step in the audit trail", async () => {
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const { rows } = await owner.query<{ action: string }>(
        `SELECT action FROM audit_events WHERE tenant_id = $1 AND action LIKE 'rules.%'`,
        [tenantId],
      );
      const actions = rows.map((r) => r.action);
      for (const a of [
        "rules.gr_adoption_proposed",
        "rules.gr_adoption_approved",
        "rules.tenant_gr_created",
        "rules.tenant_gr_submitted",
        "rules.tenant_gr_approved",
        "rules.tenant_gr_amended",
      ])
        expect(actions).toContain(a);
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }
  });
});
