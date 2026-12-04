/**
 * Tenant admin configuration API (stories 1.1-1.3, PP-2-1, 2-2, 2-10, 2-12). Request schemas are
 * shared by the API (validation) and the admin screens (form checks).
 */
import { z } from "zod";
import { reasonSchema } from "./access-dto.js";
import { NUMBER_SERIES_RESET_POLICIES } from "./number-series.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "common.dateFormat");
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/, "config.codeFormat");
const nameEn = z.string().trim().min(2, "common.required").max(150);
const nameMr = z.string().trim().max(150).nullish();
const text = (max: number) => z.string().trim().max(max).nullish();
const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "config.branding.hexFormat");
const version = z.number().int().min(1);

// ---------------------------------------------------------------- profile (PP-2-1)

export const SIGNATORY_PURPOSES = ["PPO", "GPO", "CPO", "BILL", "GENERAL"] as const;
export type SignatoryPurpose = (typeof SIGNATORY_PURPOSES)[number];

/** Authorised signatories are effective-dated (an order uses the one in force on its date). */
export const signatoryCreateSchema = z
  .object({
    purpose: z.enum(SIGNATORY_PURPOSES),
    designationId: z.string().uuid(),
    nameEn: z.string().trim().min(2).max(150),
    nameMr: text(150),
    fromDate: isoDate,
    toDate: isoDate.nullish(),
  })
  .strict()
  .refine((s) => !s.toDate || s.toDate >= s.fromDate, {
    message: "common.dateRange",
    path: ["toDate"],
  });
export const signatoryEndSchema = z.object({ toDate: isoDate, reason: reasonSchema }).strict();

export interface SignatoryView {
  id: string;
  purpose: SignatoryPurpose;
  designationId: string;
  designationName: string;
  nameEn: string;
  nameMr: string | null;
  fromDate: string;
  toDate: string | null;
}

export const profileDetailsSchema = z
  .object({
    addressEn: text(500),
    addressMr: text(500),
    phone: z
      .string()
      .trim()
      .regex(/^[0-9+\-() ]{6,20}$/, "config.profile.phoneFormat")
      .nullish()
      .or(z.literal("")),
    email: z.string().trim().email("config.profile.emailFormat").nullish().or(z.literal("")),
    website: text(200),
    ddoCode: text(50),
    treasury: text(150),
    subTreasury: text(150),
    headOfAccount: text(200),
    outwardNoFormat: text(100),
    letterheadLine: text(300),
  })
  .strict();
export type ProfileDetails = z.infer<typeof profileDetailsSchema>;

export const profileUpdateSchema = z
  .object({
    productNameEn: z.string().trim().min(2).max(100),
    productNameMr: text(100),
    fyStartMonth: z.number().int().min(1).max(12),
    details: profileDetailsSchema,
    version,
  })
  .strict();
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;

export interface TenantProfileView {
  tenantCode: string;
  nameEn: string;
  nameMr: string;
  type: string;
  district: string | null;
  status: string;
  productNameEn: string | null;
  productNameMr: string | null;
  fyStartMonth: number;
  paymentRoute: string;
  billTemplate: string;
  paymentFileFormat: string;
  details: ProfileDetails;
  version: number;
  branding: BrandingColours & { logo?: string | null };
  brandingVersion: number;
}

// ---------------------------------------------------------------- branding

export const brandingColoursSchema = z
  .object({
    primary: hex,
    secondary: hex,
    accent: hex,
    accent2: hex,
    background: hex,
  })
  .strict();
export type BrandingColours = z.infer<typeof brandingColoursSchema>;

export const brandingUpdateSchema = z
  .object({ colours: brandingColoursSchema, version, reason: reasonSchema })
  .strict();

// ---------------------------------------------------------------- organisation masters (PP-2-2)

export const departmentUpsertSchema = z
  .object({
    code,
    nameEn,
    nameMr,
    parentId: z.string().uuid().nullish(),
    active: z.boolean().default(true),
  })
  .strict();
export const departmentUpdateSchema = departmentUpsertSchema.extend({ version }).strict();

export const OFFICE_TYPES = [
  "HEAD_OFFICE",
  "PRABHAG_SAMITI",
  "WARD_OFFICE",
  "ZONE",
  "DIVISIONAL_OFFICE",
  "OTHER",
] as const;

export const officeUpsertSchema = z
  .object({
    code,
    nameEn,
    nameMr,
    type: z.enum(OFFICE_TYPES),
    parentId: z.string().uuid().nullish(),
    active: z.boolean().default(true),
  })
  .strict();
export const officeUpdateSchema = officeUpsertSchema.extend({ version }).strict();

export const DESIGNATION_GROUPS = ["A", "B", "C", "D"] as const;

