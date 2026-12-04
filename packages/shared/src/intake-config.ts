/**
 * Configurable case intake (story 1.10, ADR-005 "code = vocabulary, data = choices").
 *
 * Code holds the vocabulary: every field the product can capture (INTAKE_FIELDS). Data holds the
 * choices: for each tenant, which fields are shown and for which pension categories each is
 * mandatory, plus a few intake settings. The platform baseline ships a default
 * (`intake_config` in seed/rules/*.json); a tenant override is merged on top field by field. TMC
 * is one configured tenant, not the shape of the product.
 *
 * Calculation choices (gratuity basis, averaging months, break types, commutation limits…) are
 * rule revisions resolved by event date, never intake config.
 */
import { z } from "zod";
import type { CaseSection } from "./case-details.js";

export interface IntakeFieldDef {
  key: string;
  section: CaseSection | "case";
  /** a repeating table rather than a single value */
  table?: boolean;
}

/** Every intake field the product knows. Keys are `section.field`. */
export const INTAKE_FIELDS: readonly IntakeFieldDef[] = [
  // A. header
  { key: "header.pensionerType", section: "header" },
  { key: "header.scheme", section: "header" },
  { key: "header.payCommissionCode", section: "header" },
  { key: "header.caseSource", section: "header" },
  { key: "header.inwardNo", section: "header" },
  { key: "header.inwardDate", section: "header" },
  { key: "header.applicationDate", section: "header" },
  { key: "header.pensionCommencementDate", section: "header" },
  // B. identity
  { key: "case.employeeNo", section: "case" },
  { key: "personal.sevaarthId", section: "personal" },
  { key: "personal.nameMr", section: "personal" },
  { key: "personal.fatherOrHusbandName", section: "personal" },
  { key: "personal.dobProofType", section: "personal" },
  { key: "personal.aadhaarLast4", section: "personal" },
  { key: "personal.pan", section: "personal" },
  { key: "personal.heightCm", section: "personal" },
  { key: "personal.identificationMark1", section: "personal" },
  { key: "personal.identificationMark2", section: "personal" },
  { key: "personal.bloodGroup", section: "personal" },
  { key: "personal.mobile", section: "personal" },
  { key: "personal.email", section: "personal" },
  { key: "personal.presentAddress", section: "personal" },
  { key: "personal.postRetirementAddress", section: "personal" },
  // C. service
  { key: "service.dateOfFirstAppointment", section: "service" },
  { key: "service.appointmentNature", section: "service" },
  { key: "service.regularisationDate", section: "service" },
  { key: "service.confirmationDate", section: "service" },
  { key: "service.group", section: "service" },
  { key: "service.officeName", section: "service" },
  { key: "service.wardName", section: "service" },
  { key: "service.exitOrderNo", section: "service" },
  { key: "service.exitOrderDate", section: "service" },
  { key: "service.vrsNoticeDate", section: "service" },
  { key: "service.medicalBoardCertNo", section: "service" },
  { key: "service.medicalBoardDate", section: "service" },
  { key: "service.placeOfDeath", section: "service" },
  { key: "service.addedService", section: "service" },
  { key: "service.proceedings", section: "service" },
  { key: "service.periods", section: "service", table: true },
  { key: "service.breaks", section: "service", table: true },
  // D. pay
  { key: "pay.levelCode", section: "pay" },
  { key: "pay.basicPay", section: "pay" },
  { key: "pay.npa", section: "pay" },
  { key: "pay.specialPay", section: "pay" },
  { key: "pay.otherPensionable", section: "pay" },
  { key: "pay.daAmount", section: "pay" },
  { key: "pay.lpcNo", section: "pay" },
  { key: "pay.lpcDate", section: "pay" },
  { key: "pay.notionalIncrementDate", section: "pay" },
  { key: "pay.fixations", section: "pay", table: true },
  { key: "pay.months", section: "pay", table: true },
  // E. family
  { key: "family.members", section: "family", table: true },
  { key: "family.nomination", section: "family" },
  // F. bank
  { key: "bank.bankName", section: "bank" },
  { key: "bank.branch", section: "bank" },
  { key: "bank.ifsc", section: "bank" },
  { key: "bank.accountLast4", section: "bank" },
  { key: "bank.jointWithSpouse", section: "bank" },
  { key: "bank.treasuryName", section: "bank" },
  // G. commutation
  { key: "commutation.opted", section: "commutation" },
  { key: "commutation.applicationDate", section: "commutation" },
  // H. gratuity
  { key: "gratuity.provisional", section: "gratuity" },
  { key: "gratuity.withheld", section: "gratuity" },
  // I. recoveries and dues
  { key: "recoveries", section: "recoveries", table: true },
  { key: "dues", section: "dues", table: true },
  // J. other benefits (recorded, not calculated)
  { key: "otherBenefits", section: "otherBenefits" },
  // K. documents
  { key: "documents", section: "documents", table: true },
];
export const INTAKE_FIELD_KEYS = INTAKE_FIELDS.map((f) => f.key);

const fieldRuleSchema = z
  .object({
    visible: z.boolean().optional(),
    /** pension categories for which the field is mandatory; '*' = every category */
    requiredFor: z.array(z.string().min(1).max(40)).max(20).optional(),
    /** the tenant's own wording, e.g. their form's label */
    label: z
      .object({ en: z.string().trim().min(1).max(120), mr: z.string().trim().max(120).optional() })
      .strict()
      .optional(),
  })
  .strict();

