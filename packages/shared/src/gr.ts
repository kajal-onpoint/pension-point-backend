/**
 * GR configuration (story 1.7, brief Part 3 §3.1): DTOs shared by the API and the web.
 *
 * Two kinds of GR appear in a tenant's register:
 *  - STATE: a GR staged in the platform baseline. The tenant adopts it (own effective date,
 *    resolution ref) or declines it with a reason. Approval by a second user (maker-checker).
 *  - TENANT: a GR or General Body resolution the tenant records itself, old or new, with the rule
 *    changes it makes. Approval by a second user turns the changes into ACTIVE rule revisions.
 * Either way, calculations resolve rules by the statutory event date, so an old GR governs old
 * events only.
 */
import { z } from "zod";
import {
  GR_ADOPTION_DECISIONS,
  GR_TYPES,
  PAY_COMMISSION_CODE_RE,
  type ApprovalStatus,
  type GrAdoptionDecision,
  type GrConfidence,
  type GrType,
  type PayCommissionCode,
} from "./enums.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "errors.common.dateFormat");
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === "" ? undefined : v));

export const TENANT_GR_KINDS = ["STATE_GR", "LOCAL_RESOLUTION"] as const;
export type TenantGrKind = (typeof TENANT_GR_KINDS)[number];
export const GR_APPLIES_TO = ["NEW_CASES_ONLY", "NEW_CASES_AND_EXISTING"] as const;
export type GrAppliesTo = (typeof GR_APPLIES_TO)[number];
export const REVISION_METHODS = [
  "MULTIPLIER",
  "CONCORDANCE",
  "RECALCULATION",
  "BETTER_OF",
] as const;
export type RevisionMethod = (typeof REVISION_METHODS)[number];

/** One rule the GR changes. Dates default to the GR's effective dates. */
export const ruleChangeSchema = z
  .object({
    ruleKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
    category: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]*$/)
      .nullable()
      .optional(),
    value: z.unknown(),
    effectiveFrom: isoDate.optional(),
    effectiveTo: isoDate.nullable().optional(),
    note: optText(500),
  })
  .strict();
export type RuleChangeInput = z.infer<typeof ruleChangeSchema>;

export const tenantGrUpsertSchema = z
  .object({
    kind: z.enum(TENANT_GR_KINDS),
    grNo: text(120),
    grDate: isoDate,
    subjectEn: text(400),
    subjectMr: optText(400),
    issuingAuthority: optText(200),
    grType: z.enum(GR_TYPES),
    payCommission: z.string().regex(PAY_COMMISSION_CODE_RE).nullable().optional(),
    effectiveFrom: isoDate,
    effectiveTo: isoDate.nullable().optional(),
    resolutionRef: optText(120),
    resolutionDate: isoDate.nullable().optional(),
    summaryEn: optText(2000),
    appliesCategories: z
      .array(z.string().regex(/^[A-Z][A-Z0-9_]*$/))
      .max(20)
      .default([]),
    appliesTo: z.enum(GR_APPLIES_TO).default("NEW_CASES_AND_EXISTING"),
    revisionMethod: z.enum(REVISION_METHODS).nullable().optional(),
    revisionMultiplier: z.number().positive().max(10).nullable().optional(),
    arrearsFrom: isoDate.nullable().optional(),
    revisedPpo: z.boolean().default(false),
    ruleChanges: z.array(ruleChangeSchema).max(100).default([]),
    /** optimistic lock when editing a draft */
    version: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (g.effectiveTo && g.effectiveTo < g.effectiveFrom)
      ctx.addIssue({ code: "custom", path: ["effectiveTo"], message: "errors.common.dateRange" });
    for (const [i, c] of g.ruleChanges.entries()) {
      const from = c.effectiveFrom ?? g.effectiveFrom;
      if (c.effectiveTo && c.effectiveTo < from)
        ctx.addIssue({
          code: "custom",
          path: ["ruleChanges", i, "effectiveTo"],
          message: "errors.common.dateRange",
        });
    }
  });
export type TenantGrUpsert = z.infer<typeof tenantGrUpsertSchema>;

export const adoptionProposeSchema = z
  .object({
    governmentResolutionId: z.string().uuid(),
    decision: z.enum(GR_ADOPTION_DECISIONS),
    effectiveFrom: isoDate.optional(),
    resolutionRef: optText(120),
    resolutionDate: isoDate.nullable().optional(),
    reason: optText(1000),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.decision === "DECLINED" && !a.reason)
      ctx.addIssue({ code: "custom", path: ["reason"], message: "errors.common.reasonRequired" });
  });
