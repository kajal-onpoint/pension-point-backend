/**
 * Workflow, case and monthly-roll DTOs shared by the API and the web (stories 1.4, 1.5, and
 * the demo slices of 1.10-1.12 and 2.3-2.6). The workflow-engine package checks a definition's
 * semantics; this file only checks shapes.
 */
import { z } from "zod";
import { caseDetailsSchema, TRANSACTION_TYPES } from "./case-details.js";
import { PENSION_CATEGORIES } from "./enums.js";

export const CASE_STATUSES = [
  "DRAFT",
  "UNDER_REVIEW",
  "RETURNED",
  "ON_HOLD",
  "WITHDRAWN",
  "AUTHORIZED",
  "PENSION_ACTIVE",
  "REJECTED",
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const ROLL_MONTH_STATUSES = [
  "PREPARE",
  "FROZEN",
  "VERIFIED",
  "BILLED",
  "SENT",
  "RECONCILING",
  "CLOSED",
] as const;
export type RollMonthStatus = (typeof ROLL_MONTH_STATUSES)[number];

export const WORKFLOW_PROCESS_LABELS: Record<string, string> = {
  PENSION_CASE_NEW: "New pension case",
  PENSION_CASE_FAMILY: "Family pension case",
  PENSION_REVISION: "Pension revision",
  MONTHLY_BILL: "Monthly pension bill",
};

const label = z.object({
  en: z.string().trim().min(1).max(120),
  mr: z.string().max(120).optional(),
});
const scope = z.enum(["ALL", "SAME_DEPARTMENT_AS_CASE", "SAME_WARD_AS_CASE", "LIST"]);
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,49}$/);

export const assigneeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("DESIGNATION"),
    designations: z.array(code).min(1).max(10),
    scope: scope.optional(),
    departments: z.array(z.string().max(60)).max(50).optional(),
  }),
  z.object({
    type: z.literal("ROLE"),
    roles: z.array(code).min(1).max(10),
    scope: scope.optional(),
    departments: z.array(z.string().max(60)).max(50).optional(),
  }),
  z.object({ type: z.literal("USER"), userIds: z.array(z.string().uuid()).min(1).max(10) }),
  z.object({ type: z.literal("SYSTEM") }),
]);

export const stageSchema = z
  .object({
    key: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
    name: label,
    assignee: assigneeSchema,
    actions: z
      .array(z.enum(["SUBMIT", "APPROVE", "RETURN", "REJECT", "HOLD", "STATUS_UPDATE"]))
      .min(1),
    isInitiator: z.boolean().optional(),
    returnTargets: z.array(z.string()).max(20).optional(),
    checklist: z
      .array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/), label }))
      .max(30)
      .optional(),
    requiredDocuments: z.array(code).max(30).optional(),
    slaDays: z.number().int().min(1).max(365).nullable().optional(),
    dueDay: z.number().int().min(1).max(31).nullable().optional(),
    escalateTo: assigneeSchema.nullable().optional(),
    condition: z.unknown().optional(),
    onApprove: z.array(z.string().max(60)).max(20).optional(),
    allowSameActor: z.boolean().optional(),
    systemStatuses: z.array(code).max(20).optional(),
    completeOnStatus: code.optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const workflowDefinitionSchema = z
  .object({
    processType: code,
    version: z.number().int().positive().optional(),
    name: label.optional(),
    claimMode: z.enum(["SHARED", "CLAIM"]).optional(),
    resubmitTo: z.enum(["RETURNING_STAGE", "NEXT_STAGE_FROM_TARGET"]).optional(),
    stages: z.array(stageSchema).min(1).max(30),
  })
  .strict();
export type WorkflowDefinitionDto = z.infer<typeof workflowDefinitionSchema>;

export const workflowDraftCreateSchema = z
  .object({ processType: code, fromId: z.string().uuid().optional() })
  .strict();

export const workflowDraftUpdateSchema = z
  .object({ definition: workflowDefinitionSchema, version: z.number().int().positive() })
  .strict();

export const workflowPublishSchema = z
  .object({ reason: z.string().trim().min(3).max(500) })
  .strict();

export const workflowSimulateSchema = z
  .object({
    definition: workflowDefinitionSchema,
    departmentId: z.string().uuid().nullable().optional(),
    context: z
      .object({
        case: z.record(z.unknown()).optional(),
        calc: z.record(z.unknown()).optional(),
        bill: z.record(z.unknown()).optional(),
      })
      .optional(),
  })
  .strict();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const rupees = z.coerce.number().min(0).max(10_000_000);

export const caseInputSchema = z
  .object({
    category: z.enum(PENSION_CATEGORIES),
    transactionType: z.enum(TRANSACTION_TYPES).optional(),
    departmentId: z.string().uuid(),
    officeId: z.string().uuid().nullable().optional(),
    employeeNo: z.string().trim().max(30).nullable().optional(),
    employeeName: z.string().trim().min(2).max(120),
    designationName: z.string().trim().max(120).nullable().optional(),
    gender: z.enum(["M", "F", "O"]).nullable().optional(),
    dateOfBirth: isoDate,
    dateOfJoining: isoDate,
    eventDate: isoDate,
    lastPay: rupees,
    /** last 10 months' pay, oldest first; omit to use last pay for all ten */
    monthlyPay: z.array(rupees).length(10).nullable().optional(),
    nonQualifyingDays: z.number().int().min(0).max(20000).optional(),
    commutationPct: z.number().gt(0).max(0.4).nullable().optional(),
    commutationPaymentDate: isoDate.nullable().optional(),
    deathType: z.enum(["IN_SERVICE", "AFTER_RETIREMENT"]).nullable().optional(),
    claimantName: z.string().trim().max(120).nullable().optional(),
    bankIfsc: z
      .string()
      .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC looks like ABCD0123456")
      .nullable()
      .optional(),
    bankAccountLast4: z
      .string()
      .regex(/^\d{4}$/)
      .nullable()
      .optional(),
    /** full intake (story 1.10); omitted = leave the stored details unchanged */
    details: caseDetailsSchema.optional(),
  })
  .strict()
  .refine((c) => c.dateOfJoining > c.dateOfBirth && c.eventDate >= c.dateOfJoining, {
    message: "Dates must be in order: birth, joining, retirement",
    path: ["eventDate"],
  });
export type CaseInput = z.infer<typeof caseInputSchema>;

export const caseUpdateSchema = z
  .object({ data: caseInputSchema, version: z.number().int().positive() })
  .strict();

export const workflowActionSchema = z
  .object({
    action: z.enum([
      "SUBMIT",
      "APPROVE",
      "RETURN",
      "REJECT",
      "HOLD",
      "RESUME",
      "WITHDRAW",
      "REASSIGN",
    ]),
    remarks: z.string().trim().max(2000).nullable().optional(),
    checklist: z.record(z.boolean()).nullable().optional(),
    returnTo: z.string().max(40).nullable().optional(),
    reassignToUserId: z.string().uuid().nullable().optional(),
    /** optimistic lock on the workflow instance */
    version: z.number().int().positive(),
  })
  .strict();
export type WorkflowActionInput = z.infer<typeof workflowActionSchema>;

export const rollMonthCreateSchema = z
  .object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM") })
  .strict();

export const treasuryStatusSchema = z
  .object({
    status: z.enum(["SUBMITTED", "TOKEN", "PASSED", "PAID", "REJECTED"]),
    remarks: z.string().trim().max(500).nullable().optional(),
    version: z.number().int().positive(),
  })
  .strict();
