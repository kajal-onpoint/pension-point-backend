import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request } from "express";

export const AUDIT_VIEW_PERMISSION = "audit.view";

/**
 * Minimal permission check for the audit viewer until the generic permission guard lands
 * (story 0.5). Reads req.principal, which the auth guard sets; with no principal the viewer
 * is closed (401), so this endpoint is never open before auth exists.
 */
@Injectable()
export class AuditViewGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const p = req.principal;
    if (!p)
      throw new UnauthorizedException({ code: "auth.required", message: "errors.auth.required" });
    if (p.tenantId !== req.tenant?.id) {
      throw new ForbiddenException({ code: "auth.wrong_tenant", message: "errors.forbidden" });
    }
    if (!p.permissions.includes(AUDIT_VIEW_PERMISSION)) {
      throw new ForbiddenException({ code: "auth.forbidden", message: "errors.forbidden" });
    }
    return true;
  }
}
