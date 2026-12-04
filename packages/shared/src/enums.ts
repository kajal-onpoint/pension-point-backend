/** Enumerations shared by API, web and engines. Mirrored as Postgres enums or check constraints. */
export const LANGUAGES = ["en", "mr"] as const;
export type Language = (typeof LANGUAGES)[number];

export const PENSION_CATEGORIES = [
  "SUPERANNUATION",
  "RETIRING",
  "INVALID",
  "COMPENSATION",
  "COMPULSORY",
  "COMPASSIONATE",
  "FAMILY",
  "PROVISIONAL",
] as const;
export type PensionCategory = (typeof PENSION_CATEGORIES)[number];

export const RULE_STATUSES = ["CONFIRMED_OBS", "CANDIDATE", "TO_CONFIRM"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

/** What a government resolution changes (GR register, story 1.7). */
export const GR_TYPES = [
  "PAY_COMMISSION",
  "PENSION",
  "PENSION_REVISION",
  "DR",
  "FAMILY_PENSION",
  "COMMUTATION",
  "GRATUITY",
  "OTHER",
] as const;
export type GrType = (typeof GR_TYPES)[number];

/** READ = the GR text was read and checked; VERIFY = entered from memory or a secondary source. */
export const GR_CONFIDENCES = ["READ", "VERIFY"] as const;
export type GrConfidence = (typeof GR_CONFIDENCES)[number];

/**
 * Codes of the pay commissions in the seeded master (shared with case pay history). The master is
 * admin data: any code that matches PAY_COMMISSION_CODE_RE and exists in the tenant's master is
 * valid, so an 8th commission needs no code change (brief Part 3 §3.2).
 */
export const PAY_COMMISSION_CODES = ["4PC", "5PC", "6PC", "7PC"] as const;
export const PAY_COMMISSION_CODE_RE = /^[0-9A-Z][0-9A-Z_-]{1,15}$/;
export type PayCommissionCode = string;

/** Life cycle of a GR adoption or a tenant-recorded GR (maker-checker). */
export const APPROVAL_STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "ACTIVE",
  "REJECTED",
  "SUPERSEDED",
  "WITHDRAWN",
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const GR_ADOPTION_DECISIONS = ["ADOPTED", "DECLINED"] as const;
export type GrAdoptionDecision = (typeof GR_ADOPTION_DECISIONS)[number];

export const TENANT_STATUSES = ["SETUP", "UAT", "LIVE", "SUSPENDED"] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/** Maharashtra local-body types (D-16, ADR-005). Each has one body-type preset. */
export const BODY_TYPES = [
  "MUNICIPAL_CORPORATION",
  "MUNICIPAL_COUNCIL",
  "NAGAR_PANCHAYAT",
  "ZILLA_PARISHAD",
] as const;
export type BodyType = (typeof BODY_TYPES)[number];

/** How pensions reach the bank: own fund through a bank, or through the district treasury (ZP). */
export const PAYMENT_ROUTES = ["OWN_FUND_BANK", "TREASURY"] as const;
export type PaymentRoute = (typeof PAYMENT_ROUTES)[number];

/** Lifecycle of a rule revision (docs/02, CLAUDE.md §2.2). Seeds only create DRAFT or ACTIVE. */
export const REVISION_STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "ACTIVE",
  "SUPERSEDED",
  "REJECTED",
] as const;
export type RevisionStatus = (typeof REVISION_STATUSES)[number];
export const AUDIT_ACTOR_TYPES = [
  "USER",
  "PLATFORM_USER",
  "PENSIONER",
  "SYSTEM",
  "ANONYMOUS",
] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];
