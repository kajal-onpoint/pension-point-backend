import { z } from "zod";
import { AUDIT_ACTOR_TYPES } from "./enums.js";

/** Audit action names: lower-case dotted, e.g. `case.returned`, `auth.login_failed`. */
export const auditActionSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, "Audit action must look like module.verb");

/** Entity type names: lower snake case, e.g. `case`, `rule_revision`. */
export const auditEntityTypeSchema = z.string().regex(/^[a-z][a-z0-9_]*$/);

/** Query for the audit viewer, GET /api/v1/audit-events (PP-0-4). Dates are ISO YYYY-MM-DD, inclusive. */
export const auditEventQuerySchema = z
  .object({
    entityType: auditEntityTypeSchema.optional(),
    entityId: z.string().max(100).optional(),
    actorId: z.string().uuid().optional(),
    action: auditActionSchema.optional(),
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().max(200).optional(),
  })
  .strict();
export type AuditEventQuery = z.infer<typeof auditEventQuerySchema>;

export interface AuditEventDto {
  id: string;
  actorType: (typeof AUDIT_ACTOR_TYPES)[number];
  actorId: string | null;
  onBehalfOfPostingId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AuditEventPage {
  items: AuditEventDto[];
  nextCursor: string | null;
}
