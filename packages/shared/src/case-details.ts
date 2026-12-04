/**
 * Full pension case intake (story 1.10, docs/01 PP-4-1..4-7, docs/06 §5). Everything a
 * Maharashtra local-body pension file holds: the service book, the Last Pay Certificate, the
 * pension papers the employee signs, family and nominations, no-dues certificates and the
 * document checklist.
 *
 * Draft saves accept partial data (every field is optional). `caseReadiness` says what is still
 * missing; the API refuses to submit a case that has errors. No rate, age or table lives here:
 * break types, the 10-month count and the commutation maximum come from rule revisions and are
 * passed in by the caller (CLAUDE.md §2.2).
 *
 * Privacy (CLAUDE.md §2.8): Aadhaar last 4 only; the bank account is last 4 only; no religion,
 * caste or similar fields.
 */
import { z } from "zod";
import { INTAKE_FIELDS, isRequired, isVisible, type IntakeConfig } from "./intake-config.js";
import { PAY_COMMISSION_CODE_RE, type PayCommissionCode } from "./enums.js";

// ---------------------------------------------------------------- vocabularies

export const TRANSACTION_TYPES = [
  "NEW",
  "REVISION",
  "REVISED_PPO",
  "FAMILY_CONVERSION",
  "TRANSFER",
] as const;
export const PENSIONER_TYPES = ["SELF", "FAMILY"] as const;
/** OPS is calculated; NPS and RNPS are recorded only (CLAUDE.md §8). */
export const PENSION_SCHEMES = ["OPS", "NPS", "RNPS"] as const;
export const CASE_SOURCES = ["RETIREMENT_LIST", "DEATH_INTIMATION", "APPLICATION"] as const;
/**
 * Level codes on pay rows: 7PC 'S-1'..'S-30', 6PC '<band>/<grade pay>' e.g. 'PB-2/4300',
 * 5PC and 4PC the scale string without spaces e.g. '5500-175-9000'.
 */
export const PAY_STRUCTURE_OF: Record<PayCommissionCode, "SCALE" | "PAY_BAND_GP" | "PAY_MATRIX"> = {
  "4PC": "SCALE",
  "5PC": "SCALE",
  "6PC": "PAY_BAND_GP",
  "7PC": "PAY_MATRIX",
};

export const DOB_PROOF_TYPES = [
  "BIRTH_CERTIFICATE",
  "SCHOOL_LEAVING_CERTIFICATE",
  "SERVICE_BOOK_ENTRY",
  "OTHER",
] as const;
export const APPOINTMENT_NATURES = ["PERMANENT", "TEMPORARY", "REGULARISED"] as const;
export const EMPLOYEE_GROUPS = ["A", "B", "C", "D"] as const;
export const SERVICE_BODY_TYPES = [
  "THIS_BODY",
  "OTHER_LOCAL_BODY",
  "STATE_GOVT",
  "CENTRAL_GOVT",
  "DEPUTATION",
] as const;
export const PROCEEDINGS_KINDS = ["DEPARTMENTAL", "JUDICIAL"] as const;
export const FIXATION_REASONS = [
  "APPOINTMENT",
  "ANNUAL_INCREMENT",
  "PROMOTION",
  "ASSURED_PROGRESSION",
  "PAY_REVISION",
  "STEPPING_UP",
  "PENALTY_REDUCTION",
  "OTHER",
] as const;
export const RELATIONS = [
  "SPOUSE",
  "SON",
  "DAUGHTER",
  "FATHER",
  "MOTHER",
  "BROTHER",
  "SISTER",
  "OTHER",
] as const;
export const MARITAL_STATUSES = ["UNMARRIED", "MARRIED", "WIDOWED", "DIVORCED"] as const;
export const RECOVERY_TYPES = [
  "HBA",
  "VEHICLE_ADVANCE",
  "FESTIVAL_ADVANCE",
  "EXCESS_PAY",
  "QUARTERS_LICENCE_FEE",
  "COURT_ORDER",
  "OTHER",
] as const;
export const RECOVERY_SOURCES = ["PENSION", "GRATUITY"] as const;
export const DUES_CERTIFICATE_TYPES = [
  "NO_DUES_ACCOUNTS",
  "NO_DUES_STORES",
  "NO_DUES_LIBRARY",
  "NO_DUES_HOUSING",
  "ACCOMMODATION_NOC",
  "NO_INQUIRY_VIGILANCE",
  "UNDERTAKING_REFUND",
] as const;
export const CHECK_STATUSES = ["RECEIVED", "PENDING", "NOT_APPLICABLE"] as const;
export const DEATH_TYPES = ["IN_SERVICE", "AFTER_RETIREMENT"] as const;

