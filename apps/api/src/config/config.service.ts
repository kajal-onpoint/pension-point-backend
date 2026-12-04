/**
 * Tenant admin configuration (stories 1.1-1.3): corporation profile and branding, signatories,
 * organisation masters, number series with maker-checker and safe increment, monthly cycle
 * settings, and the read-only GR register. Every change is audited (CLAUDE.md §2.6).
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  formatNumber,
  resetPeriodKey,
  validatePattern,
  type CycleSettingsView,
  type DepartmentView,
  type DesignationView,
  type GovernmentResolutionView,
  type NumberSeriesResetPolicy,
  type NumberSeriesView,
  type OfficeView,
  type ProfileDetails,
  type ProfileUpdate,
  type SignatoryView,
  type TenantProfileView,
} from "@pp/shared";
import { AuditService } from "../audit/audit.service";
import {
  badRequest,
  conflict,
  forbidden,
  isFkViolation,
  isUniqueViolation,
  istDate,
  notFound,
} from "../auth/errors";
import { uuidv7 } from "../auth/ids";
import { CLOCK, type Clock } from "../auth/ports";
import {
  ConfigRepository,
  type DesignationRow,
  type MasterRow,
  type MasterTable,
  type NumberSeriesRow,
} from "./config.repository";

const EXCLUSION_VIOLATION = "23P01";
const isExclusion = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  (err as { code?: string }).code === EXCLUSION_VIOLATION;

/** details jsonb (snake_case, shared with the seed) ⇄ API (camelCase). */
const DETAIL_KEYS: [keyof ProfileDetails, string][] = [
  ["addressEn", "address_en"],
  ["addressMr", "address_mr"],
  ["phone", "phone"],
  ["email", "email"],
  ["website", "website"],
  ["ddoCode", "ddo_code"],
  ["treasury", "treasury"],
  ["subTreasury", "sub_treasury"],
  ["headOfAccount", "head_of_account"],
  ["outwardNoFormat", "outward_no_format"],
  ["letterheadLine", "letterhead_line"],
];

function detailsFromDb(d: Record<string, unknown>): ProfileDetails {
  const out: Record<string, string | null> = {};
  for (const [api, db] of DETAIL_KEYS) {
    const v = d[db];
    // Older seeds keep head_of_account as {note}; show the note until an admin replaces it.
    if (v && typeof v === "object" && "note" in v) out[api] = String((v as { note: unknown }).note);
    else out[api] = typeof v === "string" ? v : null;
  }
  return out as ProfileDetails;
}

function detailsToDb(
  d: ProfileDetails,
  previous: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...previous };
  for (const [api, db] of DETAIL_KEYS) {
    const v = d[api];
    if (v === undefined || v === null || v === "") delete out[db];
    else out[db] = v;
  }
  return out;
}

const masterView = (r: MasterRow): DepartmentView => ({
  id: r.id,
  code: r.code,
  nameEn: r.name_en,
  nameMr: r.name_mr,
  parentId: r.parent_id,
  active: r.active,
  version: r.version,
});

const designationView = (r: DesignationRow): DesignationView => ({
  id: r.id,
  code: r.code,
  nameEn: r.name_en,
  nameMr: r.name_mr,
  group: r.group,
  isApprover: r.is_approver,
  superannuationAgeOverride: r.superannuation_age_override,
  active: r.active,
  version: r.version,
});

export interface IssuedNumber {
  number: string;
  seq: number;
}

