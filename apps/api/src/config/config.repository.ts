/**
 * SQL for the tenant configuration tables owned by the config module: tenant_profile,
 * departments, offices, designations, signatories, number_series, issued_numbers,
 * cycle_settings. Every query filters by tenant_id explicitly; RLS is the safety net (ADR-002).
 */
import { Inject, Injectable } from "@nestjs/common";
import type { NumberSeriesResetPolicy } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";

export interface ProfileRow {
  product_name_en: string | null;
  product_name_mr: string | null;
  fy_start_month: number;
  payment_route: string;
  bill_template: string;
  payment_file_format: string;
  details: Record<string, unknown>;
  version: number;
}

export interface MasterRow {
  id: string;
  code: string;
  name_en: string;
  name_mr: string | null;
  parent_id: string | null;
  active: boolean;
  version: number;
  type?: string;
}

export interface DesignationRow {
  id: string;
  code: string;
  name_en: string;
  name_mr: string | null;
  group: "A" | "B" | "C" | "D";
  is_approver: boolean;
  superannuation_age_override: number | null;
  active: boolean;
  version: number;
}

export interface SignatoryRow {
  id: string;
  purpose: string;
  designation_id: string;
  designation_name: string;
  name_en: string;
  name_mr: string | null;
  from_date: string;
  to_date: string | null;
}

export interface NumberSeriesRow {
  id: string;
  doc_type: string;
  pattern: string;
  reset_policy: NumberSeriesResetPolicy;
  current_value: string; // bigint
  period_key: string;
  pending_pattern: string | null;
  pending_reset_policy: NumberSeriesResetPolicy | null;
  pending_reason: string | null;
  pending_by: string | null;
  pending_by_name: string | null;
  pending_at: Date | null;
  version: number;
}

export interface CycleRow {
  open_day: number;
  cutoff_day: number;
  lump_sum_routing: string;
  treasury_mode: string;
  bank_file_format: string;
  lc_due_month: number;
  lc_grace_months: number | null;
  lc_exempt_first_months: number | null;
  auto_detach: boolean;
  version: number;
}

export type MasterTable = "departments" | "offices";

const NS_SELECT = `
  SELECT n.id, n.doc_type, n.pattern, n.reset_policy, n.current_value::text AS current_value,
         n.period_key, n.pending_pattern, n.pending_reset_policy, n.pending_reason, n.pending_by,
         u.name AS pending_by_name, n.pending_at, n.version
    FROM number_series n
    LEFT JOIN users u ON u.id = n.pending_by AND u.tenant_id = n.tenant_id`;

