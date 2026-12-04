import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { NO_TENANT } from "./no-tenant.decorator";
import { TenantResolver } from "./tenant-resolver.service";

export const TENANT_HEADER = "x-tenant-code";

/**
 * Global guard, registered before any auth guard: resolves the tenant for every route not
 * marked @NoTenant(), including unauthenticated ones such as login. The tenant never comes
 * from the request body (CLAUDE.md §2.1). Unknown host -> 404; suspended tenant -> 403.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    @Inject(TenantResolver) private readonly resolver: TenantResolver,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== "http") return true;
    const skip = this.reflector.getAllAndOverride<boolean>(NO_TENANT, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (skip) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.headers[TENANT_HEADER];
    const tenant = await this.resolver.resolve(
      req.headers.host,
      Array.isArray(header) ? header[0] : header,
    );
    if (!tenant) {
      throw new NotFoundException({ code: "tenant.not_found", message: "errors.tenant.not_found" });
    }
    if (tenant.status === "SUSPENDED") {
      throw new ForbiddenException({
        code: "tenant.suspended",
        message: "errors.tenant.suspended",
      });
    }
    req.tenant = tenant;
    return true;
  }
}