// ---------------------------------------------------------------- field schemas

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const optDate = isoDate.nullable().optional();
const optText = (max = 200) => z.string().trim().max(max).nullable().optional();
const money = z.coerce.number().min(0).max(100_000_000);
const optMoney = money.nullable().optional();
const optBool = z.boolean().nullable().optional();
const optInt = (max: number) => z.number().int().min(0).max(max).nullable().optional();
/** Up to one decimal place (avoids Zod `multipleOf(0.1)` float false positives e.g. 168). */
const optHeightCm = z
  .number()
  .min(0)
  .max(300)
  .refine((n) => Math.abs(Math.round(n * 10) - n * 10) < 1e-6, "At most one decimal place")
  .nullable()
  .optional();
const optEnum = <T extends readonly [string, ...string[]]>(v: T) => z.enum(v).nullable().optional();

export const addressSchema = z
  .object({
    line1: optText(200),
    line2: optText(200),
    city: optText(80),
    district: optText(80),
    pin: z
      .string()
      .regex(/^\d{6}$/, "PIN is 6 digits")
      .nullable()
      .optional(),
  })
  .strict();
export type Address = z.infer<typeof addressSchema>;

export const caseHeaderSchema = z
  .object({
    pensionerType: optEnum(PENSIONER_TYPES),
    scheme: optEnum(PENSION_SCHEMES),
    payCommissionCode: z.string().regex(PAY_COMMISSION_CODE_RE).nullable().optional(),
    caseSource: optEnum(CASE_SOURCES),
    inwardNo: optText(40),
    inwardDate: optDate,
    applicationDate: optDate,
    pensionCommencementDate: optDate,
  })
  .strict();

export const casePersonalSchema = z
  .object({
    nameMr: optText(120),
    /** Maharashtra Sevaarth ID (optional; hidden unless the tenant shows it) */
    sevaarthId: optText(20),
    fatherOrHusbandName: optText(120),
    dobProofType: optEnum(DOB_PROOF_TYPES),
    aadhaarLast4: z
      .string()
      .regex(/^\d{4}$/, "Last 4 digits only")
      .nullable()
      .optional(),
    pan: z.preprocess(
      (v) => (typeof v === "string" && v.trim() ? v.trim().toUpperCase() : v),
      z
        .union([z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, "PAN looks like ABCDE1234F"), z.null()])
        .optional(),
    ),
    heightCm: optHeightCm,
    identificationMark1: optText(120),
    identificationMark2: optText(120),
    bloodGroup: optText(5),
    mobile: z
      .string()
      .regex(/^[6-9]\d{9}$/, "10-digit mobile number")
      .nullable()
      .optional(),
    email: z.string().email().max(120).nullable().optional(),
    presentAddress: addressSchema.nullable().optional(),
    postRetirementAddress: addressSchema.nullable().optional(),
    postRetirementSameAsPresent: optBool,
  })
  .strict();

export const servicePeriodSchema = z
  .object({
    fromDate: isoDate,
    toDate: isoDate,
    post: optText(120),
    bodyType: z.enum(SERVICE_BODY_TYPES),
    bodyName: optText(160),
    payCommissionCode: z.string().regex(PAY_COMMISSION_CODE_RE).nullable().optional(),
    qualifying: z.boolean(),
    pensionContributionReceived: optBool,
    serviceBookRef: optText(60),
    remarks: optText(300),
  })
  .strict();
export type ServicePeriod = z.infer<typeof servicePeriodSchema>;

export const serviceBreakSchema = z
  .object({
    fromDate: isoDate,
    toDate: isoDate,
    /** code from the tenant's `break_types` rate table */
    breakType: z.string().trim().min(1).max(40),
    orderRef: optText(80),
    condoned: optBool,
    condonationOrderRef: optText(80),
    condonationDate: optDate,
    remarks: optText(300),
  })
  .strict();
export type ServiceBreak = z.infer<typeof serviceBreakSchema>;

