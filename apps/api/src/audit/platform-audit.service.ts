import { Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";
import { PG_POOL } from "../db/db.module";
import { tenantStorage, type RequestMeta } from "../tenancy/request-context";
import { resolveActor, validate, type AuditInput } from "./audit.service";
import { redact } from "./redact";

/**
 * Platform audit writer. The runtime role has no grants on platform_audit_events; it inserts
 * only through the SECURITY DEFINER function pp_platform_audit_write. A cross-tenant read by
 * the platform module records here and in the tenant's audit_events (docs/06 §8).
 */
@Injectable()
export class PlatformAuditService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async record(
    input: AuditInput & { ownerTenantId?: string | null },
    meta: RequestMeta = {},
  ): Promise<string> {
    validate(input);
    const store = tenantStorage.getStore();
    const m = store?.meta ?? meta;
    const actor = resolveActor(input, m);
    const runner = store?.client ?? this.pool;
    const { rows } = await runner.query<{ id: string }>(
      "SELECT pp_platform_audit_write($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS id",
      [
        input.ownerTenantId ?? null,
        actor.type,
        actor.id,
        m.principal?.sessionId ?? null,
        input.action,
        input.entityType,
        input.entityId ?? null,
        input.before === undefined ? null : JSON.stringify(redact(input.before)),
        input.after === undefined ? null : JSON.stringify(redact(input.after)),
        input.reason?.trim() || null,
        m.ip ?? null,
        m.userAgent?.slice(0, 512) ?? null,
        m.requestId?.slice(0, 100) ?? null,
      ],
    );
    return rows[0]!.id;
  }
}
