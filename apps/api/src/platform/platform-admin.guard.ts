import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request } from "express";

export const PLATFORM_TENANTS_PERMISSION = "platform.tenants.manage";

/**
 * Fails closed. Only a platform principal (onPoint staff) with the platform permission passes.
 * Nothing sets such a principal yet: platform login, MFA and the IP allowlist come from the
 * auth stories (owned by the login thread), which replace this check with the real guard.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const p = ctx.switchToHttp().getRequest<Request>().principal;
    if (p?.actorType === "PLATFORM_USER" && p.permissions.includes(PLATFORM_TENANTS_PERMISSION)) {
      return true;
    }
    throw new ForbiddenException({
      code: "platform.forbidden",
      message: "errors.platform.forbidden",
    });
  }
}