export const caseServiceSchema = z
  .object({
    dateOfFirstAppointment: optDate,
    appointmentNature: optEnum(APPOINTMENT_NATURES),
    regularisationDate: optDate,
    confirmationDate: optDate,
    group: optEnum(EMPLOYEE_GROUPS),
    officeName: optText(160),
    wardName: optText(120),
    /** non-superannuation exit: VRS acceptance, compulsory retirement, medical board… */
    exitOrderNo: optText(80),
    exitOrderDate: optDate,
    vrsNoticeDate: optDate,
    medicalBoardCertNo: optText(80),
    medicalBoardDate: optDate,
    placeOfDeath: optText(120),
    addedYears: optInt(40),
    addedMonths: optInt(11),
    addedDays: optInt(29),
    addedServiceOrderRef: optText(80),
    proceedingsPending: optBool,
    proceedingsKind: optEnum(PROCEEDINGS_KINDS),
    proceedingsOrderRef: optText(80),
    proceedingsRemarks: optText(500),
    periods: z.array(servicePeriodSchema).max(60).optional(),
    breaks: z.array(serviceBreakSchema).max(60).optional(),
  })
  .strict();

/** Pay components shared by the pay at retirement, fixations and the 10 month rows. */
const payComponents = {
  payCommissionCode: z.string().regex(PAY_COMMISSION_CODE_RE).nullable().optional(),
  /** 7PC 'S-14'; 6PC 'PB-2/4300'; 5PC/4PC scale e.g. '5500-175-9000' */
  levelCode: optText(40),
  /** 7PC matrix cell index (1-based), when known */
  payCell: optInt(60),
  /** 7PC basic pay; 6PC pay in the pay band; 5PC/4PC basic in the scale */
  basicPay: optMoney,
  gradePay: optMoney,
  dearnessPay: optMoney,
  npa: optMoney,
  specialPay: optMoney,
  otherPensionable: optMoney,
};

export const payFixationSchema = z
  .object({
    effectiveDate: isoDate,
    reason: z.enum(FIXATION_REASONS),
    orderNo: optText(80),
    orderDate: optDate,
    ...payComponents,
  })
  .strict();
export type PayFixation = z.infer<typeof payFixationSchema>;

export const payMonthSchema = z
  .object({
    /** first day of the month, YYYY-MM-01 */
    month: isoDate,
    ...payComponents,
    /** days on EOL or half pay inside the month (shown; Q-37) */
    eolDays: optInt(31),
    remarks: optText(200),
  })
  .strict();
export type PayMonth = z.infer<typeof payMonthSchema>;

export const casePaySchema = z
  .object({
    ...payComponents,
    daAmount: optMoney,
    lpcNo: optText(60),
    lpcDate: optDate,
    /** increment that would fall due the day after retirement (captured only, Q-38) */
    notionalIncrementDate: optDate,
    fixations: z.array(payFixationSchema).max(80).optional(),
    months: z.array(payMonthSchema).max(24).optional(),
  })
  .strict();

export const familyMemberSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    relation: z.enum(RELATIONS),
    gender: optEnum(["M", "F", "O"] as const),
    dateOfBirth: optDate,
    maritalStatus: optEnum(MARITAL_STATUSES),
    dateOfMarriage: optDate,
    isDisabled: optBool,
    disabilityCertRef: optText(80),
    isDependent: optBool,
    isGovtEmployeeOrPensioner: optBool,
    guardianName: optText(120),
    guardianRelation: optText(40),
    dateOfDeath: optDate,
    divorcedOrSeparated: optBool,
    /** the person who claims family pension (FAMILY cases) */
    isClaimant: optBool,
    /** gratuity nomination share in percent */
    nominationPct: z.coerce.number().min(0).max(100).nullable().optional(),
  })
  .strict();
export type FamilyMember = z.infer<typeof familyMemberSchema>;

export const caseFamilySchema = z
  .object({
    deathType: optEnum(DEATH_TYPES),
    members: z.array(familyMemberSchema).max(20).optional(),
  })
  .strict();

export const caseBankSchema = z
  .object({
    bankName: optText(120),
    branch: optText(120),
    jointWithSpouse: optBool,
    treasuryName: optText(120),
  })
  .strict();

export const caseCommutationSchema = z
  .object({
    opted: optBool,
    applicationDate: optDate,
  })
  .strict();

export const caseGratuitySchema = z
  .object({
    provisionalPaidAmount: optMoney,
    provisionalOrderNo: optText(80),
    provisionalVoucherNo: optText(80),
    provisionalPaidOn: optDate,
    withheldAmount: optMoney,
    withheldReason: optText(300),
  })
  .strict();