export type AdoptionPropose = z.infer<typeof adoptionProposeSchema>;

export const approvalDecisionSchema = z
  .object({ version: z.number().int().positive(), reason: optText(1000) })
  .strict();
export const approvalRejectSchema = z
  .object({ version: z.number().int().positive(), reason: text(1000) })
  .strict();

export const rulesInForceQuerySchema = z
  .object({
    date: isoDate,
    category: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]*$/)
      .optional(),
  })
  .strict();

// ------------------------------------------------------------------ views

export interface RuleChangeView {
  ruleKey: string;
  category: string | null;
  value: unknown;
  effectiveFrom: string;
  effectiveTo: string | null;
  confidence: string | null;
  note: string | null;
}

export interface GrAdoptionView {
  id: string;
  decision: GrAdoptionDecision;
  effectiveFrom: string | null;
  resolutionRef: string | null;
  resolutionDate: string | null;
  reason: string | null;
  status: ApprovalStatus;
  source: "MANUAL" | "SEED";
  makerId: string | null;
  checkerId: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  createdAt: string;
  version: number;
}

/** Where the tenant stands on a GR, for the register's status column. */
export const GR_TENANT_STATES = [
  "ADOPTED",
  "DECLINED",
  "PENDING_APPROVAL",
  "NOT_ADOPTED",
  "NOT_STAGED",
  "DRAFT",
  "ACTIVE",
  "REJECTED",
  "SUPERSEDED",
  "WITHDRAWN",
] as const;
export type GrTenantState = (typeof GR_TENANT_STATES)[number];

export interface GrRegisterEntry {
  source: "STATE" | "TENANT";
  id: string;
  grNo: string;
  grDate: string;
  subjectEn: string;
  subjectMr: string | null;
  issuedBy: string | null;
  grType: GrType;
  payCommission: PayCommissionCode | null;
  confidence: GrConfidence | "TENANT";
  effectiveFrom: string | null;
  effectiveTo: string | null;
  summaryEn: string | null;
  note: string | null;
  /** pay commissions the GR brings in (pay-commission master) */
  payCommissions: string[];
  ruleChanges: RuleChangeView[];
  state: GrTenantState;
  /** the date from which the GR governs this tenant (adoption date or own effective date) */
  inForceFrom: string | null;
  /** STATE: current ACTIVE adoption and any pending proposal */
  adoption: GrAdoptionView | null;
  pendingAdoption: GrAdoptionView | null;
  /** TENANT: the recorded GR's full record */
  tenantGr: TenantGrView | null;
}

export interface TenantGrView {
  id: string;
  kind: TenantGrKind;
  grNo: string;
  grDate: string;
  subjectEn: string;
  subjectMr: string | null;
  issuingAuthority: string | null;
  grType: GrType;
  payCommission: PayCommissionCode | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  resolutionRef: string | null;
  resolutionDate: string | null;
  summaryEn: string | null;
  appliesCategories: string[];
  appliesTo: GrAppliesTo;
  revisionMethod: RevisionMethod | null;
  revisionMultiplier: string | null;
  arrearsFrom: string | null;
  revisedPpo: boolean;
  ruleChanges: RuleChangeInput[];
  status: ApprovalStatus;
  revisionNo: number;
  supersedesId: string | null;
  makerId: string | null;
  submittedAt: string | null;
  checkerId: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  version: number;
}

export interface RuleInForceView {
  ruleKey: string;
  category: string | null;
  value: unknown;
  effectiveFrom: string;
  effectiveTo: string | null;
  source: "BASELINE" | "TENANT";
  confidence: string | null;
  gr: {
    id: string | null;
    grNo: string;
    grDate: string | null;
    kind: "STATE" | "TENANT" | "BASE";
  } | null;
}

export interface RuleCatalogueEntry {
  key: string;
  kind: "RATE" | "AMOUNT" | "NUMBER" | "BOOLEAN" | "OPTION" | "TABLE" | "JSON";
  group: string;
  unit: string | null;
  min: number | null;
  max: number | null;
  options: { code: string; label: string }[] | null;
  description: string | null;
}

export interface RuleDiffView {
  ruleKey: string;
  category: string | null;
  from: string;
  before: unknown;
  after: unknown;
}
