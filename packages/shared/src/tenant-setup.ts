/**
 * Pure planning for the seed loader and platform "create tenant" (stories 0.7, 0.8).
 * No I/O: callers read files or request bodies, these functions turn them into rows to write.
 */
import type { BodyType, PaymentRoute, RuleStatus } from "./enums.js";
import type {
  BaselineSeed,
  BodyTypePreset,
  TenantIdentity,
  TenantSeed,
  WorkflowSeed,
} from "./seed.js";

export interface PlannedRevision {
  rule_key: string;
  category: string | null;
  value: unknown; // null when unknown (TO_CONFIRM)
  confidence: RuleStatus;
  unit: string | null;
  note: string | null;
  gr_ref: string;
  gr_date: string | null;
  effective_from: string;
  effective_to: string | null;
}

export interface PlannedRateTable {
  table_key: string;
  confidence: RuleStatus;
  rows: Record<string, unknown>[];
  meta: Record<string, unknown>;
  gr_ref: string;
  gr_date: string | null;
  effective_from: string;
  effective_to: string | null;
}

const RATE_TABLE_FIELDS = new Set([
  "status",
  "rows",
  "gr_ref",
  "gr_date",
  "effective_from",
  "effective_to",
]);

/**
 * Flatten the baseline file into dated revisions. A parameter without its own dates takes the
 * file's default_revision dates; a parameter with `revisions` yields one row per revision.
 */
export function planBaselineRevisions(b: BaselineSeed): PlannedRevision[] {
  const d = b.default_revision;
  const out: PlannedRevision[] = [];
  for (const p of b.parameters) {
    const base = {
      rule_key: p.key,
      category: p.category ?? null,
      confidence: p.status,
      unit: p.unit ?? null,
      note: p.note ?? null,
    };
    if (p.revisions && p.revisions.length > 0) {
      for (const r of p.revisions) {
        out.push({
          ...base,
          value: r.value ?? null,
          confidence: r.status ?? p.status,
          note: r.note ?? p.note ?? null,
          gr_ref: r.gr_ref ?? p.gr_ref ?? d.gr_ref,
          gr_date: r.gr_date ?? p.gr_date ?? null,
          effective_from: r.effective_from,
          effective_to: r.effective_to ?? null,
        });
      }
    } else {
      out.push({
        ...base,
        value: p.value ?? null,
        gr_ref: p.gr_ref ?? d.gr_ref,
        gr_date: p.gr_date ?? null,
        effective_from: p.effective_from ?? d.effective_from,
        effective_to: p.effective_from ? (p.effective_to ?? null) : d.effective_to,
      });
    }
  }
  const dr = b.dr_rate_revisions;
  if (dr) {
    for (const r of dr.revisions) {
      out.push({
        rule_key: dr.rule_key,
        category: null,
        value: r.value ?? null,
        confidence: r.status ?? dr.status,
        unit: null,
        note: r.note ?? dr.note ?? null,
        gr_ref: r.gr_ref ?? d.gr_ref,
        gr_date: r.gr_date ?? null,
        effective_from: r.effective_from,
        effective_to: r.effective_to ?? null,
      });
    }
  }
  return out;
}

export function planBaselineRateTables(b: BaselineSeed): PlannedRateTable[] {
  const d = b.default_revision;
  return Object.entries(b.rate_tables).map(([table_key, t]) => {
    const meta: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(t)) if (!RATE_TABLE_FIELDS.has(k)) meta[k] = v;
    return {
      table_key,
      confidence: t.status ?? "CANDIDATE",
      rows: t.rows,
      meta,
      gr_ref: t.gr_ref ?? d.gr_ref,
      gr_date: t.gr_date ?? null,
      effective_from: t.effective_from ?? d.effective_from,
      effective_to: t.effective_from ? null : d.effective_to,
    };
  });
}

