/** Request schemas for the access API (roles, postings, delegations). */
import { z } from "zod";
import { SCOPE_TYPES } from "./access.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "common.dateFormat");
/** Written reason for changes that need one (CLAUDE.md §2.7). */
export const reasonSchema = z.string().trim().min(5, "common.reasonRequired").max(1000);

export const roleCreateSchema = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{1,49}$/, "access.role.codeFormat"),
    nameEn: z.string().trim().min(2).max(100),
    nameMr: z.string().trim().max(100).nullish(),
    permissions: z.array(z.string()).max(200),
  })
  .strict();

export const rolePermissionsUpdateSchema = z
  .object({
    permissions: z.array(z.string()).max(200),
    version: z.number().int().min(1),
    reason: reasonSchema,
  })
  .strict();

export const postingCreateSchema = z
  .object({
    userId: z.string().uuid(),
    designationId: z.string().uuid().nullable(),
    scopeType: z.enum(SCOPE_TYPES),
    scopeIds: z.array(z.string().uuid()).max(500),
    isActing: z.boolean().optional(),
    fromDate: isoDate,
    toDate: isoDate.nullish(),
    roleCodes: z.array(z.string()).min(1).max(20),
  })
  .strict()
  .refine((p) => (p.scopeType === "ALL") === (p.scopeIds.length === 0), {
    message: "access.posting.scopeMismatch",
    path: ["scopeIds"],
  })
  .refine((p) => !p.toDate || p.toDate >= p.fromDate, {
    message: "common.dateRange",
    path: ["toDate"],
  });

export const postingEndSchema = z.object({ toDate: isoDate, reason: reasonSchema }).strict();

export const delegationCreateSchema = z
  .object({
    fromPostingId: z.string().uuid(),
    toUserId: z.string().uuid(),
    fromDate: isoDate,
    toDate: isoDate,
    reason: reasonSchema,
  })
  .strict()
  .refine((d) => d.toDate >= d.fromDate, { message: "common.dateRange", path: ["toDate"] });

export const revokeSchema = z.object({ reason: reasonSchema }).strict();
