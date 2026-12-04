/**
 * SQL for GR configuration (story 1.7): gr_adoptions, tenant_resolutions and the tenant's
 * rule_revisions they produce. State GRs are platform rows, read through the SECURITY DEFINER
 * function pp_list_government_resolutions(). Every query filters by tenant_id; RLS is the net.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { TenantGrUpsert } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";

export interface StateGrRow {
  id: string;
  gr_no: string;
  gr_date: string;
  subject_en: string;
  subject_mr: string | null;
  issuing_department: string | null;
  statewide_effective_from: string | null;
  gr_type: string;
  pay_commission: string | null;
  confidence: "READ" | "VERIFY";
  summary_en: string | null;
  note: string | null;
  revisions: {
    ruleKey: string;
    category: string | null;
    value: unknown;
    effectiveFrom: string;
    effectiveTo: string | null;
    confidence: string | null;
    note: string | null;
  }[];
  /** pay commissions this GR brings in (pay-commission master) */
  pay_commission_codes: string[];
}

export interface AdoptionRow {
  id: string;
  government_resolution_id: string;
  decision: "ADOPTED" | "DECLINED";
  effective_from: string | null;
  resolution_ref: string | null;
  resolution_date: string | null;
  reason: string | null;
  status: "PENDING_APPROVAL" | "ACTIVE" | "REJECTED" | "SUPERSEDED";
  source: "MANUAL" | "SEED";
  maker_id: string | null;
  checker_id: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_at: string;
  version: number;
}

export interface TenantGrRow {
  id: string;
  kind: "STATE_GR" | "LOCAL_RESOLUTION";
  gr_no: string;
  gr_date: string;
  subject_en: string;
  subject_mr: string | null;
  issuing_authority: string | null;
  gr_type: string;
  pay_commission: string | null;
  effective_from: string;
  effective_to: string | null;
  resolution_ref: string | null;
  resolution_date: string | null;
  summary_en: string | null;
  applies_categories: string[];
  applies_to: "NEW_CASES_ONLY" | "NEW_CASES_AND_EXISTING";
  revision_method: string | null;
  revision_multiplier: string | null;
  arrears_from: string | null;
  revised_ppo: boolean;
  rule_changes: {
    ruleKey: string;
    category?: string | null;
    value?: unknown;
    effectiveFrom?: string;
    effectiveTo?: string | null;
    note?: string;
  }[];
  status: "DRAFT" | "PENDING_APPROVAL" | "ACTIVE" | "REJECTED" | "SUPERSEDED" | "WITHDRAWN";
  revision_no: number;
  supersedes_id: string | null;
  maker_id: string | null;
  submitted_at: string | null;
  checker_id: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  version: number;
}

const D = (c: string) => `to_char(${c}, 'YYYY-MM-DD') AS ${c.replace(/^.*\./, "")}`;

const ADOPTION_COLS = `id, government_resolution_id, decision, ${D("effective_from")}, resolution_ref,
  ${D("resolution_date")}, reason, status, source, maker_id, checker_id, decided_at, decision_reason,
  created_at, version`;

const TGR_COLS = `id, kind, gr_no, ${D("gr_date")}, subject_en, subject_mr, issuing_authority, gr_type,
  pay_commission, ${D("effective_from")}, ${D("effective_to")}, resolution_ref, ${D("resolution_date")},
  summary_en, applies_categories, applies_to, revision_method, revision_multiplier::text AS revision_multiplier,
  ${D("arrears_from")}, revised_ppo, rule_changes, status, revision_no, supersedes_id, maker_id,
  submitted_at, checker_id, decided_at, decision_reason, version`;

