/** SQL for cases, calc_runs and the pensioner rows a completed case creates. */
import { Inject, Injectable } from "@nestjs/common";
import type { CaseInput } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";
import type { CalcSummary } from "./case-calc";

export interface CaseRow {
  id: string;
  case_no: string;
  transaction_type: string;
  category: string;
  department_id: string;
  department_code: string;
  department_name: string;
  office_id: string | null;
  employee_no: string | null;
  employee_name: string;
  designation_name: string | null;
  gender: string | null;
  date_of_birth: string;
  date_of_joining: string;
  event_date: string;
  pay: { last_pay?: string; monthly_pay?: string[] | null };
  service: { breaks?: { from: string; to: string; type: string }[]; non_qualifying_days?: number };
  commutation_pct: string | null;
  commutation_payment_date: string | null;
  family: {
    death_type?: "IN_SERVICE" | "AFTER_RETIREMENT";
    date_of_death?: string;
    claimant_name?: string;
  };
  bank_ifsc: string | null;
  bank_account_last4: string | null;
  status: string;
  workflow_instance_id: string | null;
  latest_calc_run_id: string | null;
  orders: { ppo_no?: string; gpo_no?: string; cpo_no?: string; issued_at?: string };
  pensioner_id: string | null;
  source: string;
  created_at: Date;
  updated_at: Date;
  version: number;
  // from joins
  calc_status: string | null;
  calc_summary: CalcSummary | null;
}

export interface CalcRunRow {
  id: string;
  status: "OK" | "BLOCKED";
  blocked_code: string | null;
  inputs: unknown;
  outputs: Record<string, unknown>;
  steps: unknown[];
  flags: string[];
  rule_revision_ids: string[];
  engine_version: string;
  is_approved: boolean;
  approved_at: Date | null;
  snapshot_hash: string | null;
  created_at: Date;
  created_by_name: string | null;
}

const CASE_SELECT = `
  SELECT c.id, c.case_no, c.transaction_type, c.category, c.department_id, d.code AS department_code,
         d.name_en AS department_name, c.office_id, c.employee_no, c.employee_name, c.designation_name,
         c.gender, c.date_of_birth::text AS date_of_birth, c.date_of_joining::text AS date_of_joining,
         c.event_date::text AS event_date, c.pay, c.service, c.commutation_pct::text AS commutation_pct,
         c.commutation_payment_date::text AS commutation_payment_date, c.family, c.bank_ifsc,
         c.bank_account_last4, c.status, c.workflow_instance_id, c.latest_calc_run_id, c.orders,
         c.pensioner_id, c.source, c.created_at, c.updated_at, c.version,
         cr.status AS calc_status, cr.outputs -> '_summary' AS calc_summary
    FROM cases c
    JOIN departments d ON d.id = c.department_id AND d.tenant_id = c.tenant_id
    LEFT JOIN calc_runs cr ON cr.id = c.latest_calc_run_id AND cr.tenant_id = c.tenant_id`;

function columns(input: CaseInput) {
  return {
    category: input.category,
    transaction_type: input.transactionType ?? "NEW",
    department_id: input.departmentId,
    office_id: input.officeId ?? null,
    employee_no: input.employeeNo ?? null,
    employee_name: input.employeeName,
    designation_name: input.designationName ?? null,
    gender: input.gender ?? null,
    date_of_birth: input.dateOfBirth,
    date_of_joining: input.dateOfJoining,
    event_date: input.eventDate,
    pay: JSON.stringify({
      last_pay: String(input.lastPay),
      monthly_pay: input.monthlyPay ? input.monthlyPay.map(String) : null,
    }),
    service: JSON.stringify({ non_qualifying_days: input.nonQualifyingDays ?? 0 }),
    commutation_pct: input.category === "FAMILY" ? null : (input.commutationPct ?? null),
    commutation_payment_date: input.commutationPaymentDate ?? null,
    family: JSON.stringify(
      input.category === "FAMILY"
        ? {
            death_type: input.deathType ?? "IN_SERVICE",
            date_of_death: input.eventDate,
            claimant_name: input.claimantName ?? null,
          }
        : {},
    ),
    bank_ifsc: input.bankIfsc ?? null,
    bank_account_last4: input.bankAccountLast4 ?? null,
  };
}

