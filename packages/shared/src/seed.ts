/**
 * Schemas for the seed files (stories 0.7 and 0.8): the Maharashtra rule baseline, body-type
 * presets (ADR-005) and tenant setups. The same schemas validate a platform-admin "create tenant"
 * request, so a tenant made through the API and one loaded from seed/ go through one shape.
 *
 * Unknown keys are kept (passthrough) so a newer seed file does not break an older loader.
 */
import { z } from "zod";
import {
  BODY_TYPES,
  GR_CONFIDENCES,
  GR_TYPES,
  LANGUAGES,
  PAY_COMMISSION_CODE_RE,
  PAYMENT_ROUTES,
  RULE_STATUSES,
} from "./enums.js";
import { tenantCodeSchema } from "./tenant.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const hexColour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Expected #RRGGBB");
const code = z.string().regex(/^[A-Z][A-Z0-9_]*$/, "Expected an UPPER_SNAKE code");
const ruleKey = z.string().regex(/^[a-z][a-z0-9_]*$/, "Expected a lower_snake rule key");

/** A dated value of one rule key. */
export const seedRevisionSchema = z
  .object({
    value: z.unknown(),
    effective_from: isoDate,
    effective_to: isoDate.nullable().optional(),
    gr_ref: z.string().min(1).optional(),
    gr_date: isoDate.nullable().optional(),
    /** per-revision confidence; defaults to the parameter's status (an older era may be less certain) */
    status: z.enum(RULE_STATUSES).optional(),
    note: z.string().optional(),
  })
  .passthrough()
  .superRefine((r, ctx) => {
    if (r.status === "TO_CONFIRM" && r.value !== null && r.value !== undefined)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A TO_CONFIRM rule must have value null",
      });
  });
export type SeedRevision = z.infer<typeof seedRevisionSchema>;

/**
 * TO_CONFIRM means "unknown": the value must be null so the engine blocks (docs/02).
 */
