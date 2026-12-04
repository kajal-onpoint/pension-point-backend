import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { auditActionSchema, auditEntityTypeSchema, type AuditActorType } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";
import type { RequestMeta } from "../tenancy/request-context";
import { actionNeedsReason, redact } from "./redact";

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  /** Override the actor taken from req.principal, e.g. a failed login names the attempted user. */
  actor?: { type: AuditActorType; id?: string | null };
}

/** Raised for a missing or malformed audit input; the API turns it into a 400. */
export class AuditInputError extends BadRequestException {}

/**
 * Tenant audit writer (story 0.3). Writes to audit_events inside the current tenant
 * transaction, so the event commits or rolls back with the change it records. Actor, IP, user
 * agent and request id come from the request context, never from the caller's body.
 */
@Injectable()
export class AuditService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  /** Same transaction as the change. Returns the event id. */
  async record(input: AuditInput): Promise<string> {
    validate(input);
    const meta = this.db.meta;
    const tenantId = this.db.tenantId;
    const actor = resolveActor(input, meta);
    const rows = await this.db.query<{ id: string }>(
      `INSERT INTO audit_events
         (tenant_id, actor_type, actor_id, on_behalf_of_posting_id, session_id, action,
          entity_type, entity_id, before, after, reason, ip, user_agent, request_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id`,
      [
        tenantId,
        actor.type,
        actor.id,
        meta.principal?.onBehalfOfPostingId ?? null,
        meta.principal?.sessionId ?? null,
        input.action,
        input.entityType,
        input.entityId ?? null,
        input.before === undefined ? null : JSON.stringify(redact(input.before)),
        input.after === undefined ? null : JSON.stringify(redact(input.after)),
        input.reason?.trim() || null,
        meta.ip ?? null,
        meta.userAgent?.slice(0, 512) ?? null,
        meta.requestId?.slice(0, 100) ?? null,
      ],
    );
    return rows[0]!.id;
  }

  /**
   * Separate transaction that commits even if the request's transaction later rolls back.
   * Use for events about failures: auth.login_failed, access.denied.
   */
  recordDetached(input: AuditInput): Promise<string> {
    const tenantId = this.db.tenantId;
    return this.db.runInTenant(tenantId, () => this.record(input), { detached: true });
  }
}

export function validate(input: AuditInput): void {
  if (!auditActionSchema.safeParse(input.action).success) {
    throw new AuditInputError({
      code: "audit.action_invalid",
      message: "errors.audit.action_invalid",
    });
  }
  if (!auditEntityTypeSchema.safeParse(input.entityType).success) {
    throw new AuditInputError({
      code: "audit.entity_type_invalid",
      message: "errors.audit.entity_type_invalid",
    });
  }
  if (actionNeedsReason(input.action) && !input.reason?.trim()) {
    throw new AuditInputError({ code: "audit.reason_required", message: "errors.reason_required" });
  }
}

export function resolveActor(
  input: AuditInput,
  meta: RequestMeta,
): { type: AuditActorType; id: string | null } {
  if (input.actor) return { type: input.actor.type, id: input.actor.id ?? null };
  if (meta.principal)
    return { type: meta.principal.actorType ?? "USER", id: meta.principal.userId };
  return { type: meta.ip === undefined ? "SYSTEM" : "ANONYMOUS", id: null };
}