@Injectable()
export class CasesRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  async list(departmentIds: string[] | null): Promise<CaseRow[]> {
    return this.db.query<CaseRow>(
      `${CASE_SELECT} WHERE c.tenant_id = $1 AND ($2::uuid[] IS NULL OR c.department_id = ANY($2::uuid[]))
        ORDER BY c.updated_at DESC LIMIT 500`,
      [this.t, departmentIds],
    );
  }

  departments(): Promise<{ id: string; code: string; name_en: string; name_mr: string | null }[]> {
    return this.db.query(
      `SELECT id, code, name_en, name_mr FROM departments WHERE tenant_id = $1 ORDER BY name_en`,
      [this.t],
    );
  }

  designations(): Promise<{ id: string; code: string; name_en: string; name_mr: string | null }[]> {
    return this.db.query(
      `SELECT id, code, name_en, name_mr FROM designations WHERE tenant_id = $1 AND active = true ORDER BY name_en`,
      [this.t],
    );
  }

  async find(id: string): Promise<CaseRow | undefined> {
    const r = await this.db.query<CaseRow>(`${CASE_SELECT} WHERE c.tenant_id = $1 AND c.id = $2`, [
      this.t,
      id,
    ]);
    return r[0];
  }

  async insert(
    id: string,
    caseNo: string,
    input: CaseInput,
    by: string,
    source = "MANUAL",
  ): Promise<void> {
    const c = columns(input);
    await this.db.query(
      `INSERT INTO cases (id, tenant_id, case_no, category, department_id, office_id, employee_no, employee_name,
              designation_name, gender, date_of_birth, date_of_joining, event_date, pay, service, commutation_pct,
              commutation_payment_date, family, bank_ifsc, bank_account_last4, source, created_by, updated_by, transaction_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18::jsonb,$19,$20,$21,$22,$22,$23)`,
      [
        id,
        this.t,
        caseNo,
        c.category,
        c.department_id,
        c.office_id,
        c.employee_no,
        c.employee_name,
        c.designation_name,
        c.gender,
        c.date_of_birth,
        c.date_of_joining,
        c.event_date,
        c.pay,
        c.service,
        c.commutation_pct,
        c.commutation_payment_date,
        c.family,
        c.bank_ifsc,
        c.bank_account_last4,
        source,
        by,
        c.transaction_type,
      ],
    );
  }

  async update(
    id: string,
    input: CaseInput,
    expectedVersion: number,
    by: string,
  ): Promise<boolean> {
    const c = columns(input);
    const r = await this.db.query(
      `UPDATE cases SET category = $3, department_id = $4, office_id = $5, employee_no = $6, employee_name = $7,
              designation_name = $8, gender = $9, date_of_birth = $10, date_of_joining = $11, event_date = $12,
              pay = $13::jsonb, service = $14::jsonb, commutation_pct = $15, commutation_payment_date = $16,
              family = $17::jsonb, bank_ifsc = $18, bank_account_last4 = $19, latest_calc_run_id = NULL,
              updated_by = $20, version = version + 1, transaction_type = $22
        WHERE tenant_id = $1 AND id = $2 AND version = $21 RETURNING id`,
      [
        this.t,
        id,
        c.category,
        c.department_id,
        c.office_id,
        c.employee_no,
        c.employee_name,
        c.designation_name,
        c.gender,
        c.date_of_birth,
        c.date_of_joining,
        c.event_date,
        c.pay,
        c.service,
        c.commutation_pct,
        c.commutation_payment_date,
        c.family,
        c.bank_ifsc,
        c.bank_account_last4,
        by,
        expectedVersion,
        c.transaction_type,
      ],
    );
    return r.length === 1;
  }

  async setEmployeeNo(id: string, employeeNo: string, by: string): Promise<void> {
    await this.db.query(
      `UPDATE cases SET employee_no = $3, updated_by = $4 WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, employeeNo, by],
    );
  }

  async setWorkflow(id: string, instanceId: string): Promise<void> {
    await this.db.query(
      `UPDATE cases SET workflow_instance_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, instanceId],
    );
  }

  async setStatus(id: string, status: string, by: string | null): Promise<void> {
    await this.db.query(
      `UPDATE cases SET status = $3, updated_by = $4, version = version + 1 WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, status, by],
    );
  }

  async setOrders(id: string, orders: Record<string, string>): Promise<void> {
    await this.db.query(
      `UPDATE cases SET orders = orders || $3::jsonb WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, JSON.stringify(orders)],
    );
  }

  async setPensioner(id: string, pensionerId: string): Promise<void> {
    await this.db.query(`UPDATE cases SET pensioner_id = $3 WHERE tenant_id = $1 AND id = $2`, [
      this.t,
      id,
      pensionerId,
    ]);
  }

  async insertCalcRun(r: {
    caseId: string;
    status: "OK" | "BLOCKED";
    blockedCode: string | null;
    inputs: unknown;
    outputs: unknown;
    steps: unknown;
    flags: unknown;
    ruleRevisionIds: string[];
    engineVersion: string;
    by: string;
  }): Promise<string> {
    const rows = await this.db.query<{ id: string }>(
      `INSERT INTO calc_runs (tenant_id, case_id, status, blocked_code, inputs, outputs, steps, flags,
              rule_revision_ids, engine_version, created_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11) RETURNING id`,
      [
        this.t,
        r.caseId,
        r.status,
        r.blockedCode,
        JSON.stringify(r.inputs),
        JSON.stringify(r.outputs),
        JSON.stringify(r.steps),
        JSON.stringify(r.flags),
        r.ruleRevisionIds,
        r.engineVersion,
        r.by,
      ],
    );
    await this.db.query(
      `UPDATE cases SET latest_calc_run_id = $3, updated_by = $4 WHERE tenant_id = $1 AND id = $2`,
      [this.t, r.caseId, rows[0]!.id, r.by],
    );
    return rows[0]!.id;
  }

  async calcRun(id: string): Promise<CalcRunRow | undefined> {
    const r = await this.db.query<CalcRunRow>(
      `SELECT r.id, r.status, r.blocked_code, r.inputs, r.outputs, r.steps, r.flags, r.rule_revision_ids,
              r.engine_version, r.is_approved, r.approved_at, r.snapshot_hash, r.created_at, u.name AS created_by_name
         FROM calc_runs r LEFT JOIN users u ON u.id = r.created_by AND u.tenant_id = r.tenant_id
        WHERE r.tenant_id = $1 AND r.id = $2`,
      [this.t, id],
    );
    return r[0];
  }

  async approveCalc(id: string, hash: string, by: string): Promise<void> {
    await this.db.query(
      `UPDATE calc_runs SET is_approved = true, approved_at = now(), approved_by = $3, snapshot_hash = $4
        WHERE tenant_id = $1 AND id = $2 AND NOT is_approved`,
      [this.t, id, by, hash],
    );
  }

  async insertPensioner(p: {
    pensionerNo: string;
    ppoNo: string;
    caseId: string;
    name: string;
    dob: string;
    category: string;
    departmentId: string;
    basicPension: string;
    cvpAmount: string;
    cvpFrom: string | null;
    cvpRestoredFrom: string | null;
    commencement: string;
    bankLast4: string | null;
    by: string;
  }): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO pensioners (tenant_id, pensioner_no, ppo_no, case_id, name, date_of_birth, category, department_id,
              basic_pension, cvp_amount, cvp_from, cvp_restored_from, commencement_date, bank_account_last4, source,
              created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'CASE',$15,$15)
       ON CONFLICT (tenant_id, case_id) WHERE case_id IS NOT NULL DO UPDATE SET updated_at = now()
       RETURNING id`,
      [
        this.t,
        p.pensionerNo,
        p.ppoNo,
        p.caseId,
        p.name,
        p.dob,
        p.category,
        p.departmentId,
        p.basicPension,
        p.cvpAmount,
        p.cvpFrom,
        p.cvpRestoredFrom,
        p.commencement,
        p.bankLast4,
        p.by,
      ],
    );
    return r[0]!.id;
  }

  async listDiscardable(): Promise<
    {
      id: string;
      case_no: string;
      employee_name: string;
      category: string;
      status: string;
      department_name: string;
      created_at: Date;
    }[]
  > {
    return this.db.query(
      `SELECT c.id, c.case_no, c.employee_name, c.category, c.status, d.name_en AS department_name, c.created_at
         FROM cases c
         JOIN departments d ON d.id = c.department_id AND d.tenant_id = c.tenant_id
        WHERE c.tenant_id = $1
          AND c.status NOT IN ('AUTHORIZED', 'PENSION_ACTIVE')
          AND c.pensioner_id IS NULL
          AND coalesce(c.orders ->> 'ppo_no', '') = ''
          AND coalesce(c.orders ->> 'gpo_no', '') = ''
          AND coalesce(c.orders ->> 'cpo_no', '') = ''
          AND NOT EXISTS (
            SELECT 1 FROM calc_runs cr
             WHERE cr.tenant_id = c.tenant_id AND cr.case_id = c.id AND cr.is_approved
          )
        ORDER BY c.updated_at DESC
        LIMIT 200`,
      [this.t],
    );
  }

  async discard(id: string, reason: string): Promise<void> {
    await this.db.query(`SELECT pp_discard_case($1::uuid, $2::text)`, [id, reason]);
  }
}