export const recoverySchema = z
  .object({
    type: z.enum(RECOVERY_TYPES),
    fromSource: z.enum(RECOVERY_SOURCES),
    sanctionAmount: optMoney,
    fromDate: optDate,
    toDate: optDate,
    instalmentsTotal: optInt(1000),
    instalmentsPaid: optInt(1000),
    instalmentAmount: optMoney,
    balanceAmount: money,
    orderRef: optText(80),
    remarks: optText(300),
  })
  .strict();
export type Recovery = z.infer<typeof recoverySchema>;

export const duesCertificateSchema = z
  .object({
    certificateType: z.enum(DUES_CERTIFICATE_TYPES),
    status: z.enum(CHECK_STATUSES),
    issuingAuthority: optText(120),
    certificateNo: optText(80),
    issuedOn: optDate,
    quartersVacatedOn: optDate,
    remarks: optText(300),
  })
  .strict();
export type DuesCertificate = z.infer<typeof duesCertificateSchema>;

/** Recorded with the file, not calculated in v1 (brief §J). */
export const otherBenefitsSchema = z
  .object({
    leaveEncashmentDays: optInt(1000),
    leaveEncashmentAmount: optMoney,
    gisAmount: optMoney,
    gpfAccountNo: optText(40),
    gpfFinalAmount: optMoney,
    remarks: optText(500),
  })
  .strict();

export const documentCheckSchema = z
  .object({
    documentTypeCode: z.string().trim().min(1).max(40),
    status: z.enum(CHECK_STATUSES),
    receivedOn: optDate,
    remarks: optText(300),
  })
  .strict();
export type DocumentCheck = z.infer<typeof documentCheckSchema>;

export const caseDetailsSchema = z
  .object({
    header: caseHeaderSchema.optional(),
    personal: casePersonalSchema.optional(),
    service: caseServiceSchema.optional(),
    pay: casePaySchema.optional(),
    family: caseFamilySchema.optional(),
    bank: caseBankSchema.optional(),
    commutation: caseCommutationSchema.optional(),
    gratuity: caseGratuitySchema.optional(),
    recoveries: z.array(recoverySchema).max(40).optional(),
    dues: z.array(duesCertificateSchema).max(40).optional(),
    otherBenefits: otherBenefitsSchema.optional(),
    documents: z.array(documentCheckSchema).max(60).optional(),
  })
  .strict();
export type CaseDetails = z.infer<typeof caseDetailsSchema>;

export const CASE_SECTIONS = [
  "header",
  "personal",
  "service",
  "pay",
  "family",
  "bank",
  "commutation",
  "gratuity",
  "recoveries",
  "dues",
  "otherBenefits",
  "documents",
] as const;
export type CaseSection = (typeof CASE_SECTIONS)[number];

// ---------------------------------------------------------------- derived figures

type PayLike = {
  basicPay?: number | null | undefined;
  gradePay?: number | null | undefined;
  dearnessPay?: number | null | undefined;
  npa?: number | null | undefined;
  specialPay?: number | null | undefined;
  otherPensionable?: number | null | undefined;
};

/**
 * Emoluments of a pay row in paise-free rupees: basic (or pay in band) + grade pay + dearness
 * pay + NPA + special pay + other pensionable pay. Integer-rupee inputs, so plain addition is
 * exact; the rules engine re-reads the figures with decimal.js.
 */
export function payRowTotal(p: PayLike | null | undefined): number {
  if (!p) return 0;
  const parts = [p.basicPay, p.gradePay, p.dearnessPay, p.npa, p.specialPay, p.otherPensionable];
  return Math.round(parts.reduce<number>((a, b) => a + (b ?? 0) * 100, 0)) / 100;
}

/** YYYY-MM-01 of each of the `count` months ending with the month of `endDate`, oldest first. */
export function monthsEnding(endDate: string, count: number): string[] {
  const [y, m] = endDate.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const idx = y * 12 + (m - 1) - i;
    out.push(`${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}-01`);
  }
  return out;
}

