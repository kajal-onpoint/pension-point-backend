/** SQL for roll_months, roll_lines and the pensioner rows the roll reads. */
import { Inject, Injectable } from "@nestjs/common";
import { TenantDb } from "../tenancy/tenant-db.service";

export interface RollMonthRow {
  id: string;
  month: string;
  status: string;
  workflow_instance_id: string | null;
  pensioner_count: number;
  gross: string;
  deductions: string;
  net: string;
  prev_net: string | null;
  components: Record<string, string | number>;
  bill_no: string | null;
  treasury_status: string | null;
  generated_at: Date | null;
  frozen_at: Date | null;
  billed_at: Date | null;
  sent_at: Date | null;
  closed_at: Date | null;
  engine_version: string | null;
  version: number;
}

export interface PensionerRow {
  id: string;
  pensioner_no: string;
  date_of_birth: string;
  category: string;
  basic_pension: string;
  cvp_amount: string;
  cvp_from: string | null;
  cvp_restored_from: string | null;
  commencement_date: string;
  created_at: Date;
}

export interface LineRow {
  id: string;
  pensioner_id: string;
  pensioner_no: string;
  name: string;
  category: string;
  bank_account_last4: string | null;
  components: Record<string, string>;
  gross: string;
  deductions: string;
  net: string;
  prev_net: string | null;
  change_reasons: string[];
}

const MONTH_COLS = `id, month::text AS month, status, workflow_instance_id, pensioner_count, gross::text AS gross,
  deductions::text AS deductions, net::text AS net, prev_net::text AS prev_net, components, bill_no, treasury_status,
  generated_at, frozen_at, billed_at, sent_at, closed_at, engine_version, version`;

const MARK_COLUMNS = new Set(["frozen_at", "sent_at", "closed_at"]);

