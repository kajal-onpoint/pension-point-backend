import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { AuditEventDto, AuditEventPage, AuditEventQuery } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";

interface Row {
  id: string;
  actor_type: AuditEventDto["actorType"];
  actor_id: string | null;
  on_behalf_of_posting_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: Date;
}

/**
 * Date filters are calendar days in the tenant's time zone. Every tenant is in Maharashtra
 * (D-16); this becomes tenant_profile.timezone once that table exists (story 1.1).
 */
const TENANT_TIMEZONE = "Asia/Kolkata";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read side of the audit trail for the auditor's viewer (PP-0-4). Newest first, keyset paging on the v7 id. */
@Injectable()
export class AuditQueryService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  async list(q: AuditEventQuery): Promise<AuditEventPage> {
    // Explicit tenant filter in addition to RLS (ADR-002).
    const where = ["tenant_id = $1"];
    const params: unknown[] = [this.db.tenantId];
    const add = (clause: string, value: unknown): void => {
      params.push(value);
      where.push(clause.replace("?", `$${params.length}`));
    };
    if (q.entityType) add("entity_type = ?", q.entityType);
    if (q.entityId) add("entity_id = ?", q.entityId);
    if (q.actorId) add("actor_id = ?", q.actorId);
    if (q.action) add("action = ?", q.action);
    if (q.from) add(`created_at >= (?::date)::timestamp AT TIME ZONE '${TENANT_TIMEZONE}'`, q.from);
    if (q.to) add(`created_at < (?::date + 1)::timestamp AT TIME ZONE '${TENANT_TIMEZONE}'`, q.to);
    if (q.cursor) {
      const id = Buffer.from(q.cursor, "base64url").toString("utf8");
      if (!UUID.test(id)) {
        throw new BadRequestException({
          code: "audit.cursor_invalid",
          message: "errors.validation",
        });
      }
      add("id < ?::uuid", id);
    }
    params.push(q.limit + 1);
    const rows = await this.db.query<Row>(
      `SELECT id, actor_type, actor_id, on_behalf_of_posting_id, action, entity_type, entity_id,
              before, after, reason, host(ip) AS ip, user_agent, created_at
         FROM audit_events
        WHERE ${where.join(" AND ")}
        ORDER BY id DESC
        LIMIT $${params.length}`,
      params,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toDto),
      nextCursor: rows.length > q.limit && last ? Buffer.from(last.id).toString("base64url") : null,
    };
  }
}

function toDto(r: Row): AuditEventDto {
  return {
    id: r.id,
    actorType: r.actor_type,
    actorId: r.actor_id,
    onBehalfOfPostingId: r.on_behalf_of_posting_id,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    before: r.before,
    after: r.after,
    reason: r.reason,
    ip: r.ip,
    userAgent: r.user_agent,
    createdAt: r.created_at.toISOString(),
  };
}