@Injectable()
export class ConfigService {
  constructor(
    @Inject(ConfigRepository) private readonly repo: ConfigRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private today(): string {
    return istDate(this.clock.now());
  }

  private async tenantCode(): Promise<string> {
    return (await this.repo.tenantBranding())?.code ?? "";
  }

  // ---------------------------------------------------------------- profile and branding

  async profile(tenant: {
    code: string;
    nameEn: string;
    nameMr: string;
    status: string;
  }): Promise<TenantProfileView> {
    // One connection per request transaction: queries run one after another.
    const p = await this.repo.profile();
    const b = await this.repo.tenantBranding();
    if (!p || !b) throw notFound();
    const { primary, secondary, accent, accent2, background, logo } = b.branding as Record<
      string,
      string | undefined
    >;
    return {
      tenantCode: tenant.code,
      nameEn: tenant.nameEn,
      nameMr: tenant.nameMr,
      type: b.type,
      district: b.district,
      status: tenant.status,
      productNameEn: p.product_name_en,
      productNameMr: p.product_name_mr,
      fyStartMonth: p.fy_start_month,
      paymentRoute: p.payment_route,
      billTemplate: p.bill_template,
      paymentFileFormat: p.payment_file_format,
      details: detailsFromDb(p.details),
      version: p.version,
      branding: {
        primary: primary ?? "#0A3A5E",
        secondary: secondary ?? "#0A6BA8",
        accent: accent ?? "#F5C518",
        accent2: accent2 ?? "#E8792B",
        background: background ?? "#F6F4EE",
        logo: logo ?? null,
      },
      brandingVersion: b.version,
    };
  }

  async updateProfile(by: string, input: ProfileUpdate): Promise<void> {
    const before = await this.repo.profile();
    if (!before) throw notFound();
    const details = detailsToDb(input.details, before.details);
    const ok = await this.repo.updateProfile(
      {
        productNameEn: input.productNameEn,
        productNameMr: input.productNameMr ?? null,
        fyStartMonth: input.fyStartMonth,
        details,
      },
      input.version,
      by,
    );
    if (!ok) throw conflict("common.staleVersion");
    await this.audit.record({
      action: "config.profile_updated",
      entityType: "tenant_profile",
      before: {
        productNameEn: before.product_name_en,
        productNameMr: before.product_name_mr,
        fyStartMonth: before.fy_start_month,
        details: before.details,
      },
      after: {
        productNameEn: input.productNameEn,
        productNameMr: input.productNameMr ?? null,
        fyStartMonth: input.fyStartMonth,
        details,
      },
    });
  }

  async updateBranding(
    by: string,
    colours: Record<string, string>,
    version: number,
    reason: string,
  ): Promise<number> {
    const before = await this.repo.tenantBranding();
    const v = await this.repo.setBranding(colours, version, by);
    if (v === null) throw conflict("common.staleVersion");
    await this.audit.record({
      action: "config.branding_updated",
      entityType: "tenant",
      before: before?.branding ?? null,
      after: colours,
      reason,
    });
    return v;
  }

  // ---------------------------------------------------------------- signatories

  async listSignatories(): Promise<SignatoryView[]> {
    return (await this.repo.listSignatories()).map((s) => ({
      id: s.id,
      purpose: s.purpose as SignatoryView["purpose"],
      designationId: s.designation_id,
      designationName: s.designation_name,
      nameEn: s.name_en,
      nameMr: s.name_mr,
      fromDate: s.from_date,
      toDate: s.to_date,
    }));
  }

  async createSignatory(
    by: string,
    input: {
      purpose: string;
      designationId: string;
      nameEn: string;
      nameMr?: string | null | undefined;
      fromDate: string;
      toDate?: string | null | undefined;
    },
  ): Promise<string> {
    const id = uuidv7();
    try {
      await this.repo.insertSignatory(
        { ...input, id, nameMr: input.nameMr ?? null, toDate: input.toDate ?? null },
        by,
      );
    } catch (err) {
      if (isFkViolation(err)) throw badRequest("config.unknownDesignation");
      if (isExclusion(err)) throw conflict("config.signatory.overlap");
      throw err;
    }
    await this.audit.record({
      action: "config.signatory_added",
      entityType: "signatory",
      entityId: id,
      after: input,
    });
    return id;
  }

  async endSignatory(by: string, id: string, toDate: string, reason: string): Promise<void> {
    const before = await this.repo.findSignatory(id);
    if (!before) throw notFound();
    if (!(await this.repo.endSignatory(id, toDate, by))) {
      throw badRequest("config.signatory.invalidEndDate");
    }
    await this.audit.record({
      action: "config.signatory_ended",
      entityType: "signatory",
      entityId: id,
      before: { toDate: before.to_date },
      after: { toDate },
      reason,
    });
  }

  // ---------------------------------------------------------------- departments / offices

  async listMasters(table: "departments"): Promise<DepartmentView[]>;
  async listMasters(table: "offices"): Promise<OfficeView[]>;
  async listMasters(table: MasterTable): Promise<DepartmentView[] | OfficeView[]> {
    const rows = await this.repo.listMasters(table);
    return rows.map((r) =>
      table === "offices" ? { ...masterView(r), type: r.type! } : masterView(r),
    );
  }

  async createMaster(
    by: string,
    table: MasterTable,
    input: {
      code: string;
      nameEn: string;
      nameMr?: string | null | undefined;
      parentId?: string | null | undefined;
      active: boolean;
      type?: string;
    },
  ): Promise<string> {
    const id = uuidv7();
    const row = { ...input, id, nameMr: input.nameMr ?? null, parentId: input.parentId ?? null };
    try {
      await this.repo.insertMaster(table, row, by);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("config.codeTaken");
      if (isFkViolation(err)) throw badRequest("config.unknownParent");
      throw err;
    }
    await this.audit.record({
      action: `config.${singular(table)}_created`,
      entityType: singular(table),
      entityId: id,
      after: row,
    });
    return id;
  }

  async updateMaster(
    by: string,
    table: MasterTable,
    id: string,
    input: {
      code: string;
      nameEn: string;
      nameMr?: string | null | undefined;
      parentId?: string | null | undefined;
      active: boolean;
      type?: string;
      version: number;
    },
  ): Promise<void> {
    const before = await this.repo.findMaster(table, id);
    if (!before) throw notFound();
    if (input.parentId === id) throw badRequest("config.parentIsSelf");
    const row = { ...input, nameMr: input.nameMr ?? null, parentId: input.parentId ?? null };
    let ok: boolean;
    try {
      ok = await this.repo.updateMaster(table, id, row, input.version, by);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("config.codeTaken");
      if (isFkViolation(err)) throw badRequest("config.unknownParent");
      throw err;
    }
    if (!ok) throw conflict("common.staleVersion");
    await this.audit.record({
      action: `config.${singular(table)}_updated`,
      entityType: singular(table),
      entityId: id,
      before,
      after: row,
    });
  }

  // ---------------------------------------------------------------- designations

  async listDesignations(): Promise<DesignationView[]> {
    return (await this.repo.listDesignations()).map(designationView);
  }

  async createDesignation(
    by: string,
    input: {
      code: string;
      nameEn: string;
      nameMr?: string | null | undefined;
      group: string;
      isApprover: boolean;
      superannuationAgeOverride?: number | null | undefined;
      active: boolean;
    },
  ): Promise<string> {
    const id = uuidv7();
    const row = {
      ...input,
      id,
      nameMr: input.nameMr ?? null,
      superannuationAgeOverride: input.superannuationAgeOverride ?? null,
    };
    try {
      await this.repo.insertDesignation(row, by);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("config.codeTaken");
      throw err;
    }
    await this.audit.record({
      action: "config.designation_created",
      entityType: "designation",
      entityId: id,
      after: row,
    });
    return id;
  }

  async updateDesignation(
    by: string,
    id: string,
    input: {
      code: string;
      nameEn: string;
      nameMr?: string | null | undefined;
      group: string;
      isApprover: boolean;
      superannuationAgeOverride?: number | null | undefined;
      active: boolean;
      version: number;
    },
  ): Promise<void> {
    const before = await this.repo.findDesignation(id);
    if (!before) throw notFound();
    const row = {
      ...input,
      nameMr: input.nameMr ?? null,
      superannuationAgeOverride: input.superannuationAgeOverride ?? null,
    };
    let ok: boolean;
    try {
      ok = await this.repo.updateDesignation(id, row, input.version, by);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("config.codeTaken");
      throw err;
    }
    if (!ok) throw conflict("common.staleVersion");
    await this.audit.record({
      action: "config.designation_updated",
      entityType: "designation",
      entityId: id,
      before,
      after: row,
    });
  }

  /** For other modules (postings): which of these ids are this tenant's. */
  existingIds(table: MasterTable | "designations", ids: string[]): Promise<Set<string>> {
    return this.repo.existingIds(table, ids);
  }

  // ---------------------------------------------------------------- number series

  private async fyStartMonth(): Promise<number> {
    return (await this.repo.profile())?.fy_start_month ?? 4;
  }

  /** The value the next issue would get today, honouring a pending period reset. */
  private nextSeq(
    row: Pick<NumberSeriesRow, "current_value" | "period_key">,
    reset: NumberSeriesResetPolicy,
    date: string,
    fy: number,
  ): { seq: number; period: string } {
    const period = resetPeriodKey(reset, date, fy);
    const current = Number(row.current_value);
    return { seq: period === row.period_key ? current + 1 : 1, period };
  }

  async listNumberSeries(): Promise<NumberSeriesView[]> {
    const rows = await this.repo.listNumberSeries();
    const fy = await this.fyStartMonth();
    const code = await this.tenantCode();
    const date = this.today();
    return rows.map((r) => {
      const next = this.nextSeq(r, r.reset_policy, date, fy);
      const preview = (pattern: string, seq: number) =>
        formatNumber(pattern, { tenantCode: code, date, fyStartMonth: fy, seq });
      return {
        id: r.id,
        docType: r.doc_type,
        pattern: r.pattern,
        resetPolicy: r.reset_policy,
        currentValue: Number(r.current_value),
        nextPreview: preview(r.pattern, next.seq),
        pending:
          r.pending_pattern && r.pending_reset_policy && r.pending_at
            ? {
                pattern: r.pending_pattern,
                resetPolicy: r.pending_reset_policy,
                reason: r.pending_reason ?? "",
                proposedBy: r.pending_by,
                proposedByName: r.pending_by_name,
                proposedAt: r.pending_at.toISOString(),
                preview: preview(
                  r.pending_pattern,
                  this.nextSeq(r, r.pending_reset_policy, date, fy).seq,
                ),
              }
            : null,
        version: r.version,
      };
    });
  }

  async proposeNumberSeries(
    by: string,
    id: string,
    input: {
      pattern: string;
      resetPolicy: NumberSeriesResetPolicy;
      version: number;
      reason: string;
    },
  ): Promise<void> {
    const before = await this.repo.findNumberSeries(id);
    if (!before) throw notFound();
    const issues = validatePattern(input.pattern, input.resetPolicy);
    if (issues.length) throw badRequest("config.numberSeries.unsafePattern", { issues });
    if (input.pattern === before.pattern && input.resetPolicy === before.reset_policy) {
      throw badRequest("config.numberSeries.noChange");
    }
    if (!(await this.repo.proposeNumberSeries(id, input, input.version, by))) {
      throw conflict("common.staleVersion");
    }
    await this.audit.record({
      action: "config.number_series_proposed",
      entityType: "number_series",
      entityId: id,
      before: { pattern: before.pattern, resetPolicy: before.reset_policy },
      after: { pattern: input.pattern, resetPolicy: input.resetPolicy },
      reason: input.reason,
    });
  }

  /** Maker-checker: the approver must not be the proposer (CLAUDE.md §2.2 / docs/03 §7). */
  async decideNumberSeries(
    by: string,
    id: string,
    approve: boolean,
    version: number,
    reason: string | undefined,
  ): Promise<void> {
    const before = await this.repo.findNumberSeries(id);
    if (!before) throw notFound();
    if (!before.pending_pattern || !before.pending_reset_policy) {
      throw conflict("config.numberSeries.nothingPending");
    }
    if (approve && before.pending_by === by) throw forbidden("config.makerChecker.sameUser");
    if (approve) {
      // Re-check at publish time: the rule may have tightened since the proposal.
      const issues = validatePattern(before.pending_pattern, before.pending_reset_policy);
      if (issues.length) throw badRequest("config.numberSeries.unsafePattern", { issues });
    }
    if (!(await this.repo.decideNumberSeries(id, approve, version, by))) {
      throw conflict("common.staleVersion");
    }
    await this.audit.record({
      action: approve ? "config.number_series_published" : "config.number_series_rejected",
      entityType: "number_series",
      entityId: id,
      before: { pattern: before.pattern, resetPolicy: before.reset_policy },
      after: approve
        ? { pattern: before.pending_pattern, resetPolicy: before.pending_reset_policy }
        : {
            rejected: { pattern: before.pending_pattern, resetPolicy: before.pending_reset_policy },
          },
      reason: reason ?? null,
    });
  }

  /**
   * Issues the next number of a series atomically (row lock on the series, unique index on
   * issued_numbers). For the cases, documents and bills modules. Runs inside the caller's tenant
   * transaction: if the caller rolls back, the counter and the issued row roll back together,
   * so a number is never issued twice.
   */
  async issueNumber(
    docType: string,
    opts: {
      date?: string;
      dept?: string;
      billType?: string;
      entityType?: string;
      entityId?: string;
      by?: string | null;
    } = {},
  ): Promise<IssuedNumber> {
    const row = await this.repo.lockSeries(docType);
    if (!row) throw badRequest("config.numberSeries.notConfigured", { docType });
    const date = opts.date ?? this.today();
    const fy = await this.fyStartMonth();
    const { seq, period } = this.nextSeq(row, row.reset_policy, date, fy);
    const number = formatNumber(row.pattern, {
      tenantCode: await this.tenantCode(),
      date,
      fyStartMonth: fy,
      seq,
      ...(opts.dept ? { dept: opts.dept } : {}),
      ...(opts.billType ? { billType: opts.billType } : {}),
    });
    await this.repo.advanceSeries(row.id, seq, period, opts.by ?? null);
    try {
      await this.repo.recordIssued({
        id: uuidv7(),
        docType,
        number,
        seq,
        periodKey: period,
        entityType: opts.entityType ?? null,
        entityId: opts.entityId ?? null,
        by: opts.by ?? null,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("config.numberSeries.duplicate");
      throw err;
    }
    return { number, seq };
  }

  // ---------------------------------------------------------------- monthly cycle

  async cycle(): Promise<CycleSettingsView> {
    const c = await this.repo.cycle();
    if (!c) throw notFound();
    return {
      openDay: c.open_day,
      cutoffDay: c.cutoff_day,
      lumpSumRouting: c.lump_sum_routing as CycleSettingsView["lumpSumRouting"],
      treasuryMode: c.treasury_mode as CycleSettingsView["treasuryMode"],
      bankFileFormat: c.bank_file_format as CycleSettingsView["bankFileFormat"],
      lcDueMonth: c.lc_due_month,
      lcGraceMonths: c.lc_grace_months,
      lcExemptFirstMonths: c.lc_exempt_first_months,
      autoDetach: c.auto_detach,
      version: c.version,
    };
  }

  async updateCycle(by: string, input: CycleSettingsView & { reason: string }): Promise<void> {
    const before = await this.repo.cycle();
    if (!before) throw notFound();
    const row = {
      open_day: input.openDay,
      cutoff_day: input.cutoffDay,
      lump_sum_routing: input.lumpSumRouting,
      treasury_mode: input.treasuryMode,
      bank_file_format: input.bankFileFormat,
      lc_due_month: input.lcDueMonth,
      lc_grace_months: input.lcGraceMonths,
      lc_exempt_first_months: input.lcExemptFirstMonths,
      auto_detach: input.autoDetach,
    };
    if (!(await this.repo.updateCycle(row, input.version, by))) {
      throw conflict("common.staleVersion");
    }
    await this.audit.record({
      action: "config.cycle_updated",
      entityType: "cycle_settings",
      before,
      after: row,
      reason: input.reason,
    });
  }

  // ---------------------------------------------------------------- GR register

  async governmentResolutions(): Promise<GovernmentResolutionView[]> {
    return (await this.repo.governmentResolutions()).map((g) => ({
      id: g.id,
      grNo: g.gr_no,
      grDate: g.gr_date,
      subjectEn: g.subject_en,
      subjectMr: g.subject_mr,
      issuingDepartment: g.issuing_department,
      statewideEffectiveFrom: g.statewide_effective_from,
      ruleKeys: g.rule_keys,
    }));
  }
}

function singular(table: MasterTable): "department" | "office" {
  return table === "departments" ? "department" : "office";
}
