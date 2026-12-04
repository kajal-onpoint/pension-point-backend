/**
 * Configurable case intake (story 1.10, D-19): merges the platform baseline intake default with
 * the tenant override and any GR intake requirements, reads the rule values the checks need for
 * the case's event date, and runs `caseReadiness`.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";
import type { RuleSet } from "@pp/rules-engine";
import {
  caseReadiness,
  intakeConfigSchema,
  mergeIntakeConfig,
  PENSION_CATEGORIES,
  type CaseDetails,
  type GrIntakeRequirement,
  type IntakeConfig,
  type IntakeConfigInput,
  type ReadinessCore,
  type ReadinessIssue,
} from "@pp/shared";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict } from "../auth/errors";
import { RuleSetService } from "../rules/rule-set.service";
import { TenantDb } from "../tenancy/tenant-db.service";
import { CaseDetailsRepository, mandatoryDocuments } from "./case-details.repository";

/**
 * Hook for GR "intake requirements" (D-19): the GR module provides the requirements of the GRs
 * the tenant has adopted that cover an event date and category. Until it exists, none apply.
 */
export const GR_INTAKE_REQUIREMENTS = Symbol("GR_INTAKE_REQUIREMENTS");
export interface GrIntakeRequirementsSource {
  forCase(eventDate: string, category: string): Promise<GrIntakeRequirement[]>;
}

export interface CaseRules {
  avgPayMonths: number | null;
  breakTypes: { code: string; label: string; qualifying: boolean }[];
  commutationMaxPct: number | null;
}

/** Rule values the intake form and checks use. Missing or unconfigured values come back empty. */
export function caseRules(rules: RuleSet): CaseRules {
  const get = (key: string): unknown => {
    try {
      return rules.configured(key)?.value;
    } catch {
      return undefined;
    }
  };
  const months = get("avg_pay_months");
  const max = get("commutation_max_pct");
  const types = get("break_types");
  return {
    avgPayMonths: typeof months === "number" ? months : null,
    commutationMaxPct: typeof max === "number" ? max : null,
    breakTypes: Array.isArray(types)
      ? types
          .filter(
            (r): r is { code: string; label_en?: string; qualifying?: boolean } =>
              typeof (r as { code?: unknown }).code === "string",
          )
          .map((r) => ({ code: r.code, label: r.label_en ?? r.code, qualifying: !!r.qualifying }))
      : [],
  };
}

