/**
 * Pay-commission master (brief Part 2 §2.1, Part 3 §3.2): DTOs shared by the seed loader, the API,
 * the web and the case intake.
 *
 * - STATE commissions come from the platform master (seed/pay). Each is linked to the state GR that
 *   brought it in; the tenant adopts that GR (GR configuration) with its own date, and the
 *   commission is in force for the tenant from then.
 * - A tenant can record its own commission (or its own tables for a state one, same code), with
 *   maker-checker. An 8th commission is one more record, not a code change.
 * Levels keep the engine's shape (packages/rules-engine PayLevel), so they pass through unchanged.
 */
import { z } from "zod";
import { PAY_COMMISSION_CODE_RE, type ApprovalStatus } from "./enums.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "errors.common.dateFormat");
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === "" ? undefined : v));
const amount = z.number().int().min(0).max(10_000_000);

export const PAY_STRUCTURE_TYPES = ["SCALE", "PAY_BAND_GP", "PAY_MATRIX"] as const;
export type PayStructureTypeCode = (typeof PAY_STRUCTURE_TYPES)[number];

export const payCommissionCode = z.string().regex(PAY_COMMISSION_CODE_RE);

export const payLevelSchema = z
  .object({
    code: z.string().trim().min(1).max(40),
    label: z.string().trim().max(120).nullable().optional(),
    scale: z
      .string()
      .regex(/^\d+(-\d+-\d+)+$/, "errors.pay.scaleFormat")
      .nullable()
      .optional(),
    band: z.string().trim().max(20).nullable().optional(),
    band_min: amount.nullable().optional(),
    band_max: amount.nullable().optional(),
    grade_pay: amount.nullable().optional(),
    cells: z.array(amount).max(80).nullable().optional(),
  })
  .strict();
export type PayLevelInput = z.infer<typeof payLevelSchema>;

export const fitmentSchema = z
  .object({
    factor: z.number().positive().max(10),
    round_up_to: z.number().int().positive().max(1000).nullable().optional(),
  })
  .strict();

export const concordanceRowSchema = z
  .object({
    from_level: z.string().trim().min(1).max(40),
    to_level: z.string().trim().min(1).max(40),
  })
  .strict();

// ---------------------------------------------------------------- seed file

export const payCommissionSeedSchema = z
  .object({
    code: payCommissionCode,
    name_en: z.string().min(1),
    name_mr: z.string().optional(),
    structure_type: z.enum(PAY_STRUCTURE_TYPES),
    effective_from: isoDate,
    effective_to: isoDate.nullable().optional(),
    /** state GR (gr_no in the rule baseline) that brought it in */
    gr_no: z.string().optional(),
    confidence: z.enum(["READ", "VERIFY"]),
    note: z.string().optional(),
    /** matrix construction, kept for reference (cells are listed in full) */
    matrix_rule: z.object({ rate: z.number(), round_to: z.number().int() }).optional(),
    fitment: fitmentSchema.nullable().optional(),
    concordance_from: payCommissionCode.nullable().optional(),
    concordance: z.array(concordanceRowSchema).optional(),
    levels: z.array(payLevelSchema),
  })
  .strict();
export type PayCommissionSeed = z.infer<typeof payCommissionSeedSchema>;

export const payMasterSeedSchema = z
  .object({
    master: z.literal("maharashtra-pay-commissions"),
    version: z.string().min(1),
    warning: z.string().optional(),
    pay_commissions: z.array(payCommissionSeedSchema),
  })
  .strict()
  .superRefine((m, ctx) => {
    const codes = m.pay_commissions.map((p) => p.code);
    const dup = codes.find((c, i) => codes.indexOf(c) !== i);
    if (dup)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate pay commission ${dup}` });
  });
export type PayMasterSeed = z.infer<typeof payMasterSeedSchema>;

// ---------------------------------------------------------------- API input

export const tenantPayCommissionUpsertSchema = z
  .object({
    code: payCommissionCode,
    nameEn: z.string().trim().min(1).max(200),
    nameMr: optText(200),
    structureType: z.enum(PAY_STRUCTURE_TYPES),
    effectiveFrom: isoDate,
    effectiveTo: isoDate.nullable().optional(),
    /** GR or General Body resolution that brought it in */
    grRef: optText(120),
    grDate: isoDate.nullable().optional(),
    note: optText(1000),
    fitment: fitmentSchema.nullable().optional(),
    concordanceFrom: payCommissionCode.nullable().optional(),
    concordance: z.array(concordanceRowSchema).max(400).default([]),
    levels: z.array(payLevelSchema).min(1).max(200),
  })
  .strict();
export type TenantPayCommissionUpsert = z.infer<typeof tenantPayCommissionUpsertSchema>;

export const payInForceQuerySchema = z.object({ date: isoDate }).strict();

export const payFitSchema = z
  .object({
    fromCode: payCommissionCode,
    fromLevel: z.string().trim().min(1).max(40),
    basic: amount,
    gradePay: amount.nullable().optional(),
    toCode: payCommissionCode,
  })
  .strict();
export type PayFitInput = z.infer<typeof payFitSchema>;

export const payCheckSchema = z
  .object({
    level: z.string().trim().min(1).max(40),
    basic: amount,
    gradePay: amount.nullable().optional(),
  })
  .strict();
export type PayCheckInput = z.infer<typeof payCheckSchema>;

// ---------------------------------------------------------------- views

/** IN_FORCE / NOT_ADOPTED for state commissions; the approval status for tenant records. */
export type PayCommissionTenantState = "IN_FORCE" | "NOT_ADOPTED" | ApprovalStatus | "WITHDRAWN";

export interface PayCommissionView {
  id: string;
  source: "STATE" | "TENANT";
  code: string;
  nameEn: string;
  nameMr: string | null;
  structureType: PayStructureTypeCode;
  /** the state-wide (or recorded) start date */
  statewideFrom: string;
  /** for the tenant, after its adoption date; null when not in force */
  effectiveFrom: string | null;
  effectiveTo: string | null;
  state: PayCommissionTenantState;
  gr: { id: string | null; grNo: string; grDate: string | null } | null;
  confidence: "READ" | "VERIFY" | "TENANT";
  note: string | null;
  levelCount: number;
  fitment: { factor: number; round_up_to?: number | null } | null;
  concordanceFrom: string | null;
  /** the tenant's record replaces the state commission of the same code */
  replacesState: boolean;
  tenantRecord: {
    status: string;
    makerId: string | null;
    checkerId: string | null;
    submittedAt: string | null;
    decidedAt: string | null;
    decisionReason: string | null;
    version: number;
  } | null;
}

export interface PayLevelsView {
  code: string;
  structureType: PayStructureTypeCode;
  levels: PayLevelInput[];
  fitment: { factor: number; round_up_to?: number | null } | null;
  concordanceFrom: string | null;
  concordance: { from_level: string; to_level: string }[];
}

export interface PayFitView {
  ok: boolean;
  error: string | null;
  level: string | null;
  basic: number | null;
  gradePay: number | null;
  capped: boolean;
  steps: { text: string; value: number | string }[];
}

export interface PayCheckView {
  ok: boolean;
  error: string | null;
}