/** Checks the baseline beyond its schema: overlapping periods for one key would be ambiguous. */
export function checkBaseline(b: BaselineSeed): string[] {
  const errors: string[] = [];
  const byKey = new Map<string, PlannedRevision[]>();
  for (const r of planBaselineRevisions(b)) {
    const k = `${r.rule_key}|${r.category ?? "*"}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  for (const [k, revs] of byKey) {
    const sorted = [...revs].sort((x, y) => x.effective_from.localeCompare(y.effective_from));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      if (prev.effective_to === null || prev.effective_to >= cur.effective_from) {
        errors.push(
          `Rule ${k.replace("|*", "")}: periods from ${prev.effective_from} and ${cur.effective_from} overlap`,
        );
      }
    }
  }
  return errors;
}

// ------------------------------------------------------------------------------ tenant setup

export interface TenantSetup {
  identity: TenantIdentity;
  body_type: BodyType;
  preset_version: number;
  profile: {
    product_name_en: string;
    product_name_mr: string | null;
    fy_start_month: number;
    payment_route: PaymentRoute;
    bill_template: string;
    payment_file_format: string;
    details: Record<string, unknown>;
  };
  departments: { code: string; name_en: string; name_mr: string | null }[];
  offices: { code: string; name_en: string; type: string }[];
  designations: {
    code: string;
    name_en: string;
    name_mr: string | null;
    group: "A" | "B" | "C" | "D";
    is_approver: boolean;
  }[];
  number_series: { doc_type: string; pattern: string; reset_policy: ResetPolicy }[];
  workflows: { process_type: string; def_version: number; definition: WorkflowSeed }[];
  cycle_settings: BodyTypePreset["defaults"]["cycle_settings"];
  integrations: { kind: string; mode: string; settings: Record<string, unknown> }[];
  rule_overrides: NonNullable<TenantSeed["rule_overrides"]>;
}

export type ResetPolicy = "NEVER" | "YEARLY" | "FINANCIAL_YEAR" | "MONTHLY";

/** Infer when a number series restarts from the tokens its pattern uses. */
export function resetPolicyFor(pattern: string): ResetPolicy {
  if (pattern.includes("{MM}")) return "MONTHLY";
  if (pattern.includes("{FY}")) return "FINANCIAL_YEAR";
  if (pattern.includes("{YYYY}")) return "YEARLY";
  return "NEVER";
}

/** "Naupada-Kopri" -> "NAUPADA_KOPRI". Office names in seeds are display names only. */
export function codeFromName(name: string): string {
  const c = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  return /^[A-Z]/.test(c) ? c : `O_${c}`;
}

/**
 * Apply a body-type preset to a tenant. A section present in the tenant input replaces the
 * preset's section; a missing section comes from the preset. `{CODE}` in preset number series
 * becomes the tenant code.
 */
export function resolveTenantSetup(
  input: TenantSeed | { tenant: TenantIdentity },
  preset: BodyTypePreset,
): TenantSetup {
  const t = input.tenant;
  if (t.type !== preset.body_type) {
    throw new Error(`Tenant ${t.code} is ${t.type} but the preset is ${preset.body_type}`);
  }
  const seed = input as TenantSeed;
  const p = preset.defaults;
  const series = seed.number_series ?? substituteCode(p.number_series, t.code);
  const { address_en, ...rest } = seed.profile ?? {};
  return {
    identity: t,
    body_type: t.type,
    preset_version: preset.version,
    profile: {
      product_name_en: t.product_name ?? `${t.code} – Pension Point`,
      product_name_mr: t.product_name_mr ?? null,
      fy_start_month: t.fy_start_month,
      payment_route: p.payment_route,
      bill_template: p.bill_template,
      payment_file_format: p.payment_file_format,
      details: { ...(address_en === undefined ? {} : { address_en }), ...rest },
    },
    departments: (seed.departments ?? p.departments).map((d) => ({
      code: d.code,
      name_en: d.name_en,
      name_mr: (d as { name_mr?: string }).name_mr ?? null,
    })),
    offices: (seed.offices?.items ?? []).map((name) => ({
      code: codeFromName(name),
      name_en: name,
      type: seed.offices?.type ?? p.office_type,
    })),
    designations: (seed.designations ?? p.designations).map((d) => ({
      code: d.code,
      name_en: d.name_en,
      name_mr: (d as { name_mr?: string }).name_mr ?? null,
      group: d.group,
      is_approver: d.is_approver ?? false,
    })),
    number_series: Object.entries(series).map(([doc_type, pattern]) => ({
      doc_type,
      pattern,
      reset_policy: resetPolicyFor(pattern),
    })),
    workflows: (seed.workflows ?? p.workflows).map((w) => ({
      process_type: w.processType,
      def_version: w.version,
      definition: w,
    })),
    cycle_settings: seed.cycle_settings ?? p.cycle_settings,
    integrations: Object.entries(seed.integrations ?? p.integrations).map(([kind, cfg]) => {
      const { mode, ...settings } = cfg;
      return { kind, mode, settings };
    }),
    rule_overrides: seed.rule_overrides ?? [],
  };
}

function substituteCode(
  series: Record<string, string>,
  tenantCode: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(series).map(([k, v]) => [k, v.replaceAll("{CODE}", tenantCode)]),
  );
}

export const REQUIRED_NUMBER_SERIES = ["CASE", "PPO", "GPO", "CPO", "BILL"] as const;

/**
 * Cross-reference checks a schema cannot express. Returns human-readable errors; empty = ok.
 */
/** What a tenant setup is checked against: the baseline's document types and rule keys. */
export interface BaselineRef {
  documentTypes: readonly string[];
  ruleKeys: readonly string[];
}

export function baselineRef(b: BaselineSeed): BaselineRef {
  return {
    documentTypes: b.document_types.map((d) => d.code),
    ruleKeys: [
      ...b.parameters.map((p) => p.key),
      ...(b.dr_rate_revisions ? [b.dr_rate_revisions.rule_key] : []),
    ],
  };
}

export function checkTenantSetup(s: TenantSetup, baseline: BaselineSeed | BaselineRef): string[] {
  const ref = "parameters" in baseline ? baselineRef(baseline) : baseline;
  const errors: string[] = [];
  const where = s.identity.code;
  const dupes = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
  for (const [what, codes] of [
    ["department", s.departments.map((d) => d.code)],
    ["office", s.offices.map((o) => o.code)],
    ["designation", s.designations.map((d) => d.code)],
  ] as const) {
    for (const c of new Set(dupes([...codes]))) errors.push(`${where}: duplicate ${what} ${c}`);
  }
  const designations = new Set(s.designations.map((d) => d.code));
  const docTypes = new Set(ref.documentTypes);
  const ruleKeys = new Set(ref.ruleKeys);
  for (const w of s.workflows) {
    const stageKeys = new Set(w.definition.stages.map((st) => st.key));
    if (stageKeys.size !== w.definition.stages.length) {
      errors.push(`${where}: workflow ${w.process_type} has duplicate stage keys`);
    }
    for (const st of w.definition.stages) {
      for (const des of st.assignee?.designations ?? []) {
        if (!designations.has(des)) {
          errors.push(
            `${where}: workflow ${w.process_type} stage ${st.key} uses unknown designation ${des}`,
          );
        }
      }
      for (const doc of st.requiredDocuments ?? []) {
        if (!docTypes.has(doc)) {
          errors.push(
            `${where}: workflow ${w.process_type} stage ${st.key} requires unknown document ${doc}`,
          );
        }
      }
      for (const target of (st as { returnTargets?: string[] }).returnTargets ?? []) {
        if (!stageKeys.has(target)) {
          errors.push(
            `${where}: workflow ${w.process_type} stage ${st.key} returns to unknown stage ${target}`,
          );
        }
      }
    }
  }
  const processTypes = s.workflows.map((w) => w.process_type);
  for (const pt of new Set(dupes(processTypes))) errors.push(`${where}: two workflows for ${pt}`);
  const series = new Set(s.number_series.map((n) => n.doc_type));
  for (const req of REQUIRED_NUMBER_SERIES) {
    if (!series.has(req)) errors.push(`${where}: number series ${req} is missing`);
  }
  for (const n of s.number_series) {
    if (!n.pattern.includes("{SEQ"))
      errors.push(`${where}: number series ${n.doc_type} has no {SEQ} token`);
    if (n.pattern.includes("{CODE}"))
      errors.push(`${where}: number series ${n.doc_type} still has {CODE}`);
  }
  for (const o of s.rule_overrides) {
    if (!ruleKeys.has(o.rule_key))
      errors.push(`${where}: rule override for unknown key ${o.rule_key}`);
  }
  return errors;
}