export const intakeSettingsSchema = z
  .object({
    /** members younger than this need a guardian */
    guardianBelowAge: z.number().int().min(0).max(30).optional(),
    /** gratuity nomination shares must add up to 100% */
    nominationMustTotal100: z.boolean().optional(),
    /** a no-dues certificate marked pending blocks submission */
    pendingDuesBlockSubmit: z.boolean().optional(),
    /** pending departmental/judicial proceedings block submission (else a warning) */
    proceedingsBlockSubmit: z.boolean().optional(),
  })
  .strict();

/** Steps of the intake form; a tenant may reorder or drop the optional ones. */
export const INTAKE_STEPS = [
  "employee",
  "personal",
  "service",
  "pay",
  "family",
  "bank",
  "commutation",
  "recoveries",
  "otherBenefits",
  "documents",
  "review",
] as const;
export type IntakeStep = (typeof INTAKE_STEPS)[number];

export const intakeConfigSchema = z
  .object({
    fields: z.record(z.string(), fieldRuleSchema).optional(),
    steps: z.array(z.enum(INTAKE_STEPS)).max(INTAKE_STEPS.length).optional(),
    settings: intakeSettingsSchema.optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    for (const k of Object.keys(c.fields ?? {}))
      if (!INTAKE_FIELD_KEYS.includes(k))
        ctx.addIssue({ code: "custom", path: ["fields", k], message: `Unknown intake field ${k}` });
  });
export type IntakeConfigInput = z.infer<typeof intakeConfigSchema>;

export interface IntakeFieldRule {
  visible: boolean;
  requiredFor: string[];
  label?: { en: string; mr?: string | undefined } | undefined;
  /** GRs that made the field mandatory (hook for GR "intake requirements") */
  requiredByGr?: string[];
}
export interface IntakeConfig {
  fields: Record<string, IntakeFieldRule>;
  steps: IntakeStep[];
  settings: {
    guardianBelowAge: number;
    nominationMustTotal100: boolean;
    pendingDuesBlockSubmit: boolean;
    proceedingsBlockSubmit: boolean;
  };
}

/**
 * Baseline merged with the tenant override, field by field. A field the baseline does not
 * mention is visible and optional. Settings missing from both get neutral values (no extra
 * blocking), never a hidden business default.
 */
/**
 * Intake requirements a GR adds for cases whose event date it covers (the GR / pay commission
 * module resolves which GRs apply; this layer only merges them). A GR can make a field
 * mandatory and visible, never hide one.
 */
export interface GrIntakeRequirement {
  grNo: string;
  requiredFields?: string[];
  mandatoryDocuments?: string[];
  categories?: string[];
}

export function mergeIntakeConfig(
  baseline: IntakeConfigInput | null | undefined,
  tenant: IntakeConfigInput | null | undefined,
  grRequirements: readonly GrIntakeRequirement[] = [],
): IntakeConfig {
  const fields: Record<string, IntakeFieldRule> = {};
  for (const key of INTAKE_FIELD_KEYS) {
    const b = baseline?.fields?.[key] ?? {};
    const t = tenant?.fields?.[key] ?? {};
    const rule: IntakeFieldRule = {
      visible: t.visible ?? b.visible ?? true,
      requiredFor: [...(t.requiredFor ?? b.requiredFor ?? [])],
    };
    const label = t.label ?? b.label;
    if (label) rule.label = label;
    for (const gr of grRequirements) {
      if (!gr.requiredFields?.includes(key)) continue;
      rule.visible = true;
      for (const c of gr.categories?.length ? gr.categories : ["*"])
        if (!rule.requiredFor.includes(c)) rule.requiredFor.push(c);
      (rule.requiredByGr ??= []).push(gr.grNo);
    }
    fields[key] = rule;
  }
  const steps = (tenant?.steps ?? baseline?.steps ?? [...INTAKE_STEPS]).filter((x) =>
    INTAKE_STEPS.includes(x),
  );
  if (!steps.includes("review")) steps.push("review");
  const s = { ...(baseline?.settings ?? {}), ...(tenant?.settings ?? {}) };
  return {
    fields,
    steps,
    settings: {
      guardianBelowAge: s.guardianBelowAge ?? 0,
      nominationMustTotal100: s.nominationMustTotal100 ?? false,
      pendingDuesBlockSubmit: s.pendingDuesBlockSubmit ?? false,
      proceedingsBlockSubmit: s.proceedingsBlockSubmit ?? false,
    },
  };
}

export const isVisible = (cfg: IntakeConfig, key: string): boolean =>
  cfg.fields[key]?.visible ?? true;

export function isRequired(cfg: IntakeConfig, key: string, category: string): boolean {
  const f = cfg.fields[key];
  if (!f || !f.visible) return false;
  return f.requiredFor.includes("*") || f.requiredFor.includes(category);
}

/** PUT /intake-config body: the tenant override, the document matrix changes, and why. */
export const intakeAdminSaveSchema = z
  .object({
    config: intakeConfigSchema,
    /** document type code → categories for which it is mandatory ('*' = all, [] = optional) */
    documents: z
      .record(z.string().min(1).max(40), z.array(z.string().min(1).max(40)).max(20))
      .optional(),
    version: z.number().int().min(0),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
