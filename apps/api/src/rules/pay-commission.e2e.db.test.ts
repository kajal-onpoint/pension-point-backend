/**
 * Pay-commission master over HTTP: state commissions follow the tenant's GR adoption, the in-force
 * lookup by date, pay checks and fitment for the case intake, and maker-checker for a commission
 * the tenant records itself (an 8th commission needs no code change). Runs on a fresh synthetic
 * tenant so the seeded TMC/KMC demo state is untouched.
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

interface PcView {
  id: string;
  source: string;
  code: string;
  state: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  statewideFrom: string;
  gr: { id: string | null; grNo: string } | null;
  tenantRecord: { status: string; version: number } | null;
}

describe.skipIf(!HAS_DB)("Pay-commission master API", () => {
  let app: INestApplication;
  let fx: Fixture;
  let tenantId: string;
  const code = `P${Date.now().toString(36).toUpperCase().slice(-7)}`;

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
  const http = () => request(app.getHttpServer());
  const list = async () =>
    (await http().get("/api/v1/pay-commissions").set(clerk()).expect(200)).body as PcView[];
  const onDate = async (date: string) =>
    (
      (await http().get(`/api/v1/pay-commissions/in-force?date=${date}`).set(clerk()).expect(200))
        .body as { payCommission: PcView | null }
    ).payCommission;

  async function adopt(grId: string, effectiveFrom: string) {
    const p = await http()
      .post("/api/v1/rules/adoptions")
      .set(maker())
      .send({ governmentResolutionId: grId, decision: "ADOPTED", effectiveFrom })
      .expect(201);
    await http()
      .post(`/api/v1/rules/adoptions/${p.body.id}/approve`)
      .set(checker())
      .send({ version: 1 })
      .expect(204);
  }

  beforeAll(async () => {
    fx = await ensureTenants();
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      const r = await owner.query<{ id: string }>(
        `INSERT INTO tenants (code, name_en, name_mr, type, status, baseline_id)
         VALUES ($1, 'Pay Test Body (synthetic)', 'Pay Test Body', 'MUNICIPAL_CORPORATION', 'LIVE',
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

  it("lists the state commissions; GR-linked ones wait for the tenant's adoption", async () => {
    const pcs = await list();
    expect(pcs.map((p) => p.code)).toEqual(expect.arrayContaining(["4PC", "5PC", "6PC", "7PC"]));
    const four = pcs.find((p) => p.code === "4PC")!;
    expect(four.state).toBe("IN_FORCE"); // no GR: in force from its own date
    expect(four.effectiveTo).toBeNull();
    expect(pcs.find((p) => p.code === "7PC")!.state).toBe("NOT_ADOPTED");
    expect((await onDate("2020-05-01"))?.code).toBe("4PC");
    // the GR register offers the pay-commission GR for adoption
    const grs = (await http().get("/api/v1/rules/government-resolutions").set(maker()).expect(200))
      .body as { grNo: string; state: string; payCommissions: string[] }[];
    const g7 = grs.find((g) => g.payCommissions.includes("7PC"))!;
    expect(g7.state).toBe("NOT_ADOPTED");
  });

  it("puts a commission in force from the tenant's adoption date", async () => {
    const pcs = await list();
    await adopt(pcs.find((p) => p.code === "6PC")!.gr!.id!, "2006-01-01");
    await adopt(pcs.find((p) => p.code === "7PC")!.gr!.id!, "2016-07-01");
    const after = await list();
    const seven = after.find((p) => p.code === "7PC")!;
    expect(seven.state).toBe("IN_FORCE");
    expect(seven.effectiveFrom).toBe("2016-07-01");
    expect(seven.statewideFrom).toBe("2016-01-01");
    expect(after.find((p) => p.code === "6PC")!.effectiveTo).toBe("2016-06-30");
    expect((await onDate("2016-03-31"))?.code).toBe("6PC");
    expect((await onDate("2026-11-30"))?.code).toBe("7PC");
  });

  it("serves levels, checks pay and fixes pay for the case intake", async () => {
    const lv = (await http().get("/api/v1/pay-commissions/7PC/levels").set(clerk()).expect(200))
      .body as { structureType: string; levels: { code: string; cells: number[] }[] };
    expect(lv.structureType).toBe("PAY_MATRIX");
    expect(lv.levels).toHaveLength(30);
    const s14 = lv.levels.find((l) => l.code === "S-14")!;
    await http()
      .post("/api/v1/pay-commissions/7PC/check")
      .set(clerk())
      .send({ level: "S-14", basic: s14.cells[2] })
      .expect(200, { ok: true, error: null });
    const bad = await http()
      .post("/api/v1/pay-commissions/7PC/check")
      .set(clerk())
      .send({ level: "S-14", basic: s14.cells[2]! + 1 })
      .expect(200);
    expect(bad.body.error).toBe("NOT_A_CELL");
    const fit = await http()
      .post("/api/v1/pay-commissions/fit")
      .set(clerk())
      .send({
        fromCode: "6PC",
        fromLevel: "PB-2/4400",
        basic: 15000,
        gradePay: 4400,
        toCode: "7PC",
      })
      .expect(200);
    expect(fit.body).toMatchObject({ ok: true, level: "S-15" });
    expect(fit.body.basic).toBeGreaterThanOrEqual(Math.round(19400 * 2.57));
    await http().get("/api/v1/pay-commissions/9PC/levels").set(clerk()).expect(404);
  });

  it("records an 8th commission with maker-checker; it takes over from its date", async () => {
    const body = {
      code: "8PC",
      nameEn: "8th Pay Commission (synthetic test)",
      structureType: "PAY_MATRIX",
      effectiveFrom: "2026-01-01",
      grRef: "TEST/8PC/2026",
      fitment: { factor: 1.9 },
      concordanceFrom: "7PC",
      concordance: [{ from_level: "S-14", to_level: "L-1" }],
      levels: [{ code: "L-1", cells: [70000, 72100, 74300] }],
    };
    await http().post("/api/v1/pay-commissions/records").set(clerk()).send(body).expect(403);
    await http()
      .post("/api/v1/pay-commissions/records")
      .set(maker())
      .send({ ...body, levels: [{ code: "L-1", cells: [3, 2] }] })
      .expect(400);
    const id = (
      await http().post("/api/v1/pay-commissions/records").set(maker()).send(body).expect(201)
    ).body.id as string;
    expect((await onDate("2026-11-30"))?.code).toBe("7PC"); // a draft changes nothing
    await http()
      .post(`/api/v1/pay-commissions/records/${id}/submit`)
      .set(maker())
      .send({ version: 1 })
      .expect(204);
    await http()
      .post(`/api/v1/pay-commissions/records/${id}/approve`)
      .set(as(MAKER, [...BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN, "rules.activate"]))
      .send({ version: 2 })
      .expect(403); // the maker cannot approve
    await http()
      .post(`/api/v1/pay-commissions/records/${id}/approve`)
      .set(checker())
      .send({ version: 2 })
      .expect(204);
    const now = await onDate("2026-11-30");
    expect(now?.code).toBe("8PC");
    expect(now?.source).toBe("TENANT");
    expect((await list()).find((p) => p.code === "7PC")!.effectiveTo).toBe("2025-12-31");
    const fit = await http()
      .post("/api/v1/pay-commissions/fit")
      .set(clerk())
      .send({ fromCode: "7PC", fromLevel: "S-14", basic: 38600, toCode: "8PC" })
      .expect(200);
    expect(fit.body).toMatchObject({ ok: true, level: "L-1", basic: 74300 });
  });

  it("keeps tenants apart and audits the changes", async () => {
    const kmc = (
      await http()
        .get("/api/v1/pay-commissions")
        .set(
          as(
            CHECKER,
            BUILTIN_ROLE_TEMPLATES.ACCOUNTS,
            () => fx.kmc,
            () => "KMC",
          ),
        )
        .expect(200)
    ).body as PcView[];
    expect(kmc.some((p) => p.code === "8PC")).toBe(false);
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    try {
      const r = await owner.query<{ action: string }>(
        `SELECT action FROM audit_events WHERE tenant_id = $1 AND entity_type = 'tenant_pay_commission'`,
        [tenantId],
      );
      expect(r.rows.map((x) => x.action)).toEqual(
        expect.arrayContaining([
          "rules.pay_commission_created",
          "rules.pay_commission_submitted",
          "rules.pay_commission_approved",
        ]),
      );
    } finally {
      await owner.end();
    }
  });
});