function toConfirmIsNull(
  p: {
    status: string;
    value?: unknown;
    revisions?: { value?: unknown; status?: string | undefined }[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (p.status !== "TO_CONFIRM") return;
  const values = [
    p.value,
    ...(p.revisions ?? []).filter((r) => r.status === undefined).map((r) => r.value),
  ];
  if (values.some((v) => v !== null && v !== undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A TO_CONFIRM rule must have value null",
    });
  }
}

export const baselineParameterSchema = z
  .object({
    key: ruleKey,
    value: z.unknown(),
    status: z.enum(RULE_STATUSES),
    unit: z.string().optional(),
    note: z.string().optional(),
    category: z.string().nullable().optional(),
    gr_ref: z.string().min(1).optional(),
    gr_date: isoDate.nullable().optional(),
    effective_from: isoDate.optional(),
    effective_to: isoDate.nullable().optional(),
    revisions: z.array(seedRevisionSchema).optional(),
  })
  .passthrough()
  .superRefine(toConfirmIsNull);
export type BaselineParameter = z.infer<typeof baselineParameterSchema>;

export const rateTableSchema = z
  .object({
    status: z.enum(RULE_STATUSES).optional(),
    rows: z.array(z.record(z.unknown())),
    note: z.string().optional(),
    gr_ref: z.string().optional(),
    gr_date: isoDate.nullable().optional(),
    effective_from: isoDate.optional(),
  })
  .passthrough();

export const governmentResolutionSchema = z
  .object({
    gr_no: z.string().min(1),
    gr_date: isoDate,
    subject_en: z.string().min(1),
    subject_mr: z.string().optional(),
    issuing_department: z.string().optional(),
    statewide_effective_from: isoDate.nullable().optional(),
    gr_type: z.enum(GR_TYPES).optional(),
    pay_commission: z.string().regex(PAY_COMMISSION_CODE_RE).optional(),
    /** READ = the GR text was read; VERIFY = entered from memory or secondary sources (DRAFT) */
    confidence: z.enum(GR_CONFIDENCES).optional(),
    summary_en: z.string().optional(),
    summary_mr: z.string().optional(),
    note: z.string().optional(),
    source_url: z.string().url().optional(),
  })
  .passthrough();
export type GovernmentResolutionSeed = z.infer<typeof governmentResolutionSchema>;

export const baselineSeedSchema = z
  .object({
    baseline: z.literal("maharashtra-mcs-1982"),
    version: z.string().min(1),
    prepared: isoDate.optional(),
    warning: z.string().optional(),
    default_revision: z.object({
      gr_ref: z.string().min(1),
      effective_from: isoDate,
      effective_to: isoDate.nullable(),
    }),
    government_resolutions: z.array(governmentResolutionSchema).optional(),
    parameters: z.array(baselineParameterSchema),
    rate_tables: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), rateTableSchema),
    categories: z.array(
      z
        .object({
          code,
          label_en: z.string().min(1),
          label_mr: z.string().optional(),
          rule_ref: z.string().optional(),
        })
        .passthrough(),
    ),
    document_types: z.array(
      z
        .object({ code, label_en: z.string().min(1), label_mr: z.string().optional() })
        .passthrough(),
    ),
    dr_rate_revisions: z
      .object({
        rule_key: ruleKey,
        status: z.enum(RULE_STATUSES),
        note: z.string().optional(),
        revisions: z.array(seedRevisionSchema),
      })
      .passthrough()
      .superRefine(toConfirmIsNull)
      .optional(),
  })
  .passthrough()
  .superRefine((b, ctx) => {
    const keys = b.parameters.map((p) => p.key);
    const dup = keys.find((k, i) => keys.indexOf(k) !== i);
    if (dup) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate parameter ${dup}` });
  });
export type BaselineSeed = z.infer<typeof baselineSeedSchema>;

/** Workflow definitions are validated in full by the workflow-engine; here only the envelope. */
export const workflowSeedSchema = z
  .object({
    processType: code,
    version: z.number().int().positive(),
    stages: z
      .array(
        z
          .object({
            key: code,
            assignee: z
              .object({ type: z.string(), designations: z.array(code).optional() })
              .passthrough()
              .optional(),
            requiredDocuments: z.array(code).optional(),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();
export type WorkflowSeed = z.infer<typeof workflowSeedSchema>;

/** Number-series patterns. `{CODE}` is replaced by the tenant code when a preset is applied. */
export const numberSeriesSchema = z.record(code, z.string().min(1).max(80));

export const cycleSettingsSchema = z
  .object({
    open_day: z.number().int().min(1).max(28),
    cutoff_day: z.number().int().min(1).max(28),
    lump_sum_routing: z.string(),
    treasury_mode: z.string(),
    bank_file_format: z.string(),
    lc_due_month: z.number().int().min(1).max(12),
    lc_grace_months: z.number().int().min(0).nullable(),
    auto_detach: z.boolean(),
  })
  .passthrough();

export const integrationsSchema = z.record(code, z.object({ mode: z.string() }).passthrough());

/** Body-type preset (ADR-005 §3). Never carries rule values. */
export const bodyTypePresetSchema = z
  .object({
    body_type: z.enum(BODY_TYPES),
    version: z.number().int().positive(),
    label_en: z.string().min(1),
    label_mr: z.string().optional(),
    note: z.string().optional(),
    defaults: z
      .object({
        payment_route: z.enum(PAYMENT_ROUTES),
        bill_template: z.string().min(1),
        payment_file_format: z.string().min(1),
        office_type: z.string().min(1),
        departments: z.array(z.object({ code, name_en: z.string().min(1) }).passthrough()),
        designations: z.array(
          z
            .object({
              code,
              name_en: z.string().min(1),
              group: z.enum(["A", "B", "C", "D"]),
              is_approver: z.boolean().optional(),
            })
            .passthrough(),
        ),
        number_series: numberSeriesSchema,
        workflows: z.array(workflowSeedSchema),
        cycle_settings: cycleSettingsSchema,
        integrations: integrationsSchema,
      })
      .passthrough(),
  })
  .passthrough()
  .superRefine((p, ctx) => {
    if ("rule_overrides" in p.defaults || "parameters" in p.defaults) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A preset must not carry rule values (ADR-005 §3)",
      });
    }
  });
export type BodyTypePreset = z.infer<typeof bodyTypePresetSchema>;

export const tenantRuleOverrideSchema = z
  .object({
    rule_key: ruleKey,
    category: z.string().nullable().optional(),
    value: z.unknown(),
    gr_ref: z.string().min(1),
    effective_from: isoDate,
    effective_to: isoDate.nullable().optional(),
    // A seed may only stage overrides; activation needs maker-checker (CLAUDE.md §2.2).
    status: z.literal("DRAFT"),
    note: z.string().optional(),
  })
  .passthrough();

/** The identity part of a tenant, shared by seed files and the platform "create tenant" API. */
export const tenantIdentitySchema = z.object({
  code: tenantCodeSchema,
  name_en: z.string().min(2).max(120),
  name_mr: z.string().min(2).max(120),
  product_name: z.string().max(120).optional(),
  product_name_mr: z.string().max(120).optional(),
  type: z.enum(BODY_TYPES),
  district: z.string().min(2).max(60),
  subdomain: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
  default_lang: z.enum(LANGUAGES).default("en"),
  fy_start_month: z.number().int().min(1).max(12).default(4),
  baseline: z.literal("maharashtra-mcs-1982").default("maharashtra-mcs-1982"),
  branding: z
    .object({
      primary: hexColour,
      secondary: hexColour,
      accent: hexColour,
      accent2: hexColour,
      background: hexColour,
      logo: z.string().optional(),
    })
    .passthrough(),
});
export type TenantIdentity = z.infer<typeof tenantIdentitySchema>;

/**
 * A tenant setup file. Every section except `tenant` is optional: a missing section is taken
 * from the body-type preset; a present section replaces the preset's section entirely.
 */
/**
 * Sample GR adoptions for a seeded tenant (D-18). Real adoptions go through maker-checker in the
 * app; seeded ones carry source SEED so they are never mistaken for an approved decision.
 */
export const grAdoptionSeedSchema = z
  .object({
    mode: z.enum(["ALL_AT_STATEWIDE_DATE", "NONE"]),
    resolution_ref: z.string().min(1).optional(),
    except: z
      .array(
        z
          .object({
            gr_no: z.string().min(1),
            decision: z.enum(["ADOPTED", "DECLINED", "NOT_YET"]),
            effective_from: isoDate.optional(),
            resolution_ref: z.string().optional(),
            reason: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();
export type GrAdoptionSeed = z.infer<typeof grAdoptionSeedSchema>;

export const tenantSeedSchema = z
  .object({
    tenant: tenantIdentitySchema.passthrough(),
    gr_adoptions: grAdoptionSeedSchema.optional(),
    profile: z.record(z.unknown()).optional(),
    departments: z
      .array(
        z
          .object({ code, name_en: z.string().min(1), name_mr: z.string().optional() })
          .passthrough(),
      )
      .optional(),
    offices: z
      .object({
        type: z.string().min(1),
        note: z.string().optional(),
        items: z.array(z.string().min(1)),
      })
      .optional(),
    designations: z
      .array(
        z
          .object({
            code,
            name_en: z.string().min(1),
            name_mr: z.string().optional(),
            group: z.enum(["A", "B", "C", "D"]),
            is_approver: z.boolean().optional(),
          })
          .passthrough(),
      )
      .optional(),
    number_series: numberSeriesSchema.optional(),
    users_sample: z.array(z.record(z.unknown())).optional(),
    roles_custom: z
      .array(
        z
          .object({
            code: z.string().min(1),
            name_en: z.string().min(1),
            permissions: z.array(z.string().min(1)),
          })
          .passthrough(),
      )
      .optional(),
    workflows: z.array(workflowSeedSchema).optional(),
    cycle_settings: cycleSettingsSchema.optional(),
    integrations: integrationsSchema.optional(),
    rule_overrides: z.array(tenantRuleOverrideSchema).optional(),
    notes: z.array(z.string()).optional(),
  })
  .passthrough();
export type TenantSeed = z.infer<typeof tenantSeedSchema>;
