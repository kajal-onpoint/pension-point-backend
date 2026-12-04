/**
 * SQL for the pay-commission master: state commissions (platform rows, read through the SECURITY
 * DEFINER function pp_list_pay_commissions()) and tenant_pay_commissions (RLS, maker-checker).
 */
import { Inject, Injectable } from "@nestjs/common";
import type { PayLevel } from "@pp/rules-engine";
import type { PayConcordanceRowView, TenantPayCommissionUpsert } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";

export interface StatePayRow {
  id: string;
  code: string;
  name_en: string;
  name_mr: string | null;
  structure_type: "SCALE" | "PAY_BAND_GP" | "PAY_MATRIX";
  effective_from: string;
  effective_to: string | null;
  gr_id: string | null;
  gr_no: string | null;
  gr_date: string | null;
  confidence: "READ" | "VERIFY";
  note: string | null;
  fitment: { factor: number; round_up_to?: number | null } | null;
  concordance_from: string | null;
  concordance: { from_level: string; to_level: string }[];
  levels: PayLevel[];
}

export type TenantPayStatus =
  "DRAFT" | "PENDING_APPROVAL" | "ACTIVE" | "REJECTED" | "SUPERSEDED" | "WITHDRAWN";

export interface TenantPayRow extends Omit<StatePayRow, "gr_id" | "gr_no" | "confidence"> {
  gr_ref: string | null;
  status: TenantPayStatus;
  supersedes_id: string | null;
  maker_id: string | null;
  submitted_at: string | null;
  checker_id: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  version: number;
}

const D = (c: string) => `to_char(${c}, 'YYYY-MM-DD') AS ${c.replace(/^.*\./, "")}`;

const TENANT_COLS = `id, code, name_en, name_mr, structure_type, ${D("effective_from")}, ${D("effective_to")},
  gr_ref, ${D("gr_date")}, note, fitment, concordance_from, concordance, levels, status, supersedes_id,
  maker_id, submitted_at, checker_id, decided_at, decision_reason, version`;

@Injectable()
export class PayCommissionRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  concordanceReference(): Promise<PayConcordanceRowView[]> {
    return this.db.query<PayConcordanceRowView>(
      `SELECT sn,
              pc4_scale AS "pc4Scale",
              pc5_grade AS "pc5Grade",
              pc5_scale AS "pc5Scale",
              pc6_pay_band AS "pc6PayBand",
              pc6_band_range AS "pc6BandRange",
              pc6_grade_pay AS "pc6GradePay",
              pc7_level AS "pc7Level",
              pc7_pay_range AS "pc7PayRange",
              level_by_commission AS "levelByCommission"
         FROM pp_list_pay_concordance_reference()`,
    );
  }

  statePay(): Promise<StatePayRow[]> {
    return this.db.query<StatePayRow>(
      `SELECT id, code, name_en, name_mr, structure_type, ${D("effective_from")}, ${D("effective_to")},
              gr_id, gr_no, ${D("gr_date")}, confidence, note, fitment, concordance_from, concordance, levels
         FROM pp_list_pay_commissions()`,
    );
  }

  /** gr_id → the tenant's effective date, for every ACTIVE ADOPTED GR. */
  async adoptedGrs(): Promise<Map<string, string>> {
    const rows = await this.db.query<{ gr_id: string; effective_from: string }>(
      `SELECT government_resolution_id::text AS gr_id, ${D("effective_from")}
         FROM gr_adoptions WHERE tenant_id = $1 AND status = 'ACTIVE' AND decision = 'ADOPTED'`,
      [this.t],
    );
    return new Map(rows.map((r) => [r.gr_id, r.effective_from]));
  }

  tenantPay(): Promise<TenantPayRow[]> {
    return this.db.query<TenantPayRow>(
      `SELECT ${TENANT_COLS} FROM tenant_pay_commissions WHERE tenant_id = $1
        ORDER BY effective_from, created_at`,
      [this.t],
    );
  }

  async tenantPayById(id: string): Promise<TenantPayRow | undefined> {
    return (
      await this.db.query<TenantPayRow>(
        `SELECT ${TENANT_COLS} FROM tenant_pay_commissions WHERE tenant_id = $1 AND id = $2`,
        [this.t, id],
      )
    )[0];
  }

  private params(p: TenantPayCommissionUpsert) {
    return [
      p.code,
      p.nameEn,
      p.nameMr ?? null,
      p.structureType,
      p.effectiveFrom,
      p.effectiveTo ?? null,
      p.grRef ?? null,
      p.grDate ?? null,
      p.note ?? null,
      p.fitment ? JSON.stringify(p.fitment) : null,
      p.concordanceFrom ?? null,
      JSON.stringify(p.concordance),
      JSON.stringify(p.levels),
    ];
  }

  async insert(
    p: TenantPayCommissionUpsert,
    by: string,
    supersedes: string | null,
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO tenant_pay_commissions (tenant_id, code, name_en, name_mr, structure_type,
         effective_from, effective_to, gr_ref, gr_date, note, fitment, concordance_from, concordance,
         levels, status, supersedes_id, maker_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13::jsonb,$14::jsonb,'DRAFT',$15,$16,$16,$16)
       RETURNING id`,
      [this.t, ...this.params(p), supersedes, by],
    );
    return r[0]!.id;
  }

  async update(
    id: string,
    p: TenantPayCommissionUpsert,
    version: number,
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE tenant_pay_commissions SET code = $3, name_en = $4, name_mr = $5, structure_type = $6,
              effective_from = $7, effective_to = $8, gr_ref = $9, gr_date = $10, note = $11,
              fitment = $12::jsonb, concordance_from = $13, concordance = $14::jsonb, levels = $15::jsonb,
              updated_by = $16, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT' AND version = $17 RETURNING id`,
      [this.t, id, ...this.params(p), by, version],
    );
    return r.length === 1;
  }

  async setStatus(
    id: string,
    from: string[],
    to: TenantPayStatus,
    version: number,
    by: string,
    extra: { checker?: boolean; reason?: string | null; submitted?: boolean } = {},
  ): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE tenant_pay_commissions SET status = $3, updated_by = $5, version = version + 1,
              checker_id = CASE WHEN $6 THEN $5 ELSE checker_id END,
              decided_at = CASE WHEN $6 THEN now() ELSE decided_at END,
              decision_reason = CASE WHEN $6 THEN $7 ELSE decision_reason END,
              submitted_at = CASE WHEN $8 THEN now() ELSE submitted_at END,
              maker_id = CASE WHEN $8 THEN $5 ELSE maker_id END
        WHERE tenant_id = $1 AND id = $2 AND status = ANY($4::text[]) AND version = $9 RETURNING id`,
      [
        this.t,
        id,
        to,
        from,
        by,
        extra.checker ?? false,
        extra.reason ?? null,
        extra.submitted ?? false,
        version,
      ],
    );
    return r.length === 1;
  }

  /** Before a new version of a code goes ACTIVE, the current ACTIVE one is superseded. */
  async supersedeActive(code: string, by: string): Promise<void> {
    await this.db.query(
      `UPDATE tenant_pay_commissions SET status = 'SUPERSEDED', updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND code = $2 AND status = 'ACTIVE'`,
      [this.t, code, by],
    );
  }
}
