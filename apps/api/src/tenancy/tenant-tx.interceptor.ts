import {
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import type { Request } from "express";
import { from, lastValueFrom, type Observable } from "rxjs";
import { TenantDb } from "./tenant-db.service";

/**
 * Global interceptor: wraps every tenant-scoped handler in one transaction with
 * app.tenant_id set (docs/07 §4 step 3). Commit on success, rollback on any error, so audit
 * rows written with AuditService.record() commit or roll back with the change they describe.
 */
@Injectable()
export class TenantTxInterceptor implements NestInterceptor {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== "http") return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    const tenant = req.tenant;
    if (!tenant) return next.handle();
    const requestId = req.headers["x-request-id"];
    const meta = {
      ip: req.ip,
      userAgent: req.headers["user-agent"],
      requestId: Array.isArray(requestId) ? requestId[0] : requestId,
      principal: req.principal,
    };
    return from(
      this.db.runInTenant(
        tenant.id,
        () => lastValueFrom(next.handle(), { defaultValue: undefined }),
        { meta },
      ),
    );
  }
}
