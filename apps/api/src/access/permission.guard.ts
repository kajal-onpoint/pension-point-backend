import {
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { can, type PermissionCode } from "@pp/shared";
import type { Request } from "express";
import { AuditService } from "../audit/audit.service";
import { forbidden } from "../auth/errors";
import { principalOf } from "../auth/ports";
import { TenantDb } from "../tenancy/tenant-db.service";

export const REQUIRED_PERMISSIONS = "pp:required-permissions";

export interface PermissionRequirement {
  /** Every one of these is needed... */
  all: PermissionCode[];
  /** ...and at least one of these, when given. */
  any: PermissionCode[];
}

/**
 * Coarse permission check (PP-0-3): the route needs these permissions under at least one active
 * posting or delegation. Data scope (department/office) is checked in the service with
 * AccessService.assertOn, because only the service knows the resource. A denial is audited
 * (access.denied) in its own transaction and answered with 403.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(TenantDb) private readonly db: TenantDb,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const reqs =
      this.reflector.getAllAndMerge<PermissionRequirement[]>(REQUIRED_PERMISSIONS, [
        ctx.getHandler(),
        ctx.getClass(),
      ]) ?? [];
    const p = principalOf(req);
    const missing = reqs.flatMap((r) => [
      ...r.all.filter((code) => !can(p.access, code)),
      ...(r.any.length && !r.any.some((code) => can(p.access, code)) ? [r.any.join("|")] : []),
    ]);
    if (missing.length === 0) return true;

    await this.db.runInTenant(
      p.tenantId,
      () =>
        this.audit.record({
          action: "access.denied",
          entityType: "route",
          entityId: `${req.method} ${req.route?.path ?? req.path}`.slice(0, 100),
          after: { missing },
        }),
      {
        detached: true,
        meta: { ip: req.ip, userAgent: req.headers["user-agent"], principal: p },
      },
    );
    throw forbidden("access.forbidden", { missing });
  }
}

/** The route needs all of these permissions. */
export function RequirePermissions(...all: PermissionCode[]) {
  return applyDecorators(
    SetMetadata(REQUIRED_PERMISSIONS, [{ all, any: [] } satisfies PermissionRequirement]),
    UseGuards(PermissionGuard),
  );
}

/** The route needs at least one of these permissions. */
export function RequireAnyPermission(...any: PermissionCode[]) {
  return applyDecorators(
    SetMetadata(REQUIRED_PERMISSIONS, [{ all: [], any } satisfies PermissionRequirement]),
    UseGuards(PermissionGuard),
  );
}