/** Age in completed years on a date. */
export function ageOn(dob: string, on: string): number {
  const [by, bm, bd] = dob.split("-").map(Number) as [number, number, number];
  const [y, m, d] = on.split("-").map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// ---------------------------------------------------------------- readiness

export interface ReadinessIssue {
  section: CaseSection | "case";
  /** intake field key (`section.field`) or a row path, e.g. "service.breaks.0.toDate" */
  field: string;
  /** i18n key under `caseReady.*` */
  code: string;
  severity: "error" | "warning";
  params?: Record<string, string | number>;
}

export interface ReadinessCore {
  category: string;
  employeeNo: string | null;
  dateOfBirth: string;
  dateOfJoining: string;
  eventDate: string;
  commutationPct: number | null;
  bankIfsc: string | null;
  bankAccountLast4: string | null;
}

export interface ReadinessConfig {
  /** tenant intake configuration (merged baseline + tenant + GR requirements) */
  intake: IntakeConfig;
  /** `avg_pay_months` for the event date (rule) */
  avgPayMonths: number | null;
  /** codes of the `break_types` rate table for the event date (rule) */
  breakTypes: readonly string[];
  /** `commutation_max_pct` for the event date, as a fraction (rule) */
  commutationMaxPct: number | null;
  /** document type codes mandatory for this case's category (tenant checklist matrix + GRs) */
  mandatoryDocuments: readonly string[];
}

const empty = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  v === "" ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === "object" && !Array.isArray(v) && Object.values(v as object).every(empty));

type StructuralOpts = { shown?: (fieldKey: string) => boolean };

/**
 * Cross-field date and order checks. Run on the client while typing and from `caseReadiness`
 * (same messages on the field and in review).
 */
export function intakeStructuralIssues(
  core: ReadinessCore,
  d: CaseDetails,
  opts?: StructuralOpts,
): ReadinessIssue[] {
  const shown = opts?.shown ?? (() => true);
  const out: ReadinessIssue[] = [];
  const push = (
    section: ReadinessIssue["section"],
    field: string,
    code: string,
    severity: ReadinessIssue["severity"] = "error",
    params?: ReadinessIssue["params"],
  ) =>
    out.push(
      params ? { section, field, code, severity, params } : { section, field, code, severity },
    );

  const s = d.service ?? {};
  const h = d.header ?? {};
  const pay = d.pay ?? {};

  if (core.dateOfBirth && core.dateOfJoining && core.dateOfJoining <= core.dateOfBirth)
    push("case", "case.dateOfJoining", "dojAfterDob");
  if (core.dateOfJoining && core.eventDate && core.eventDate < core.dateOfJoining)
    push("case", "case.eventDate", "eventAfterDoj");

  if (s.dateOfFirstAppointment && core.dateOfJoining && s.dateOfFirstAppointment > core.dateOfJoining)
    push("service", "service.dateOfFirstAppointment", "firstAppointmentAfterJoining");
  if (
    s.dateOfFirstAppointment &&
    s.regularisationDate &&
    s.regularisationDate < s.dateOfFirstAppointment
  )
    push("service", "service.regularisationDate", "regularisationBeforeFirstAppointment");
  if (s.regularisationDate && s.confirmationDate && s.confirmationDate < s.regularisationDate)
    push("service", "service.confirmationDate", "confirmationBeforeRegularisation");

  if (core.eventDate && h.pensionCommencementDate && h.pensionCommencementDate < core.eventDate)
    push("header", "header.pensionCommencementDate", "commencementBeforeEvent");

  if (shown("service.periods"))
    for (const [i, per] of (s.periods ?? []).entries()) {
      if (per.fromDate && per.toDate && per.toDate < per.fromDate)
        push("service", `service.periods.${i}.toDate`, "dateOrder");
    }

  if (shown("service.breaks"))
    for (const [i, b] of (s.breaks ?? []).entries()) {
      if (b.fromDate && b.toDate && b.toDate < b.fromDate)
        push("service", `service.breaks.${i}.toDate`, "dateOrder");
      if (
        core.dateOfJoining &&
        core.eventDate &&
        b.fromDate &&
        b.toDate &&
        (b.fromDate < core.dateOfJoining || b.toDate > core.eventDate)
      )
        push("service", `service.breaks.${i}.fromDate`, "breakOutsideService");
    }

  for (const [i, fx] of (pay.fixations ?? []).entries())
    if (fx.effectiveDate && core.eventDate && fx.effectiveDate > core.eventDate)
      push("pay", `pay.fixations.${i}.effectiveDate`, "afterEvent");

  if (shown("recoveries"))
    for (const [i, r] of (d.recoveries ?? []).entries()) {
      if (r.fromDate && r.toDate && r.toDate < r.fromDate)
        push("recoveries", `recoveries.${i}.toDate`, "dateOrder");
    }

  return out;
}

