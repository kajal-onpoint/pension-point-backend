/**
 * Demo data for a tenant that is not live yet (CLAUDE.md §2.11): synthetic legacy pensioners,
 * sample pension cases left at different stages of the configured PENSION_CASE_NEW chain, and
 * the monthly bill (last month closed, this month open). Everything goes through the real
 * services as the tenant's own seeded sample users, so the timeline, numbers, calculations and
 * audit trail are exactly what a real run produces. All names are synthetic.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { CaseInput } from "@pp/shared";
import type { WorkflowActionInput } from "@pp/shared";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";
import { conflict, forbidden } from "../auth/errors";
import type { Principal } from "../auth/ports";
import { CasesService } from "../cases/cases.service";
import { RollService } from "../roll/roll.service";
import { TenantDb } from "../tenancy/tenant-db.service";
import { WorkflowRuntime } from "../workflow/workflow-runtime.service";
import { demoDetails, type DemoExtras } from "./demo-details";

interface Step {
  /** sample user's designation code (resolved to a user with that posting) */
  by: string;
  action: WorkflowActionInput["action"];
  remarks?: string;
  returnTo?: string;
}

interface DemoCase {
  input: Omit<CaseInput, "departmentId"> & { department: string };
  steps: Step[];
  /** full intake facts (story 1.10); employee number and anything beyond the defaults */
  extras?: Partial<DemoExtras>;
}

const FORWARD = (by: string): Step => ({ by, action: "APPROVE" });
const CHAIN_TO_SETUP: Step[] = [
  { by: "EST_CLERK", action: "SUBMIT" },
  FORWARD("HOD"),
  FORWARD("ADDL_COMMISSIONER"),
  FORWARD("MUNICIPAL_AUDIT_OFFICER"),
  FORWARD("CAFO"),
];

const pay = (last: number, prev: number) => [
  prev,
  prev,
  prev,
  prev,
  prev,
  last,
  last,
  last,
  last,
  last,
];