@Injectable()
export class ConfigRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  // ---- tenant shell (tenants table is reached through SECURITY DEFINER functions) ----

  async tenantBranding(): Promise<{
    code: string;
    branding: Record<string, unknown>;
    version: number;
    type: string;
    district: string | null;
  } | null> {
    const r = await this.db.query<{
      code: string;
      branding: Record<string, unknown>;
      version: number;
      type: string;
      district: string | null;
    }>("SELECT code, branding, version, type, district FROM pp_tenant_branding()");
    return r[0] ?? null;
  }

  async setBranding(colours: Record<string, string>, expected: number, by: string) {
    const r = await this.db.query<{ v: number | null }>(
      "SELECT pp_tenant_set_branding($1::jsonb, $2, $3) AS v",
      [JSON.stringify(colours), expected, by],
    );
    return r[0]?.v ?? null;
  }

  // ---- profile ----

  async profile(): Promise<ProfileRow | null> {
    const r = await this.db.query<ProfileRow>(
      `SELECT product_name_en, product_name_mr, fy_start_month, payment_route, bill_template,
              payment_file_format, details, version
         FROM tenant_profile WHERE tenant_id = $1`,
      [this.t],
    );
    return r[0] ?? null;
  }

  async updateProfile(
    p: {
      productNameEn: string;
      productNameMr: string | null;
      fyStartMonth: number;
      details: Record<string, unknown>;
    },
    expected: number,
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE tenant_profile
          SET product_name_en = $2, product_name_mr = $3, fy_start_month = $4, details = $5::jsonb,
              updated_at = now(), updated_by = $6, version = version + 1
        WHERE tenant_id = $1 AND version = $7
        RETURNING id`,
      [
        this.t,
        p.productNameEn,
        p.productNameMr,
        p.fyStartMonth,
        JSON.stringify(p.details),
        by,
        expected,
      ],
    );
    return r.length === 1;
  }

  // ---- departments and offices ----

  async listMasters(table: MasterTable): Promise<MasterRow[]> {
    const extra = table === "offices" ? ", type" : "";
    return this.db.query<MasterRow>(
      `SELECT id, code, name_en, name_mr, parent_id, active, version${extra}
         FROM ${table} WHERE tenant_id = $1 ORDER BY active DESC, code`,
      [this.t],
    );
  }

  async findMaster(table: MasterTable, id: string): Promise<MasterRow | null> {
    const extra = table === "offices" ? ", type" : "";
    const r = await this.db.query<MasterRow>(
      `SELECT id, code, name_en, name_mr, parent_id, active, version${extra}
         FROM ${table} WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  async insertMaster(
    table: MasterTable,
    m: {
      id: string;
      code: string;
      nameEn: string;
      nameMr: string | null;
      parentId: string | null;
      active: boolean;
      type?: string;
    },
    by: string,
  ): Promise<void> {
    if (table === "offices") {
      await this.db.query(
        `INSERT INTO offices (id, tenant_id, code, name_en, name_mr, type, parent_id, active, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
        [m.id, this.t, m.code, m.nameEn, m.nameMr, m.type, m.parentId, m.active, by],
      );
    } else {
      await this.db.query(
        `INSERT INTO departments (id, tenant_id, code, name_en, name_mr, parent_id, active, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [m.id, this.t, m.code, m.nameEn, m.nameMr, m.parentId, m.active, by],
      );
    }
  }

  async updateMaster(
    table: MasterTable,
    id: string,
    m: {
      code: string;
      nameEn: string;
      nameMr: string | null;
      parentId: string | null;
      active: boolean;
      type?: string;
    },
    expected: number,
    by: string,
  ): Promise<boolean> {
    const params: unknown[] = [
      this.t,
      id,
      m.code,
      m.nameEn,
      m.nameMr,
      m.parentId,
      m.active,
      by,
      expected,
    ];
    let typeSet = "";
    if (table === "offices") {
      params.push(m.type);
      typeSet = ", type = $10";
    }
    const r = await this.db.query(
      `UPDATE ${table}
          SET code = $3, name_en = $4, name_mr = $5, parent_id = $6, active = $7${typeSet},
              updated_at = now(), updated_by = $8, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND version = $9
        RETURNING id`,
      params,
    );
    return r.length === 1;
  }

  /** Same-tenant ids among `ids` in the table (array FKs cannot be declared). */
  async existingIds(table: MasterTable | "designations", ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const r = await this.db.query<{ id: string }>(
      `SELECT id FROM ${table} WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
      [this.t, ids],
    );
    return new Set(r.map((x) => x.id));
  }

  // ---- designations ----

  listDesignations(): Promise<DesignationRow[]> {
    return this.db.query<DesignationRow>(
      `SELECT id, code, name_en, name_mr, "group", is_approver, superannuation_age_override, active, version
         FROM designations WHERE tenant_id = $1 ORDER BY active DESC, "group", code`,
      [this.t],
    );
  }

  async findDesignation(id: string): Promise<DesignationRow | null> {
    const r = await this.db.query<DesignationRow>(
      `SELECT id, code, name_en, name_mr, "group", is_approver, superannuation_age_override, active, version
         FROM designations WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  async insertDesignation(
    d: {
      id: string;
      code: string;
      nameEn: string;
      nameMr: string | null;
      group: string;
      isApprover: boolean;
      superannuationAgeOverride: number | null;
      active: boolean;
    },
    by: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO designations (id, tenant_id, code, name_en, name_mr, "group", is_approver,
                                 superannuation_age_override, active, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
      [
        d.id,
        this.t,
        d.code,
        d.nameEn,
        d.nameMr,
        d.group,
        d.isApprover,
        d.superannuationAgeOverride,
        d.active,
        by,
      ],
    );
  }

  async updateDesignation(
    id: string,
    d: {
      code: string;
      nameEn: string;
      nameMr: string | null;
      group: string;
      isApprover: boolean;
      superannuationAgeOverride: number | null;
      active: boolean;
    },
    expected: number,
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE designations
          SET code = $3, name_en = $4, name_mr = $5, "group" = $6, is_approver = $7,
              superannuation_age_override = $8, active = $9,
              updated_at = now(), updated_by = $10, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND version = $11
        RETURNING id`,
      [
        this.t,
        id,
        d.code,
        d.nameEn,
        d.nameMr,
        d.group,
        d.isApprover,
        d.superannuationAgeOverride,
        d.active,
        by,
        expected,
      ],
    );
    return r.length === 1;
  }

  // ---- signatories ----

  listSignatories(): Promise<SignatoryRow[]> {
    return this.db.query<SignatoryRow>(
      `SELECT s.id, s.purpose, s.designation_id, d.name_en AS designation_name, s.name_en, s.name_mr,
              s.from_date::text AS from_date, s.to_date::text AS to_date
         FROM signatories s JOIN designations d ON d.id = s.designation_id AND d.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1
        ORDER BY s.purpose, s.from_date DESC`,
      [this.t],
    );
  }

  async findSignatory(id: string): Promise<SignatoryRow | null> {
    const r = await this.db.query<SignatoryRow>(
      `SELECT s.id, s.purpose, s.designation_id, '' AS designation_name, s.name_en, s.name_mr,
              s.from_date::text AS from_date, s.to_date::text AS to_date
         FROM signatories s WHERE s.tenant_id = $1 AND s.id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  async insertSignatory(
    s: {
      id: string;
      purpose: string;
      designationId: string;
      nameEn: string;
      nameMr: string | null;
      fromDate: string;
      toDate: string | null;
    },
    by: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO signatories (id, tenant_id, purpose, designation_id, name_en, name_mr, from_date, to_date,
                                created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
      [s.id, this.t, s.purpose, s.designationId, s.nameEn, s.nameMr, s.fromDate, s.toDate, by],
    );
  }

  async endSignatory(id: string, toDate: string, by: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE signatories SET to_date = $3, updated_at = now(), updated_by = $4, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND from_date <= $3 AND (to_date IS NULL OR to_date >= $3)
        RETURNING id`,
      [this.t, id, toDate, by],
    );
    return r.length === 1;
  }

  // ---- number series ----

  listNumberSeries(): Promise<NumberSeriesRow[]> {
    return this.db.query<NumberSeriesRow>(
      `${NS_SELECT} WHERE n.tenant_id = $1 ORDER BY n.doc_type`,
      [this.t],
    );
  }

  async findNumberSeries(id: string): Promise<NumberSeriesRow | null> {
    const r = await this.db.query<NumberSeriesRow>(
      `${NS_SELECT} WHERE n.tenant_id = $1 AND n.id = $2`,
      [this.t, id],
    );
    return r[0] ?? null;
  }

  async proposeNumberSeries(
    id: string,
    p: { pattern: string; resetPolicy: string; reason: string },
    expected: number,
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE number_series
          SET pending_pattern = $3, pending_reset_policy = $4, pending_reason = $5, pending_by = $6,
              pending_at = now(), updated_at = now(), updated_by = $6, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND version = $7
        RETURNING id`,
      [this.t, id, p.pattern, p.resetPolicy, p.reason, by, expected],
    );
    return r.length === 1;
  }

  /** Applies (approve) or drops (reject) the pending change. */
  async decideNumberSeries(
    id: string,
    approve: boolean,
    expected: number,
    by: string,
  ): Promise<boolean> {
    const apply = approve ? "pattern = pending_pattern, reset_policy = pending_reset_policy," : "";
    const r = await this.db.query(
      `UPDATE number_series
          SET ${apply}
              pending_pattern = NULL, pending_reset_policy = NULL, pending_reason = NULL,
              pending_by = NULL, pending_at = NULL,
              updated_at = now(), updated_by = $3, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND version = $4 AND pending_pattern IS NOT NULL
        RETURNING id`,
      [this.t, id, by, expected],
    );
    return r.length === 1;
  }

  /** Row-locks the series for an atomic increment. */
  async lockSeries(docType: string): Promise<NumberSeriesRow | null> {
    const r = await this.db.query<NumberSeriesRow>(
      `SELECT n.id, n.doc_type, n.pattern, n.reset_policy, n.current_value::text AS current_value,
              n.period_key, NULL AS pending_pattern, NULL AS pending_reset_policy, NULL AS pending_reason,
              NULL AS pending_by, NULL AS pending_by_name, NULL AS pending_at, n.version
         FROM number_series n WHERE n.tenant_id = $1 AND n.doc_type = $2 FOR UPDATE`,
      [this.t, docType],
    );
    return r[0] ?? null;
  }

  async advanceSeries(
    id: string,
    value: number,
    periodKey: string,
    by: string | null,
  ): Promise<void> {
    await this.db.query(
      `UPDATE number_series SET current_value = $3, period_key = $4, updated_at = now(), updated_by = $5
        WHERE tenant_id = $1 AND id = $2`,
      [this.t, id, value, periodKey, by],
    );
  }

  async recordIssued(n: {
    id: string;
    docType: string;
    number: string;
    seq: number;
    periodKey: string;
    entityType: string | null;
    entityId: string | null;
    by: string | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO issued_numbers (id, tenant_id, doc_type, number, seq, period_key, entity_type, entity_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [n.id, this.t, n.docType, n.number, n.seq, n.periodKey, n.entityType, n.entityId, n.by],
    );
  }

  // ---- cycle settings ----

  async cycle(): Promise<CycleRow | null> {
    const r = await this.db.query<CycleRow>(
      `SELECT open_day, cutoff_day, lump_sum_routing, treasury_mode, bank_file_format, lc_due_month,
              lc_grace_months, lc_exempt_first_months, auto_detach, version
         FROM cycle_settings WHERE tenant_id = $1`,
      [this.t],
    );
    return r[0] ?? null;
  }

  async updateCycle(c: Omit<CycleRow, "version">, expected: number, by: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE cycle_settings
          SET open_day = $2, cutoff_day = $3, lump_sum_routing = $4, treasury_mode = $5,
              bank_file_format = $6, lc_due_month = $7, lc_grace_months = $8,
              lc_exempt_first_months = $9, auto_detach = $10,
              updated_at = now(), updated_by = $11, version = version + 1
        WHERE tenant_id = $1 AND version = $12
        RETURNING id`,
      [
        this.t,
        c.open_day,
        c.cutoff_day,
        c.lump_sum_routing,
        c.treasury_mode,
        c.bank_file_format,
        c.lc_due_month,
        c.lc_grace_months,
        c.lc_exempt_first_months,
        c.auto_detach,
        by,
        expected,
      ],
    );
    return r.length === 1;
  }

  // ---- GR register ----

  governmentResolutions() {
    return this.db.query<{
      id: string;
      gr_no: string;
      gr_date: string;
      subject_en: string;
      subject_mr: string | null;
      issuing_department: string | null;
      statewide_effective_from: string | null;
      rule_keys: string[];
    }>(
      `SELECT id, gr_no, gr_date::text AS gr_date, subject_en, subject_mr, issuing_department,
              statewide_effective_from::text AS statewide_effective_from, rule_keys
         FROM pp_list_government_resolutions()`,
    );
  }
}