/** Value of each scalar intake field, for the configured "required" check. */
function fieldValues(core: ReadinessCore, d: CaseDetails): Record<string, unknown> {
  const s = d.service ?? {};
  const pay = d.pay ?? {};
  const g = d.gratuity ?? {};
  const v: Record<string, unknown> = {
    "case.employeeNo": core.employeeNo,
    "service.addedService":
      s.addedYears || s.addedMonths || s.addedDays ? s.addedServiceOrderRef : null,
    "service.proceedings": s.proceedingsPending === undefined ? null : s.proceedingsPending,
    "family.nomination": (d.family?.members ?? []).some((m) => (m.nominationPct ?? 0) > 0)
      ? true
      : null,
    "bank.ifsc": core.bankIfsc,
    "bank.accountLast4": core.bankAccountLast4,
    "gratuity.provisional": g.provisionalPaidAmount ?? null,
    "gratuity.withheld": g.withheldAmount ?? null,
    "personal.postRetirementAddress": d.personal?.postRetirementSameAsPresent
      ? "same"
      : d.personal?.postRetirementAddress?.line1,
    "personal.presentAddress": d.personal?.presentAddress?.line1,
    "pay.months": pay.months,
    "pay.fixations": pay.fixations,
    "family.members": d.family?.members,
    "service.periods": s.periods,
    "service.breaks": s.breaks,
    recoveries: d.recoveries,
    dues: d.dues,
    otherBenefits: d.otherBenefits,
    documents: d.documents,
  };
  const sections = d as Record<string, Record<string, unknown> | undefined>;
  for (const f of INTAKE_FIELDS) {
    if (f.key in v) continue;
    const [sec, name] = f.key.split(".") as [string, string];
    v[f.key] = sections[sec]?.[name];
  }
  return v;
}

/**
 * What still blocks submission (errors) and what an approver should look at (warnings).
 * Which fields are mandatory comes from the tenant's intake configuration; the checks in code
 * are structural (date order, the averaging window, shares adding up) and only run on fields
 * the tenant shows. Pure: the API runs it before SUBMIT, the form runs it to badge each step.
 */