/** Synthetic sample cases (names marked synthetic; no real person). */
const DEMO_CASES: DemoCase[] = [
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Sunita R. Pawar (synthetic)",
      designationName: "Staff Nurse",
      gender: "F",
      dateOfBirth: "1968-12-04",
      dateOfJoining: "1993-07-01",
      eventDate: "2026-12-31",
      lastPay: 68400,
      monthlyPay: pay(68400, 66400),
      commutationPct: 0.4,
      commutationPaymentDate: "2027-02-15",
      bankIfsc: "SBIN0001234",
      bankAccountLast4: "4821",
    },
    steps: [],
  },
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Ramesh K. Jadhav (synthetic)",
      designationName: "Sanitary Inspector",
      gender: "M",
      dateOfBirth: "1968-11-20",
      dateOfJoining: "1990-03-12",
      eventDate: "2026-11-30",
      lastPay: 72100,
      monthlyPay: pay(72100, 70000),
      commutationPct: 0.4,
      commutationPaymentDate: "2027-01-20",
      bankIfsc: "MAHB0000456",
      bankAccountLast4: "1937",
    },
    steps: [{ by: "EST_CLERK", action: "SUBMIT" }],
  },
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Vijay S. More (synthetic)",
      designationName: "Ward Attendant",
      gender: "M",
      dateOfBirth: "1968-10-02",
      dateOfJoining: "1998-01-05",
      eventDate: "2026-10-31",
      lastPay: 41200,
      monthlyPay: pay(41200, 40000),
      commutationPct: null,
      bankIfsc: "BKID0007890",
      bankAccountLast4: "6604",
    },
    steps: [
      { by: "EST_CLERK", action: "SUBMIT" },
      {
        by: "HOD",
        action: "RETURN",
        returnTo: "INITIATE",
        remarks: "Leave account for 2019-2021 is missing. Please attach it and resubmit.",
      },
    ],
  },
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Meena A. Kulkarni (synthetic)",
      designationName: "Pharmacist",
      gender: "F",
      dateOfBirth: "1968-09-14",
      dateOfJoining: "1991-08-19",
      eventDate: "2026-09-30",
      lastPay: 79800,
      monthlyPay: pay(79800, 77500),
      commutationPct: 0.3,
      commutationPaymentDate: "2026-12-20",
      bankIfsc: "HDFC0001122",
      bankAccountLast4: "3390",
    },
    steps: [{ by: "EST_CLERK", action: "SUBMIT" }, FORWARD("HOD")],
  },
  {
    input: {
      department: "HEALTH",
      category: "INVALID",
      employeeName: "Prakash D. Shinde (synthetic)",
      designationName: "Driver",
      gender: "M",
      dateOfBirth: "1972-03-08",
      dateOfJoining: "1999-06-01",
      eventDate: "2026-09-15",
      lastPay: 38600,
      monthlyPay: pay(38600, 37500),
      commutationPct: null,
      bankIfsc: "UBIN0533211",
      bankAccountLast4: "7713",
    },
    steps: [{ by: "EST_CLERK", action: "SUBMIT" }, FORWARD("HOD"), FORWARD("ADDL_COMMISSIONER")],
  },
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Anil B. Deshmukh (synthetic)",
      designationName: "Senior Clerk",
      gender: "M",
      dateOfBirth: "1968-08-25",
      dateOfJoining: "1989-11-02",
      eventDate: "2026-08-31",
      lastPay: 64300,
      monthlyPay: pay(64300, 62400),
      commutationPct: 0.4,
      commutationPaymentDate: "2026-12-10",
      bankIfsc: "CNRB0002345",
      bankAccountLast4: "2208",
    },
    steps: [
      { by: "EST_CLERK", action: "SUBMIT" },
      FORWARD("HOD"),
      FORWARD("ADDL_COMMISSIONER"),
      FORWARD("MUNICIPAL_AUDIT_OFFICER"),
    ],
  },
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Shobha V. Patil (synthetic)",
      designationName: "Lab Technician",
      gender: "F",
      dateOfBirth: "1968-07-11",
      dateOfJoining: "1992-02-17",
      eventDate: "2026-07-31",
      lastPay: 58900,
      monthlyPay: pay(58900, 57100),
      commutationPct: 0.4,
      commutationPaymentDate: "2026-11-25",
      bankIfsc: "SBIN0004567",
      bankAccountLast4: "5562",
    },
    steps: CHAIN_TO_SETUP,
  },
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Dattatray M. Gaikwad (synthetic)",
      designationName: "Health Supervisor",
      gender: "M",
      dateOfBirth: "1968-06-03",
      dateOfJoining: "1988-09-26",
      eventDate: "2026-06-30",
      lastPay: 83500,
      monthlyPay: pay(83500, 81000),
      commutationPct: 0.4,
      commutationPaymentDate: "2026-10-05",
      bankIfsc: "BARB0THANEX",
      bankAccountLast4: "8045",
    },
    steps: [...CHAIN_TO_SETUP, FORWARD("PENSION_CELL")],
  },
  {
    input: {
      department: "HEALTH",
      category: "FAMILY",
      employeeName: "Kiran L. Bhosale (synthetic)",
      designationName: "Multi-purpose Worker",
      gender: "M",
      dateOfBirth: "1975-01-19",
      dateOfJoining: "2003-04-01",
      eventDate: "2026-10-12",
      lastPay: 45200,
      monthlyPay: pay(45200, 44000),
      deathType: "IN_SERVICE",
      claimantName: "Asha K. Bhosale (synthetic)",
      bankIfsc: "MAHB0001789",
      bankAccountLast4: "9120",
    },
    steps: [{ by: "EST_CLERK", action: "SUBMIT" }],
  },
  /**
   * Full-intake showcase cases (story 1.10), left with the initiator so every step of the form
   * can be opened: an old pay commission (5th PC), a 6th PC voluntary retirement with an EOL
   * break, provisional gratuity and an HBA recovery, and an invalid pension with earlier service
   * in another local body.
   */
  {
    input: {
      department: "HEALTH",
      category: "SUPERANNUATION",
      employeeName: "Madhukar G. Salunkhe (synthetic)",
      designationName: "Senior Clerk",
      gender: "M",
      dateOfBirth: "1947-03-11",
      dateOfJoining: "1972-07-01",
      eventDate: "2005-03-31",
      lastPay: 12450,
      monthlyPay: [8125, 8125, 8125, 8125, 8125, 8300, 8300, 8300, 8300, 8300],
      // no commutation: only the 2019 commutation factor table is configured so far
      commutationPct: null,
      bankIfsc: "TJSB0000012",
      bankAccountLast4: "3071",
    },
    steps: [],
    extras: {
      employeeNo: "E-04471",
      payCommission: "5PC",
      levelCode: "5500-175-9000",
      monthBasics: [8125, 8125, 8125, 8125, 8125, 8300, 8300, 8300, 8300, 8300],
      details: {
        pay: {
          payCommissionCode: "5PC",
          levelCode: "5500-175-9000",
          basicPay: 8300,
          dearnessPay: 4150,
          lpcNo: "LPC/2005/4471",
          lpcDate: "2005-03-31",
        },
      },
    },
  },
  {
    input: {
      department: "HEALTH",
      category: "RETIRING",
      employeeName: "Rekha S. Gharat (synthetic)",
      designationName: "Laboratory Assistant",
      gender: "F",
      dateOfBirth: "1963-02-14",
      dateOfJoining: "1990-06-18",
      eventDate: "2015-09-30",
      lastPay: 19070,
      monthlyPay: null,
      // no commutation: only the 2019 commutation factor table is configured so far
      commutationPct: null,
      bankIfsc: "MAHB0000981",
      bankAccountLast4: "5528",
    },
    steps: [],
    extras: {
      employeeNo: "E-15530",
      payCommission: "6PC",
      gradePay: 4200,
      levelCode: "PB-2/4200",
      monthBasics: [14420, 14420, 14420, 14420, 14420, 14420, 14870, 14870, 14870, 14870],
      details: {
        pay: {
          payCommissionCode: "6PC",
          levelCode: "PB-2/4200",
          basicPay: 14870,
          gradePay: 4200,
          lpcNo: "LPC/2015/5530",
          lpcDate: "2015-09-30",
          notionalIncrementDate: null,
        },
        gratuity: {
          provisionalPaidAmount: 150000,
          provisionalOrderNo: "PG/2015/118",
          provisionalVoucherNo: "V-7781",
          provisionalPaidOn: "2015-10-20",
        },
        recoveries: [
          {
            type: "HBA",
            fromSource: "GRATUITY",
            sanctionAmount: 300000,
            fromDate: "2008-04-01",
            toDate: "2018-03-31",
            instalmentsTotal: 120,
            instalmentsPaid: 90,
            instalmentAmount: 2500,
            balanceAmount: 75000,
            orderRef: "HBA/2008/44",
          },
        ],
      },
    },
  },
  {
    input: {
      department: "HEALTH",
      category: "INVALID",
      employeeName: "Sanjay P. Mhatre (synthetic)",
      designationName: "Sanitary Worker",
      gender: "M",
      dateOfBirth: "1971-08-22",
      dateOfJoining: "2001-02-01",
      eventDate: "2026-11-20",
      lastPay: 36400,
      monthlyPay: [35300, 35300, 35300, 35300, 35300, 35300, 36400, 36400, 36400, 36400],
      commutationPct: null,
      bankIfsc: "SBIN0002211",
      bankAccountLast4: "6619",
    },
    steps: [],
    extras: { employeeNo: "E-21987", group: "D" },
  },
];

