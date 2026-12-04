/**
 * End to end over HTTP with the seeded TMC/KMC tenants and sample users (pnpm db:seed with
 * SEED_DEV_PASSWORD): a new pension case through the whole PENSION_CASE_NEW chain, a month
 * through MONTHLY_BILL, and the designer's maker-checker publish. Sign-in is covered by the
 * auth suite; here the guard builds the real principal (postings, roles, permissions) of the
 * user named in x-test-user, so every permission and stage check is the production one.
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../access/access.service";
import { AppModule } from "../app.module";
import { AuthGuard } from "../auth/auth.guard";
import type { Principal } from "../auth/ports";
import { TenantDb } from "../tenancy/tenant-db.service";
import { demoDetails } from "../demo/demo-details";
import { APP_URL, HAS_DB, OWNER_URL } from "../test-support/db";

const HAS_SEED_USERS = Boolean(process.env.SEED_DEV_PASSWORD);

describe.skipIf(!HAS_DB || !HAS_SEED_USERS)("workflows end to end (seeded TMC/KMC)", () => {
  let app: INestApplication;
  let owner: pg.Client;
  const users = new Map<string, { id: string; tenantId: string }>();
  let health: string;

  beforeAll(async () => {
    process.env.APP_DATABASE_URL = APP_URL;
    process.env.TENANT_BASE_DOMAINS = "pensionpoint.in,localhost";
    owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    for (const code of ["TMC", "KMC"]) {
      const t = await owner.query<{ id: string }>(`SELECT id FROM tenants WHERE code = $1`, [code]);
      const tenantId = t.rows[0]!.id;
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const u = await owner.query<{ id: string; username: string }>(
        `SELECT id, username FROM users WHERE tenant_id = $1`,
        [tenantId],
      );
      for (const r of u.rows) users.set(r.username, { id: r.id, tenantId });
      if (code === "TMC") {
        const d = await owner.query<{ id: string }>(
          `SELECT id FROM departments WHERE code = 'HEALTH' AND tenant_id = $1`,
          [tenantId],
        );
        health = d.rows[0]!.id;
      }
      await owner.query("COMMIT");
    }

    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthGuard)
      .useFactory({
        inject: [AccessService, TenantDb],
        factory: (access: AccessService, db: TenantDb) => ({
          canActivate: async (ctx: {
            switchToHttp(): {
              getRequest(): {
                headers: Record<string, string | undefined>;
                tenant?: { id: string };
                principal?: Principal;
              };
            };
          }) => {
            const req = ctx.switchToHttp().getRequest();
            const name = req.headers["x-test-user"];
            if (typeof name !== "string") return true;
            const u = users.get(name);
            if (!u || req.tenant?.id !== u.tenantId) return true;
            const snap = await db.runInTenant(u.tenantId, () => access.snapshot(u.id));
            const p: Principal = {
              userId: u.id,
              tenantId: u.tenantId,
              sessionId: "00000000-0000-7000-8000-000000000001",
              username: name,
              postingIds: [...snap.activePostingIds],
              permissions: [...snap.permissions],
              mfaVerified: true,
              mustChangePassword: false,
              access: snap,
            };
            req.principal = p;
            return true;
          },
        }),
      })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix("api/v1");
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
  });

  const as = (user: string, tenant = "TMC") => {
    const h = { "x-test-user": user, "x-tenant-code": tenant };
    const srv = () => request(app.getHttpServer());
    return {
      get: (p: string) => srv().get(`/api/v1${p}`).set(h),
      post: (p: string, b: unknown = {}) =>
        srv()
          .post(`/api/v1${p}`)
          .set(h)
          .send(b as object),
      put: (p: string, b: unknown) =>
        srv()
          .put(`/api/v1${p}`)
          .set(h)
          .send(b as object),
    };
  };

  const ticks = (view: { workflow: { currentStage: { checklist: { key: string }[] } } }) =>
    Object.fromEntries(view.workflow.currentStage.checklist.map((c) => [c.key, true]));

  it("moves a new case through clerk → HOD → GAD → AMC → finance → audit → CAFO → pension cell", async () => {
    const clerk = as("tmc.clerk.health");
    const core = {
      category: "SUPERANNUATION" as const,
      employeeName: "Test Employee (synthetic)",
      employeeNo: "E-99001",
      designationName: "Ward Attendant",
      dateOfBirth: "1968-05-15",
      dateOfJoining: "1994-06-01",
      eventDate: "2026-05-31",
      lastPay: 60000,
      monthlyPay: [55000, 55000, 55000, 55000, 55000, 60000, 60000, 60000, 60000, 60000],
      commutationPct: 0.4,
      commutationPaymentDate: "2026-08-10",
      bankIfsc: "SBIN0001234",
      bankAccountLast4: "4321",
    };
    const created = await clerk.post("/cases", { ...core, departmentId: health }).expect(201);
    const id = created.body.id as string;
    expect(created.body.caseNo).toMatch(/^TMC\/PEN\//);

    // Forwarding without a calculation is refused.
    let v = (await clerk.get(`/cases/${id}`).expect(200)).body;
    expect(v.case.status).toBe("DRAFT");
    await clerk
      .post(`/cases/${id}/actions`, { action: "SUBMIT", version: v.workflow.version })
      .expect(400);

    // Calculated but the intake is incomplete: submission names what is missing.
    v = (await clerk.post(`/cases/${id}/calculate`).expect(200)).body;
    expect(v.intake.issues.some((i: { field: string }) => i.field === "header.scheme")).toBe(true);
    const refused = await clerk
      .post(`/cases/${id}/actions`, { action: "SUBMIT", version: v.workflow.version })
      .expect(400);
    expect(refused.body.code).toBe("case.notReady");

    // Complete the intake (draft save of every section), then recalculate.
    const details = demoDetails({ ...core, department: "HEALTH" }, { employeeNo: core.employeeNo });
    v = (
      await clerk
        .put(`/cases/${id}`, {
          data: { ...core, departmentId: health, details },
          version: v.case.version,
        })
        .expect(200)
    ).body;
    expect(v.details.pay.months).toHaveLength(10);
    expect(v.details.family.members.length).toBe(2);
    expect(v.intake.issues.filter((i: { severity: string }) => i.severity === "error")).toEqual([]);

    v = (await clerk.post(`/cases/${id}/calculate`).expect(200)).body;
    expect(v.calc.status).toBe("OK");
    expect(v.calc.summary.basic_pension).toBe("30000");
    expect(v.calc.summary.gratuity).toBe("960000");
    expect(v.calc.steps.length).toBeGreaterThan(3);

    v = (
      await clerk
        .post(`/cases/${id}/actions`, { action: "SUBMIT", version: v.workflow.version })
        .expect(200)
    ).body;
    expect(v.workflow.currentStage.key).toBe("DEPARTMENTAL_VERIFICATION");
    expect(v.case.status).toBe("UNDER_REVIEW");

    // A HOD of another department cannot see it; the clerk cannot act on the HOD's stage.
    await clerk
      .post(`/cases/${id}/actions`, {
        action: "APPROVE",
        version: v.workflow.version,
        checklist: ticks(v),
      })
      .expect(403);

    const hod = as("tmc.hod.health");
    let h = (await hod.get(`/cases/${id}`).expect(200)).body;
    expect(h.workflow.availableActions).toEqual(
      expect.arrayContaining(["APPROVE", "RETURN", "HOLD"]),
    );
    await hod
      .post(`/cases/${id}/actions`, { action: "RETURN", version: h.workflow.version })
      .expect(400);
    h = (
      await hod
        .post(`/cases/${id}/actions`, {
          action: "RETURN",
          returnTo: "SERVICE_VERIFICATION",
          remarks: "Attach leave account",
          version: h.workflow.version,
        })
        .expect(200)
    ).body;
    expect(h.case.status).toBe("RETURNED");

    v = (await clerk.get(`/cases/${id}`).expect(200)).body;
    expect(v.canEdit).toBe(true);
    v = (
      await clerk
        .post(`/cases/${id}/actions`, { action: "SUBMIT", version: v.workflow.version })
        .expect(200)
    ).body;

    h = (await hod.get(`/cases/${id}`).expect(200)).body;
    const noTicks = await hod.post(`/cases/${id}/actions`, {
      action: "APPROVE",
      version: h.workflow.version,
    });
    expect(noTicks.status).toBe(400);
    expect(noTicks.body.code).toBe("workflow.WF_CHECKLIST_INCOMPLETE");
    h = (
      await hod
        .post(`/cases/${id}/actions`, {
          action: "APPROVE",
          version: h.workflow.version,
          checklist: ticks(h),
        })
        .expect(200)
    ).body;
    expect(h.workflow.currentStage.key).toBe("PERSONNEL_AUDIT");

    for (const user of [
      "tmc.personnel.gad",
      "tmc.dycom.gad",
      "tmc.pension.auditor",
      "tmc.audit",
      "tmc.cafo",
      "tmc.amc",
    ]) {
      const s = as(user);
      const cur = (await s.get(`/cases/${id}`).expect(200)).body;
      await s
        .post(`/cases/${id}/actions`, {
          action: "APPROVE",
          version: cur.workflow.version,
          checklist: ticks(cur),
        })
        .expect(200);
    }
    const cell = as("tmc.pension");
    let c = (await cell.get(`/cases/${id}`).expect(200)).body;
    expect(c.workflow.currentStage.key).toBe("PPO_GENERATION");
    expect(c.case.status).toBe("UNDER_REVIEW");
    expect(c.calc.isApproved).toBe(true);
    c = (
      await cell
        .post(`/cases/${id}/actions`, {
          action: "APPROVE",
          version: c.workflow.version,
          checklist: ticks(c),
        })
        .expect(200)
    ).body;
    expect(c.case.status).toBe("PENSION_ACTIVE");
    expect(c.case.orders.ppo_no).toMatch(/^TMC\/PPO\//);
    expect(c.case.orders.gpo_no).toMatch(/^TMC\/GPO\//);
    expect(c.case.orders.cpo_no).toMatch(/^TMC\/CPO\//);
    expect(c.workflow.timeline.map((e: { action: string }) => e.action)).toEqual([
      "START",
      "SUBMIT",
      "RETURN",
      "SUBMIT",
      "APPROVE",
      "APPROVE",
      "APPROVE",
      "APPROVE",
      "APPROVE",
      "APPROVE",
      "APPROVE",
    ]);

    // The approved calculation can no longer be edited, even by the owner role.
    await expect(
      owner.query(`UPDATE calc_runs SET outputs = '{}' WHERE id = $1`, [c.calc.id]),
    ).rejects.toThrow();
  });

  it("runs a month through the MONTHLY_BILL chain", async () => {
    const month = `20${30 + Math.floor(Math.random() * 60)}-${String(1 + Math.floor(Math.random() * 12)).padStart(2, "0")}`;
    const cell = as("tmc.pension");
    let m = (await cell.post("/roll-months", { month }).expect(201)).body;
    expect(m.month.status).toBe("PREPARE");
    expect(m.month.pensionerCount).toBeGreaterThan(0);
    expect(m.lines.length).toBe(m.month.pensionerCount);
    m = (
      await cell
        .post(`/roll-months/${m.month.id}/actions`, {
          action: "APPROVE",
          version: m.workflow.version,
          checklist: ticks(m),
        })
        .expect(200)
    ).body;
    expect(m.month.status).toBe("FROZEN");

    const ao = as("tmc.aocash");
    let a = (await ao.get(`/roll-months/${m.month.id}`).expect(200)).body;
    a = (
      await ao
        .post(`/roll-months/${m.month.id}/actions`, {
          action: "RETURN",
          returnTo: "PREPARE",
          remarks: "Recheck arrears",
          version: a.workflow.version,
        })
        .expect(200)
    ).body;
    expect(a.month.status).toBe("PREPARE");
    m = (await cell.post(`/roll-months/${m.month.id}/regenerate`).expect(200)).body;
    m = (
      await cell
        .post(`/roll-months/${m.month.id}/actions`, {
          action: "APPROVE",
          version: m.workflow.version,
          checklist: ticks(m),
        })
        .expect(200)
    ).body;
    a = (await ao.get(`/roll-months/${m.month.id}`).expect(200)).body;
    await ao
      .post(`/roll-months/${m.month.id}/actions`, {
        action: "APPROVE",
        version: a.workflow.version,
        checklist: ticks(a),
      })
      .expect(200);

    const cafo = as("tmc.cafo");
    let b = (await cafo.get(`/roll-months/${m.month.id}`).expect(200)).body;
    b = (
      await cafo
        .post(`/roll-months/${m.month.id}/actions`, {
          action: "APPROVE",
          version: b.workflow.version,
          checklist: {
            ...ticks(b),
            consolidated_bill_prepared_20_25: true,
            bill_totals_and_bank_wise_breakup: true,
            head_of_account_and_certificate: true,
          },
        })
        .expect(200)
    ).body;
    expect(b.month.billNo).toMatch(/^TMC\/PB\//);
    expect(b.month.status).toBe("SENT");
    expect(b.workflow.currentStage.system).toBe(true);

    let t = (await cell.get(`/roll-months/${m.month.id}`).expect(200)).body;
    expect(t.canUpdateTreasury).toBe(true);
    t = (
      await cell
        .post(`/roll-months/${m.month.id}/treasury-status`, {
          status: "PAID",
          version: t.workflow.version,
        })
        .expect(200)
    ).body;
    expect(t.month.status).toBe("RECONCILING");
    const cashier = as("tmc.treasury.cashier");
    t = (await cashier.get(`/roll-months/${m.month.id}`).expect(200)).body;
    t = (
      await cashier
        .post(`/roll-months/${m.month.id}/actions`, {
          action: "APPROVE",
          version: t.workflow.version,
          checklist: {
            treasury_payment_archive_imported: true,
          },
        })
        .expect(200)
    ).body;
    expect(t.month.status).toBe("CLOSED");
    expect(t.workflow.status).toBe("APPROVED");
  });

  it("designer: maker drafts, the same user cannot publish, a checker can", async () => {
    const admin = as("kmc.admin", "KMC");
    const list = (await admin.get("/workflow-definitions").expect(200)).body as {
      processType: string;
      draft: { id: string } | null;
      published: { id: string };
    }[];
    const bill = list.find((x) => x.processType === "MONTHLY_BILL")!;
    if (bill.draft) await admin.post(`/workflow-definitions/${bill.draft.id}/discard`).expect(204);
    const draft = (
      await admin.post("/workflow-definitions/drafts", { processType: "MONTHLY_BILL" }).expect(201)
    ).body;
    const def = draft.definition;
    def.stages[0].slaDays = undefined;
    const bad = { ...def, stages: [...def.stages, { ...def.stages[0] }] };
    const invalid = (
      await admin
        .put(`/workflow-definitions/${draft.id}`, { definition: bad, version: draft.version })
        .expect(200)
    ).body;
    expect(invalid.issues.some((i: { code: string }) => i.code === "DUPLICATE_KEY")).toBe(true);
    const saved = (
      await admin
        .put(`/workflow-definitions/${draft.id}`, { definition: def, version: invalid.version })
        .expect(200)
    ).body;
    expect(saved.issues).toEqual([]);

    const sim = (
      await admin.post("/workflow-definitions/simulate", { definition: def }).expect(200)
    ).body;
    expect(sim.stages.length).toBe(def.stages.length);

    await admin
      .post(`/workflow-definitions/${draft.id}/publish`, { reason: "Self publish" })
      .expect(403);
    const cao = as("kmc.cao", "KMC");
    const pub = (
      await cao
        .post(`/workflow-definitions/${draft.id}/publish`, { reason: "Reviewed with accounts" })
        .expect(201)
    ).body;
    expect(pub.status).toBe("PUBLISHED");
  });

  it("loads the TMC demo set once (tenant not live)", async () => {
    const admin = as("tmc.admin");
    const status = (await admin.get("/demo").expect(200)).body;
    if (status.demoCases === 0) {
      const r = (await admin.post("/demo/load").expect(200)).body;
      expect(r.cases.length).toBe(12);
      expect(r.cases.map((c: { stage: string }) => c.stage)).toContain("Department verification");
    }
    await admin.post("/demo/load").expect(409);
    // Full-intake top-up is idempotent once every sample case has its details.
    const top = (await admin.post("/demo/load-intake").expect(200)).body;
    expect(top).toEqual({ updated: 0, added: [] });
    // The showcase cases calculate from their intake: 5th PC pay with dearness pay, 6th PC
    // pay in band + grade pay with provisional gratuity and an HBA recovery deducted.
    const clerk = as("tmc.clerk.health");
    const list = (await clerk.get("/cases?view=all").expect(200)).body.items as {
      id: string;
      employeeName: string;
    }[];
    const byName = (n: string) => list.find((c) => c.employeeName.startsWith(n))!.id;
    const old = (await clerk.get(`/cases/${byName("Madhukar")}`).expect(200)).body;
    expect(old.details.pay.payCommissionCode).toBe("5PC");
    // 10-month average of basic + dearness pay: (8125 + 4062.50) x 5 and (8300 + 4150) x 5
    expect(old.calc.summary.pensionable_pay).toBe("12319");
    const vrs = (await clerk.get(`/cases/${byName("Rekha")}`).expect(200)).body;
    expect([vrs.calc.status, vrs.calc.blockedCode, vrs.calc.flags]).toEqual(["OK", null, []]);
    expect(Number(vrs.calc.summary.net_gratuity)).toBe(
      Number(vrs.calc.summary.gratuity) - 150000 - 75000,
    );
    expect(vrs.intake.issues.filter((i: { severity: string }) => i.severity === "error")).toEqual(
      [],
    );
    const roll = (await as("tmc.pension").get("/roll-months").expect(200)).body;
    expect(roll.items.some((m: { status: string }) => m.status === "CLOSED")).toBe(true);
  });
  it("lets a tenant admin publish its own case intake configuration, with a reason", async () => {
    const admin = as("tmc.admin");
    const view = (await admin.get("/intake-config").expect(200)).body;
    const shown = view.merged.fields["personal.heightCm"].visible as boolean;
    const body = {
      config: {
        fields: {
          "personal.heightCm": { visible: !shown },
          "personal.pan": { requiredFor: ["*"], label: { en: "PAN (as on the PPO form)" } },
        },
      },
      documents: { COURT_ORDER: ["FAMILY"] },
      version: view.version,
    };
    await admin.put("/intake-config", body).expect(400); // no reason
    await admin
      .put("/intake-config", {
        ...body,
        config: { fields: { "personal.religion": {} } },
        reason: "Local form",
      })
      .expect(400); // not a field the product captures
    const saved = (
      await admin
        .put("/intake-config", { ...body, reason: "Match the TMC pension form" })
        .expect(200)
    ).body;
    expect(saved.version).toBe(view.version + 1);
    expect(saved.merged.fields["personal.heightCm"].visible).toBe(!shown);
    expect(saved.merged.fields["personal.pan"].requiredFor).toEqual(["*"]);
    expect(
      saved.documents.find((d: { code: string }) => d.code === "COURT_ORDER").mandatoryFor,
    ).toEqual(["FAMILY"]);
    await admin.put("/intake-config", { ...body, reason: "Again" }).expect(409); // stale version
    const opts = (await as("tmc.clerk.health").get("/cases/form-options").expect(200)).body;
    expect(opts.intake.fields["personal.pan"].label.en).toBe("PAN (as on the PPO form)");
    await as("tmc.clerk.health")
      .put("/intake-config", { ...body, reason: "x".repeat(10) })
      .expect(403);
    // put the tenant back as it was
    const court = view.documents.find((d: { code: string }) => d.code === "COURT_ORDER");
    await admin
      .put("/intake-config", {
        config: view.tenant ?? {},
        documents: { COURT_ORDER: court.mandatoryFor },
        version: saved.version,
        reason: "Restore after test",
      })
      .expect(200);
  });
});