@Injectable()
export class CaseIntakeService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CaseDetailsRepository) private readonly details: CaseDetailsRepository,
    @Inject(RuleSetService) private readonly rules: RuleSetService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional()
    @Inject(GR_INTAKE_REQUIREMENTS)
    private readonly grs: GrIntakeRequirementsSource | null = null,
  ) {}

  private async raw(): Promise<{
    baseline: IntakeConfigInput | null;
    tenant: IntakeConfigInput | null;
    version: number;
  }> {
    const b = await this.db.query<{ config: unknown }>(
      `SELECT pp_tenant_baseline_intake_config() AS config`,
    );
    const t = await this.db.query<{ config: unknown; version: number }>(
      `SELECT config, version FROM intake_configs WHERE tenant_id = $1`,
      [this.db.tenantId],
    );
    const safe = (v: unknown) => {
      const r = intakeConfigSchema.safeParse(v ?? {});
      return r.success ? r.data : null;
    };
    return {
      baseline: safe(b[0]?.config),
      tenant: t[0] ? safe(t[0].config) : null,
      version: t[0]?.version ?? 0,
    };
  }

  /** Merged configuration; with an event date and category, GR requirements are layered on. */
  async config(eventDate?: string, category?: string): Promise<IntakeConfig> {
    const { baseline, tenant } = await this.raw();
    const grs =
      eventDate && category && this.grs ? await this.grs.forCase(eventDate, category) : [];
    return mergeIntakeConfig(baseline, tenant, grs);
  }

  async documentChecklist(category: string, grs: readonly GrIntakeRequirement[] = []) {
    const types = await this.details.documentTypes();
    const mandatory = new Set(mandatoryDocuments(types, category));
    for (const g of grs)
      if (!g.categories?.length || g.categories.includes(category))
        for (const d of g.mandatoryDocuments ?? []) mandatory.add(d);
    return {
      types: types.map((t) => ({
        code: t.code,
        nameEn: t.name_en,
        nameMr: t.name_mr,
        mandatoryFor: t.mandatory_for ?? [],
        mandatory: mandatory.has(t.code),
      })),
      mandatory: [...mandatory],
    };
  }

  /** Everything the form needs for one case: config, rule values, checklist and readiness. */
  async evaluate(caseId: string | null, core: ReadinessCore, d: CaseDetails) {
    const grs = this.grs ? await this.grs.forCase(core.eventDate, core.category) : [];
    const { baseline, tenant } = await this.raw();
    const intake = mergeIntakeConfig(baseline, tenant, grs);
    const rules = caseRules(await this.rules.forEvent(core.eventDate, core.category));
    const docs = await this.documentChecklist(core.category, grs);
    const issues: ReadinessIssue[] = caseReadiness(core, d, {
      intake,
      avgPayMonths: rules.avgPayMonths,
      breakTypes: rules.breakTypes.map((b) => b.code),
      commutationMaxPct: rules.commutationMaxPct,
      mandatoryDocuments: docs.mandatory,
    });
    if (core.employeeNo) {
      const dup = await this.details.openDuplicate(caseId, core.employeeNo);
      if (dup)
        issues.push({
          section: "case",
          field: "case.employeeNo",
          code: "duplicateOpenCase",
          severity: "error",
          params: { caseNo: dup },
        });
    }
    return { intake, rules, documents: docs.types, issues };
  }

  // ------------------------------------------------------------ admin (Settings > Case intake)

  async adminView() {
    const { baseline, tenant, version } = await this.raw();
    const types = await this.details.documentTypes();
    return {
      baseline,
      tenant,
      merged: mergeIntakeConfig(baseline, tenant),
      version,
      categories: PENSION_CATEGORIES.filter((c) => c !== "PROVISIONAL"),
      documents: types.map((t) => ({
        code: t.code,
        nameEn: t.name_en,
        nameMr: t.name_mr,
        mandatoryFor: t.mandatory_for ?? [],
      })),
    };
  }

  async adminSave(input: {
    config: IntakeConfigInput;
    documents?: Record<string, string[]>;
    version: number;
    reason: string;
    by: string;
  }) {
    const t = this.db.tenantId;
    const before = await this.adminView();
    if (before.version !== input.version) throw conflict("common.staleVersion");
    if (input.version === 0) {
      await this.db.query(
        `INSERT INTO intake_configs (tenant_id, config, created_by, updated_by)
         VALUES ($1, $2::jsonb, $3, $3)`,
        [t, JSON.stringify(input.config), input.by],
      );
    } else {
      await this.db.query(
        `UPDATE intake_configs SET config = $2::jsonb, version = version + 1, updated_by = $3
          WHERE tenant_id = $1`,
        [t, JSON.stringify(input.config), input.by],
      );
    }
    const known = new Set(before.documents.map((d) => d.code));
    for (const [code, cats] of Object.entries(input.documents ?? {})) {
      if (!known.has(code)) throw badRequest("intake.unknownDocument", { code });
      await this.db.query(
        `UPDATE document_types SET mandatory_for = $3, updated_by = $4, version = version + 1
          WHERE tenant_id = $1 AND code = $2`,
        [t, code, cats, input.by],
      );
    }
    await this.audit.record({
      action: "config.intake_published",
      entityType: "intake_config",
      entityId: t,
      before: { config: before.tenant, documents: before.documents },
      after: { config: input.config, documents: input.documents ?? {} },
      reason: input.reason,
    });
    return this.adminView();
  }
}