/** Employee number and intake facts of a demo case (synthetic numbering). */
function demoExtras(dc: DemoCase, i: number): DemoExtras {
  return { employeeNo: `E-${String(30101 + i)}`, ...dc.extras };
}

/** Synthetic legacy pensioners already on the roll (the opening roll, story 2.1 will import real ones). */
const LEGACY: {
  name: string;
  dob: string;
  category: string;
  basic: number;
  cvp?: number;
  cvpFrom?: string;
  cvpTo?: string;
  since: string;
  last4: string;
}[] = [
  {
    name: "Gopal N. Joshi (synthetic)",
    dob: "1940-03-12",
    category: "SUPERANNUATION",
    basic: 9200,
    since: "1998-04-01",
    last4: "1101",
  },
  {
    name: "Laxmi P. Sawant (synthetic)",
    dob: "1944-11-02",
    category: "FAMILY",
    basic: 7500,
    since: "2009-07-01",
    last4: "1102",
  },
  {
    name: "Narayan T. Kadam (synthetic)",
    dob: "1946-12-20",
    category: "SUPERANNUATION",
    basic: 14350,
    since: "2004-01-01",
    last4: "1103",
  },
  {
    name: "Sharad V. Naik (synthetic)",
    dob: "1952-05-30",
    category: "SUPERANNUATION",
    basic: 18900,
    since: "2010-06-01",
    last4: "1104",
  },
  {
    name: "Vasant G. Chavan (synthetic)",
    dob: "1956-08-14",
    category: "SUPERANNUATION",
    basic: 22600,
    since: "2014-09-01",
    last4: "1105",
  },
  {
    name: "Usha R. Mane (synthetic)",
    dob: "1958-01-09",
    category: "SUPERANNUATION",
    basic: 24100,
    cvp: 9640,
    cvpFrom: "2016-02-01",
    cvpTo: "2031-01-20",
    since: "2016-02-01",
    last4: "1106",
  },
  {
    name: "Mohan S. Thorat (synthetic)",
    dob: "1960-04-27",
    category: "SUPERANNUATION",
    basic: 31250,
    cvp: 12500,
    cvpFrom: "2018-05-01",
    cvpTo: "2033-04-15",
    since: "2018-05-01",
    last4: "1107",
  },
  {
    name: "Rekha D. Salunkhe (synthetic)",
    dob: "1962-10-05",
    category: "SUPERANNUATION",
    basic: 35800,
    cvp: 14320,
    cvpFrom: "2020-11-01",
    cvpTo: "2035-10-10",
    since: "2020-11-01",
    last4: "1108",
  },
  {
    name: "Balaji K. Pujari (synthetic)",
    dob: "1964-07-18",
    category: "SUPERANNUATION",
    basic: 39450,
    cvp: 15780,
    cvpFrom: "2022-08-01",
    cvpTo: "2037-07-25",
    since: "2022-08-01",
    last4: "1109",
  },
  {
    name: "Savita H. Lokhande (synthetic)",
    dob: "1966-12-01",
    category: "FAMILY",
    basic: 21300,
    since: "2023-03-01",
    last4: "1110",
  },
  {
    name: "Hemant J. Wagh (synthetic)",
    dob: "1965-02-22",
    category: "SUPERANNUATION",
    basic: 42700,
    cvp: 17080,
    cvpFrom: "2023-04-01",
    cvpTo: "2038-03-12",
    since: "2023-04-01",
    last4: "1111",
  },
  {
    name: "Pushpa A. Gawade (synthetic)",
    dob: "1946-11-15",
    category: "FAMILY",
    basic: 8650,
    since: "2001-12-01",
    last4: "1112",
  },
];