export const designationUpsertSchema = z
  .object({
    code,
    nameEn,
    nameMr,
    group: z.enum(DESIGNATION_GROUPS),
    isApprover: z.boolean().default(false),
    // Validated against the active superannuation rule elsewhere; here only a sane range.
    superannuationAgeOverride: z.number().int().min(50).max(70).nullish(),
    active: z.boolean().default(true),
  })
  .strict();
export const designationUpdateSchema = designationUpsertSchema.extend({ version }).strict();

export interface DepartmentView {
  id: string;
  code: string;
  nameEn: string;
  nameMr: string | null;
  parentId: string | null;
  active: boolean;
  version: number;
}
export interface OfficeView extends DepartmentView {
  type: string;
}
export interface DesignationView {
  id: string;
  code: string;
  nameEn: string;
  nameMr: string | null;
  group: (typeof DESIGNATION_GROUPS)[number];
  isApprover: boolean;
  superannuationAgeOverride: number | null;
  active: boolean;
  version: number;
}

// ---------------------------------------------------------------- number series (PP-2-10)

/** A change is proposed by one admin and approved by another (maker-checker, docs/03 §7). */
export const numberSeriesProposeSchema = z
  .object({
    pattern: z.string().trim().min(1).max(80),
    resetPolicy: z.enum(NUMBER_SERIES_RESET_POLICIES),
    version,
    reason: reasonSchema,
  })
  .strict();
export const numberSeriesDecisionSchema = z
  .object({ version, reason: reasonSchema.optional() })
  .strict();
export const numberSeriesRejectSchema = z.object({ version, reason: reasonSchema }).strict();

export interface NumberSeriesView {
  id: string;
  docType: string;
  pattern: string;
  resetPolicy: (typeof NUMBER_SERIES_RESET_POLICIES)[number];
  currentValue: number;
  /** Next number if one were issued today (no number is consumed). */
  nextPreview: string;
  pending: {
    pattern: string;
    resetPolicy: (typeof NUMBER_SERIES_RESET_POLICIES)[number];
    reason: string;
    proposedBy: string | null;
    proposedByName: string | null;
    proposedAt: string;
    preview: string;
  } | null;
  version: number;
}

// ---------------------------------------------------------------- monthly cycle (PP-2-12)

export const LUMP_SUM_ROUTINGS = ["MONTHLY_BILL", "SEPARATE_BILL"] as const;
export const TREASURY_MODES = ["MANUAL", "FILE_UPLOAD", "API"] as const;
export const BANK_FILE_FORMATS = ["CSV_GENERIC", "NEFT_BULK", "SBI_CMP", "PFMS"] as const;

export const cycleSettingsUpdateSchema = z
  .object({
    openDay: z.number().int().min(1).max(28),
    cutoffDay: z.number().int().min(1).max(28),
    lumpSumRouting: z.enum(LUMP_SUM_ROUTINGS),
    treasuryMode: z.enum(TREASURY_MODES),
    bankFileFormat: z.enum(BANK_FILE_FORMATS),
    lcDueMonth: z.number().int().min(1).max(12),
    lcGraceMonths: z.number().int().min(0).max(24).nullable(),
    lcExemptFirstMonths: z.number().int().min(0).max(24).nullable(),
    autoDetach: z.boolean(),
    version,
    reason: reasonSchema,
  })
  .strict()
  .refine((c) => c.cutoffDay >= c.openDay, {
    message: "config.cycle.cutoffBeforeOpen",
    path: ["cutoffDay"],
  });

export type CycleSettingsView = Omit<z.infer<typeof cycleSettingsUpdateSchema>, "reason">;

// ---------------------------------------------------------------- GR register (1.7, read-only)

export interface GovernmentResolutionView {
  id: string;
  grNo: string;
  grDate: string;
  subjectEn: string;
  subjectMr: string | null;
  issuingDepartment: string | null;
  statewideEffectiveFrom: string | null;
  /** Baseline rule keys whose revisions cite this GR. */
  ruleKeys: string[];
}

// ---------------------------------------------------------------- users (PP-2-3)

export const userStatusChangeSchema = z.object({ reason: reasonSchema }).strict();

export interface UserPostingView {
  id: string;
  designationId: string | null;
  designationName: string | null;
  scopeType: "ALL" | "DEPARTMENTS" | "OFFICES";
  scopeIds: string[];
  scopeNames: string[];
  roleCodes: string[];
  isActing: boolean;
  fromDate: string;
  toDate: string | null;
}

export interface UserView {
  id: string;
  username: string;
  name: string;
  email: string | null;
  status: "INVITED" | "ACTIVE" | "DISABLED";
  lastLoginAt: string | null;
  postings: UserPostingView[];
  version: number;
}