@Injectable()
export class RollRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  months(): Promise<RollMonthRow[]> {
    return this.db.query<RollMonthRow>(
      `SELECT ${MONTH_COLS} FROM roll_months WHERE tenant_id = $1 ORDER BY month DESC`,
      [this.t],
    );
  }

  async find(id: string): Promise<RollMonthRow | undefined> {
    const r = await this.db.query<RollMonthRow>(
      `SELECT ${MONTH_COLS} FROM roll_months WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0];
  }

  async findByMonth(month: string): Promise<RollMonthRow | undefined> {
    const r = await this.db.query<RollMonthRow>(
      `SELECT ${MONTH_COLS} FROM roll_months WHERE tenant_id = $1 AND month = $2::date`,
      [this.t, month],
    );
    return r[0];
  }

  async insertMonth(month: string, by: string): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO roll_months (tenant_id, month, created_by, updated_by) VALUES ($1, $2::date, $3, $3) RETURNING id`,
      [this.t, month, by],
    );
    return r[0]!.id;
  }

  async setWorkflow(id: string, instanceId: string) {
    await this.db.query(
      `UPDATE roll_months SET workflow_instance_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, instanceId],
    );
  }

  async activePensionerCount(): Promise<number> {
    const r = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pensioners WHERE tenant_id = $1 AND status = 'ACTIVE'`,
      [this.t],
    );
    return Number(r[0]?.n ?? 0);
  }

  async eligiblePensionerCount(monthEnd: string): Promise<number> {
    const r = await this.db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pensioners
        WHERE tenant_id = $1 AND status = 'ACTIVE' AND commencement_date <= $2::date`,
      [this.t, monthEnd],
    );
    return Number(r[0]?.n ?? 0);
  }

  async earliestActiveCommencement(): Promise<string | null> {
    const r = await this.db.query<{ d: string | null }>(
      `SELECT min(commencement_date)::text AS d FROM pensioners
        WHERE tenant_id = $1 AND status = 'ACTIVE'`,
      [this.t],
    );
    return r[0]?.d ?? null;
  }

  prepareMonths(): Promise<Pick<RollMonthRow, "id" | "month">[]> {
    return this.db.query(
      `SELECT id, month::text AS month FROM roll_months WHERE tenant_id = $1 AND status = 'PREPARE' ORDER BY month`,
      [this.t],
    );
  }

  activePensioners(monthEnd: string): Promise<PensionerRow[]> {
    return this.db.query<PensionerRow>(
      `SELECT id, pensioner_no, date_of_birth::text AS date_of_birth, category, basic_pension::text AS basic_pension,
              cvp_amount::text AS cvp_amount, cvp_from::text AS cvp_from, cvp_restored_from::text AS cvp_restored_from,
              commencement_date::text AS commencement_date, created_at
         FROM pensioners WHERE tenant_id = $1 AND status = 'ACTIVE' AND commencement_date <= $2::date
        ORDER BY pensioner_no`,
      [this.t, monthEnd],
    );
  }

  async lineMap(
    monthId: string,
  ): Promise<Map<string, { net: string; components: Record<string, string> }>> {
    const r = await this.db.query<{
      pensioner_id: string;
      net: string;
      components: Record<string, string>;
    }>(
      `SELECT pensioner_id, net::text AS net, components FROM roll_lines WHERE tenant_id = $1 AND roll_month_id = $2`,
      [this.t, monthId],
    );
    return new Map(r.map((x) => [x.pensioner_id, { net: x.net, components: x.components }]));
  }

  async clearLines(monthId: string) {
    await this.db.query(`DELETE FROM roll_lines WHERE tenant_id = $1 AND roll_month_id = $2`, [
      this.t,
      monthId,
    ]);
  }

  async insertLine(
    monthId: string,
    pensionerId: string,
    components: Record<string, string>,
    gross: string,
    deductions: string,
    net: string,
    prevNet: string | null,
    reasons: string[],
  ) {
    await this.db.query(
      `INSERT INTO roll_lines (tenant_id, roll_month_id, pensioner_id, components, gross, deductions, net, prev_net, change_reasons)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9)`,
      [
        this.t,
        monthId,
        pensionerId,
        JSON.stringify(components),
        gross,
        deductions,
        net,
        prevNet,
        reasons,
      ],
    );
  }

  async setTotals(
    id: string,
    t: {
      count: number;
      gross: string;
      deductions: string;
      net: string;
      prevNet: string | null;
      components: Record<string, unknown>;
      ruleIds: string[];
      engineVersion: string;
    },
  ) {
    await this.db.query(
      `UPDATE roll_months SET pensioner_count = $3, gross = $4, deductions = $5, net = $6, prev_net = $7,
              components = $8::jsonb, rule_revision_ids = $9, engine_version = $10, generated_at = now(), version = version + 1
        WHERE tenant_id = $1 AND id = $2`,
      [
        this.t,
        id,
        t.count,
        t.gross,
        t.deductions,
        t.net,
        t.prevNet,
        JSON.stringify(t.components),
        t.ruleIds,
        t.engineVersion || null,
      ],
    );
  }

  lines(monthId: string): Promise<LineRow[]> {
    return this.db.query<LineRow>(
      `SELECT l.id, l.pensioner_id, p.pensioner_no, p.name, p.category, p.bank_account_last4, l.components,
              l.gross::text AS gross, l.deductions::text AS deductions, l.net::text AS net, l.prev_net::text AS prev_net,
              l.change_reasons
         FROM roll_lines l JOIN pensioners p ON p.id = l.pensioner_id AND p.tenant_id = l.tenant_id
        WHERE l.tenant_id = $1 AND l.roll_month_id = $2 ORDER BY cardinality(l.change_reasons) DESC, p.pensioner_no`,
      [this.t, monthId],
    );
  }

  async mark(id: string, status: string, column: string, by: string) {
    if (!MARK_COLUMNS.has(column)) throw new Error("bad column");
    await this.db.query(
      `UPDATE roll_months SET status = $3, ${column} = now(), updated_by = $4, version = version + 1 WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, status, by],
    );
  }

  async unfreeze(id: string, by: string) {
    await this.db.query(
      `UPDATE roll_months SET status = 'PREPARE', frozen_at = NULL, updated_by = $3, version = version + 1 WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, by],
    );
  }

  async setBillNo(id: string, billNo: string, by: string) {
    await this.db.query(
      `UPDATE roll_months SET bill_no = $3, status = 'BILLED', billed_at = now(), updated_by = $4, version = version + 1
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, billNo, by],
    );
  }

  async setTreasuryStatus(id: string, status: string, newStatus: string | null, by: string) {
    await this.db.query(
      `UPDATE roll_months SET treasury_status = $3, status = coalesce($4, status), updated_by = $5, version = version + 1
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, status, newStatus, by],
    );
  }
}