@Injectable()
export class GrRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  stateGrs(): Promise<StateGrRow[]> {
    return this.db.query<StateGrRow>(
      `SELECT id, gr_no, ${D("gr_date")}, subject_en, subject_mr, issuing_department,
              ${D("statewide_effective_from")}, gr_type, pay_commission, confidence, summary_en, note,
              revisions, pay_commission_codes
         FROM pp_list_government_resolutions()`,
    );
  }

  adoptions(): Promise<AdoptionRow[]> {
    return this.db.query<AdoptionRow>(
      `SELECT ${ADOPTION_COLS} FROM gr_adoptions WHERE tenant_id = $1 ORDER BY created_at`,
      [this.t],
    );
  }

  async adoption(id: string): Promise<AdoptionRow | undefined> {
    return (
      await this.db.query<AdoptionRow>(
        `SELECT ${ADOPTION_COLS} FROM gr_adoptions WHERE tenant_id = $1 AND id = $2`,
        [this.t, id],
      )
    )[0];
  }

  async insertAdoption(a: {
    grId: string;
    decision: "ADOPTED" | "DECLINED";
    effectiveFrom: string | null;
    resolutionRef: string | null;
    resolutionDate: string | null;
    reason: string | null;
    impact: unknown;
    by: string;
  }): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO gr_adoptions (tenant_id, government_resolution_id, decision, effective_from,
         resolution_ref, resolution_date, reason, status, maker_id, impact, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING_APPROVAL',$8,$9::jsonb,$8,$8) RETURNING id`,
      [
        this.t,
        a.grId,
        a.decision,
        a.effectiveFrom,
        a.resolutionRef,
        a.resolutionDate,
        a.reason,
        a.by,
        JSON.stringify(a.impact ?? {}),
      ],
    );
    return r[0]!.id;
  }

  /** Approve: supersede the current ACTIVE adoption for the GR, then activate this one. */
  async approveAdoption(
    id: string,
    grId: string,
    version: number,
    by: string,
    reason: string | null,
  ): Promise<boolean> {
    await this.db.query(
      `UPDATE gr_adoptions SET status = 'SUPERSEDED', updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND government_resolution_id = $2 AND status = 'ACTIVE'`,
      [this.t, grId, by],
    );
    const r = await this.db.query<{ id: string }>(
      `UPDATE gr_adoptions SET status = 'ACTIVE', checker_id = $3, decided_at = now(),
              decision_reason = $5, updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING_APPROVAL' AND version = $4
        RETURNING id`,
      [this.t, id, by, version, reason],
    );
    return r.length === 1;
  }

  async rejectAdoption(id: string, version: number, by: string, reason: string): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE gr_adoptions SET status = 'REJECTED', checker_id = $3, decided_at = now(),
              decision_reason = $5, updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING_APPROVAL' AND version = $4
        RETURNING id`,
      [this.t, id, by, version, reason],
    );
    return r.length === 1;
  }

  // ---------------------------------------------------------------- tenant-recorded GRs

  tenantGrs(): Promise<TenantGrRow[]> {
    return this.db.query<TenantGrRow>(
      `SELECT ${TGR_COLS} FROM tenant_resolutions WHERE tenant_id = $1 ORDER BY gr_date DESC, created_at DESC`,
      [this.t],
    );
  }

  async tenantGr(id: string): Promise<TenantGrRow | undefined> {
    return (
      await this.db.query<TenantGrRow>(
        `SELECT ${TGR_COLS} FROM tenant_resolutions WHERE tenant_id = $1 AND id = $2`,
        [this.t, id],
      )
    )[0];
  }

  private grParams(g: TenantGrUpsert) {
    return [
      g.kind,
      g.grNo,
      g.grDate,
      g.subjectEn,
      g.subjectMr ?? null,
      g.issuingAuthority ?? null,
      g.grType,
      g.payCommission ?? null,
      g.effectiveFrom,
      g.effectiveTo ?? null,
      g.resolutionRef ?? null,
      g.resolutionDate ?? null,
      g.summaryEn ?? null,
      g.appliesCategories,
      g.appliesTo,
      g.revisionMethod ?? null,
      g.revisionMultiplier ?? null,
      g.arrearsFrom ?? null,
      g.revisedPpo,
      JSON.stringify(g.ruleChanges),
    ];
  }

  async insertTenantGr(
    g: TenantGrUpsert,
    by: string,
    supersedes: { id: string; revisionNo: number } | null,
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO tenant_resolutions (tenant_id, kind, gr_no, gr_date, subject_en, subject_mr,
         issuing_authority, gr_type, pay_commission, effective_from, effective_to, resolution_ref,
         resolution_date, summary_en, applies_categories, applies_to, revision_method,
         revision_multiplier, arrears_from, revised_ppo, rule_changes, status, revision_no,
         supersedes_id, maker_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,
               'DRAFT',$22,$23,$24,$24,$24)
       RETURNING id`,
      [
        this.t,
        ...this.grParams(g),
        supersedes ? supersedes.revisionNo + 1 : 1,
        supersedes?.id ?? null,
        by,
      ],
    );
    return r[0]!.id;
  }

  async updateTenantGr(
    id: string,
    g: TenantGrUpsert,
    version: number,
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE tenant_resolutions SET kind=$3, gr_no=$4, gr_date=$5, subject_en=$6, subject_mr=$7,
         issuing_authority=$8, gr_type=$9, pay_commission=$10, effective_from=$11, effective_to=$12,
         resolution_ref=$13, resolution_date=$14, summary_en=$15, applies_categories=$16, applies_to=$17,
         revision_method=$18, revision_multiplier=$19, arrears_from=$20, revised_ppo=$21,
         rule_changes=$22::jsonb, maker_id=$24, updated_by=$24, version = version + 1
       WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT' AND version = $23 RETURNING id`,
      [this.t, id, ...this.grParams(g), version, by],
    );
    return r.length === 1;
  }

  async setTenantGrStatus(
    id: string,
    from: string[],
    to: string,
    version: number,
    by: string,
    extra: { checker?: boolean; reason?: string | null; submitted?: boolean } = {},
  ): Promise<boolean> {
    const r = await this.db.query<{ id: string }>(
      `UPDATE tenant_resolutions SET status = $3, updated_by = $5, version = version + 1,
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

  async markSuperseded(id: string, by: string): Promise<void> {
    await this.db.query(
      `UPDATE tenant_resolutions SET status = 'SUPERSEDED', updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE'`,
      [this.t, id, by],
    );
  }

  // ---------------------------------------------------------------- tenant rule_revisions

  activeOverrides(): Promise<
    {
      id: string;
      rule_key: string;
      category: string | null;
      effective_from: string;
      effective_to: string | null;
      used: boolean;
      tenant_resolution_id: string | null;
    }[]
  > {
    return this.db.query(
      `SELECT id, rule_key, category, ${D("effective_from")}, ${D("effective_to")}, used,
              tenant_resolution_id
         FROM rule_revisions WHERE tenant_id = $1 AND status = 'ACTIVE'`,
      [this.t],
    );
  }

  async supersedeRevision(id: string, by: string): Promise<void> {
    await this.db.query(
      `UPDATE rule_revisions SET status = 'SUPERSEDED', updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, by],
    );
  }

  /** Hands over from an earlier override: its period ends the day before the new one starts. */
  async endRevision(id: string, effectiveTo: string, by: string): Promise<void> {
    await this.db.query(
      `UPDATE rule_revisions SET effective_to = $3, updated_by = $4, version = version + 1
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, effectiveTo, by],
    );
  }

  async insertRevision(r: {
    ruleKey: string;
    category: string | null;
    value: unknown;
    grRef: string;
    grDate: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    makerId: string | null;
    checkerId: string;
    notes: string | null;
    tenantResolutionId: string;
  }): Promise<string> {
    const x = await this.db.query<{ id: string }>(
      `INSERT INTO rule_revisions (tenant_id, rule_key, category, value, gr_ref, gr_date, effective_from,
         effective_to, status, maker_id, checker_id, notes, tenant_resolution_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,'ACTIVE',$9,$10,$11,$12,$10,$10) RETURNING id`,
      [
        this.t,
        r.ruleKey,
        r.category,
        r.value === null ? null : JSON.stringify(r.value),
        r.grRef,
        r.grDate,
        r.effectiveFrom,
        r.effectiveTo,
        r.makerId,
        r.checkerId,
        r.notes,
        r.tenantResolutionId,
      ],
    );
    return x[0]!.id;
  }
}