function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

@Injectable()
export class DemoService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(CasesService) private readonly cases: CasesService,
    @Inject(RollService) private readonly roll: RollService,
    @Inject(WorkflowRuntime) private readonly wf: WorkflowRuntime,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async status() {
    const t = this.db.tenantId;
    const [c] = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM cases WHERE tenant_id = $1 AND source = 'DEMO'`,
      [t],
    );
    const [p] = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pensioners WHERE tenant_id = $1 AND source = 'DEMO'`,
      [t],
    );
    return { demoCases: Number(c?.n ?? 0), demoPensioners: Number(p?.n ?? 0) };
  }

  /** Principal of the first active sample user holding a posting with this designation code. */
  private async principalFor(designation: string): Promise<Principal> {
    const rows = await this.db.query<{ id: string; username: string }>(
      `SELECT u.id, u.username FROM users u
         JOIN postings p ON p.user_id = u.id AND p.tenant_id = u.tenant_id
         JOIN designations d ON d.id = p.designation_id AND d.tenant_id = p.tenant_id
        WHERE u.tenant_id = $1 AND u.status = 'ACTIVE' AND d.code = $2 AND p.to_date IS NULL
        ORDER BY u.username LIMIT 1`,
      [this.db.tenantId, designation],
    );
    const u = rows[0];
    if (!u) throw conflict("demo.noSampleUser");
    const snap = await this.access.snapshot(u.id);
    return {
      userId: u.id,
      tenantId: this.db.tenantId,
      sessionId: "demo",
      username: u.username,
      postingIds: [...snap.activePostingIds],
      permissions: [...snap.permissions],
      mfaVerified: true,
      mustChangePassword: false,
      access: snap,
    };
  }

  /**
   * Loads the demo set once. Refused for a LIVE tenant and when demo cases already exist.
   * Needs the tenant's sample users (seeded with SEED_DEV_PASSWORD) and published workflows.
   */
  async load(tenantStatus: string, by: string) {
    if (tenantStatus === "LIVE") throw forbidden("demo.tenantLive");
    const t = this.db.tenantId;
    const existing = await this.db.query(
      `SELECT 1 FROM cases WHERE tenant_id = $1 AND source = 'DEMO' LIMIT 1`,
      [t],
    );
    if (existing.length) throw conflict("demo.alreadyLoaded");
    const people = new Map<string, Principal>();
    const as = async (designation: string) => {
      let p = people.get(designation);
      if (!p) {
        p = await this.principalFor(designation);
        people.set(designation, p);
      }
      return p;
    };

    // 1. Opening roll: synthetic legacy pensioners.
    let n = 0;
    for (const l of LEGACY) {
      n++;
      await this.db.query(
        `INSERT INTO pensioners (tenant_id, pensioner_no, ppo_no, name, date_of_birth, category, basic_pension, cvp_amount,
                cvp_from, cvp_restored_from, commencement_date, bank_account_last4, source, created_by, updated_by)
         VALUES ($1,$2,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'DEMO',$12,$12) ON CONFLICT DO NOTHING`,
        [
          t,
          `LEGACY/${String(n).padStart(4, "0")}`,
          l.name,
          l.dob,
          l.category,
          l.basic,
          l.cvp ?? 0,
          l.cvpFrom ?? null,
          l.cvpTo ?? null,
          l.since,
          l.last4,
          by,
        ],
      );
    }

    // 2. Last month's bill, run end to end and closed, so this month has something to compare with.
    const thisMonth = this.wf.today().slice(0, 7);
    const lastMonth = prevMonth(thisMonth);
    await this.runMonth(lastMonth, as);

    // 3. Sample cases left at different stages.
    const departments = await this.db.query<{ id: string; code: string }>(
      `SELECT id, code FROM departments WHERE tenant_id = $1`,
      [t],
    );
    const created: { caseNo: string; stage: string | null }[] = [];
    for (const dc of DEMO_CASES) {
      const dept = departments.find((d) => d.code === dc.input.department);
      if (!dept) continue;
      const { department, ...rest } = dc.input;
      void department;
      const clerk = await as("EST_CLERK");
      const extras = demoExtras(dc, created.length);
      const { id, caseNo } = await this.cases.create(
        clerk,
        {
          ...rest,
          employeeNo: extras.employeeNo,
          departmentId: dept.id,
          details: demoDetails(dc.input, extras),
        },
        "DEMO",
      );
      let view = await this.cases.calculate(clerk, id);
      for (const s of dc.steps) {
        const p = await as(s.by);
        view = await this.cases.get(p, id);
        const checklist = Object.fromEntries(
          (view.workflow?.currentStage?.checklist ?? []).map((c) => [c.key, true]),
        );
        view = await this.cases.act(p, id, {
          action: s.action,
          version: view.workflow!.version,
          checklist,
          remarks: s.remarks ?? null,
          returnTo: s.returnTo ?? null,
        });
      }
      created.push({ caseNo, stage: view.workflow?.currentStage?.name.en ?? view.case.status });
    }

    // 4. This month's roll, open at the first stage (includes the case that just became a pensioner).
    const cell = await as("PENSION_CELL");
    await this.roll.open(cell, thisMonth);

    await this.audit.record({
      action: "demo.loaded",
      entityType: "tenant",
      entityId: t,
      after: { cases: created.length, pensioners: LEGACY.length, months: [lastMonth, thisMonth] },
    });
    return { cases: created, pensioners: LEGACY.length, months: [lastMonth, thisMonth] };
  }

  /** Runs one month through every stage of MONTHLY_BILL, recording the treasury as paid. */
  /**
   * Story 1.10 top-up for a tenant whose demo set was loaded before the full intake existed:
   * attaches intake details to the existing sample cases and adds the full-intake showcase
   * cases that are missing. Idempotent; refused for a LIVE tenant.
   */
  async loadIntake(tenantStatus: string) {
    if (tenantStatus === "LIVE") throw forbidden("demo.tenantLive");
    const t = this.db.tenantId;
    const rows = await this.db.query<{ id: string; employee_name: string; has: boolean }>(
      `SELECT c.id, c.employee_name,
              EXISTS (SELECT 1 FROM case_profile p WHERE p.tenant_id = c.tenant_id AND p.case_id = c.id) AS has
         FROM cases c WHERE c.tenant_id = $1 AND c.source = 'DEMO'`,
      [t],
    );
    const clerk = await this.principalFor("EST_CLERK");
    const departments = await this.db.query<{ id: string; code: string }>(
      `SELECT id, code FROM departments WHERE tenant_id = $1`,
      [t],
    );
    let updated = 0;
    const added: string[] = [];
    for (const [i, dc] of DEMO_CASES.entries()) {
      const extras = demoExtras(dc, i);
      const existing = rows.find((r) => r.employee_name === dc.input.employeeName);
      if (existing) {
        if (!existing.has) {
          await this.cases.backfillDemoDetails(
            clerk,
            existing.id,
            extras.employeeNo,
            demoDetails(dc.input, extras),
          );
          updated++;
        }
        continue;
      }
      if (dc.steps.length > 0) continue; // staged cases only come with a full load
      const dept = departments.find((d) => d.code === dc.input.department);
      if (!dept) continue;
      const { department, ...rest } = dc.input;
      void department;
      const { id, caseNo } = await this.cases.create(
        clerk,
        {
          ...rest,
          employeeNo: extras.employeeNo,
          departmentId: dept.id,
          details: demoDetails(dc.input, extras),
        },
        "DEMO",
      );
      await this.cases.calculate(clerk, id);
      added.push(caseNo);
    }
    await this.audit.record({
      action: "demo.intake_loaded",
      entityType: "tenant",
      entityId: t,
      after: { updated, added },
    });
    return { updated, added };
  }

  private async runMonth(month: string, as: (d: string) => Promise<Principal>) {
    const cell = await as("PENSION_CELL");
    let v = await this.roll.open(cell, month);
    for (let guard = 0; guard < 12 && v.workflow && v.workflow.status !== "APPROVED"; guard++) {
      const stage = v.workflow.currentStage!;
      const id = v.month.id;
      if (stage.system) {
        v = await this.roll.treasury(
          cell,
          id,
          "PAID",
          "Demo: paid by treasury",
          v.workflow.version,
        );
        continue;
      }
      const designation =
        stage.assignee.type === "DESIGNATION" ? stage.assignee.designations[0]! : "PENSION_CELL";
      const p = await as(designation);
      const checklist = Object.fromEntries(stage.checklist.map((c) => [c.key, true]));
      v = await this.roll.act(p, id, { action: "APPROVE", version: v.workflow.version, checklist });
    }
  }
}