export function caseReadiness(
  core: ReadinessCore,
  d: CaseDetails,
  cfg: ReadinessConfig,
): ReadinessIssue[] {
  const out: ReadinessIssue[] = [];
  const ic = cfg.intake;
  const cat = core.category;
  const family = cat === "FAMILY";
  const shown = (k: string) => isVisible(ic, k);
  const push = (
    section: ReadinessIssue["section"],
    field: string,
    code: string,
    severity: ReadinessIssue["severity"] = "error",
    params?: ReadinessIssue["params"],
  ) =>
    out.push(
      params ? { section, field, code, severity, params } : { section, field, code, severity },
    );

  // 1. Configured mandatory fields.
  const values = fieldValues(core, d);
  for (const f of INTAKE_FIELDS) {
    if (f.key === "documents") continue; // handled by the checklist matrix below
    if (isRequired(ic, f.key, cat) && empty(values[f.key])) {
      const grs = ic.fields[f.key]?.requiredByGr;
      push(f.section, f.key, "required", "error", grs?.length ? { gr: grs.join(", ") } : undefined);
    }
  }

  // 2. Structural checks.
  const h = d.header ?? {};
  const s = d.service ?? {};
  const pay = d.pay ?? {};
  out.push(...intakeStructuralIssues(core, d, { shown }));
  if (h.scheme && h.scheme !== "OPS") push("header", "header.scheme", "schemeNotCalculated");
  if (s.proceedingsPending)
    push(
      "service",
      "service.proceedings",
      "proceedingsPending",
      ic.settings.proceedingsBlockSubmit ? "error" : "warning",
    );
  if (shown("service.periods"))
    for (const [i, per] of (s.periods ?? []).entries()) {
      if (per.bodyType !== "THIS_BODY")
        push("service", `service.periods.${i}.bodyType`, "otherBodyService", "warning");
    }
  const breakTypes = new Set(cfg.breakTypes);
  if (shown("service.breaks"))
    for (const [i, b] of (s.breaks ?? []).entries()) {
      if (!breakTypes.has(b.breakType))
        push("service", `service.breaks.${i}.breakType`, "unknownBreakType");
      if (b.condoned && !b.condonationOrderRef)
        push("service", `service.breaks.${i}.condonationOrderRef`, "required");
    }

  if (h.payCommissionCode && pay.payCommissionCode && h.payCommissionCode !== pay.payCommissionCode)
    push("pay", "header.payCommissionCode", "payCommissionMismatch");
  if (pay.payCommissionCode === "6PC" && pay.basicPay && !pay.gradePay)
    push("pay", "pay.gradePay", "gradePayNeeded");
  const months = pay.months ?? [];
  if (shown("pay.months") && cfg.avgPayMonths && months.length > 0) {
    const expected = monthsEnding(core.eventDate, cfg.avgPayMonths);
    if (months.length !== cfg.avgPayMonths) {
      push("pay", "pay.months", "monthsCount", "error", { count: cfg.avgPayMonths });
    } else {
      const got = months.map((m) => m.month).sort();
      if (got.some((m, i) => m !== expected[i]))
        push("pay", "pay.months", "monthsWindow", "error", {
          from: expected[0]!,
          to: expected[expected.length - 1]!,
        });
    }
    for (const [i, m] of months.entries()) {
      if (!(payRowTotal(m) > 0)) push("pay", `pay.months.${i}.basicPay`, "required");
      if (m.payCommissionCode === "6PC" && !m.gradePay)
        push("pay", `pay.months.${i}.gradePay`, "gradePayNeeded");
      if (m.eolDays) push("pay", `pay.months.${i}.eolDays`, "eolInAverage", "warning");
    }
  }
  const members = d.family?.members ?? [];
  if (family && members.filter((m) => m.isClaimant).length !== 1)
    push("family", "family.members", "oneClaimant");
  for (const [i, m] of members.entries()) {
    if (
      ic.settings.guardianBelowAge > 0 &&
      m.dateOfBirth &&
      !m.dateOfDeath &&
      ageOn(m.dateOfBirth, core.eventDate) < ic.settings.guardianBelowAge &&
      !m.guardianName
    )
      push("family", `family.members.${i}.guardianName`, "minorGuardian", "error", {
        age: ic.settings.guardianBelowAge,
      });
  }
  const nominated = members.filter((m) => (m.nominationPct ?? 0) > 0);
  if (ic.settings.nominationMustTotal100 && nominated.length > 0) {
    const total = Math.round(nominated.reduce((a, m) => a + (m.nominationPct ?? 0) * 100, 0)) / 100;
    if (total !== 100) push("family", "family.nomination", "nominationTotal", "error", { total });
  }

  if (!family && d.commutation?.opted) {
    if (!core.commutationPct) push("commutation", "commutation.pct", "required");
    else if (cfg.commutationMaxPct !== null && core.commutationPct > cfg.commutationMaxPct)
      push("commutation", "commutation.pct", "commutationMax", "error", {
        max: Math.round(cfg.commutationMaxPct * 100),
      });
  }

  const g = d.gratuity ?? {};
  if ((g.provisionalPaidAmount ?? 0) > 0 && !g.provisionalOrderNo)
    push("gratuity", "gratuity.provisional", "orderNeeded");
  if ((g.withheldAmount ?? 0) > 0 && !g.withheldReason)
    push("gratuity", "gratuity.withheld", "reasonNeeded");

  if (shown("recoveries"))
    for (const [i, r] of (d.recoveries ?? []).entries()) {
      if (
        r.instalmentsTotal != null &&
        r.instalmentsPaid != null &&
        r.instalmentsPaid > r.instalmentsTotal
      )
        push("recoveries", `recoveries.${i}.instalmentsPaid`, "instalments");
    }
  if (shown("dues"))
    for (const [i, x] of (d.dues ?? []).entries())
      if (x.status === "PENDING")
        push(
          "dues",
          `dues.${i}.status`,
          "duesPending",
          ic.settings.pendingDuesBlockSubmit ? "error" : "warning",
        );

  // 3. Document checklist matrix.
  if (shown("documents")) {
    const docs = new Map((d.documents ?? []).map((x) => [x.documentTypeCode, x]));
    for (const code of cfg.mandatoryDocuments) {
      const x = docs.get(code);
      if (!x || x.status !== "RECEIVED")
        push("documents", `documents.${code}`, "documentMissing", "error", { code });
    }
  }
  return out;
}
