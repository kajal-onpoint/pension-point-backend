import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AUTH_COOKIES, CSRF_HEADER } from "@pp/shared";
import type { Request } from "express";
import { NO_TENANT } from "../tenancy/no-tenant.decorator";
import { TenantDb } from "../tenancy/tenant-db.service";
import { AuthService } from "./auth.service";
import { cookie } from "./cookies";
import { safeEqual } from "./crypto/tokens";
import { ALLOW_PENDING, OPTIONAL_AUTH, PUBLIC } from "./decorators";
import { forbidden, unauthorized } from "./errors";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Global guard, registered after TenantGuard (AppModule imports TenancyModule first). Every
 * tenant route needs a valid session unless marked @Public(). Routes marked @NoTenant() belong
 * to the platform module, which has its own guard.
 *
 * Also enforces CSRF (double submit) on every cookie-authenticated write, public or not.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(TenantDb) private readonly db: TenantDb,
  ) {}

  private flag(ctx: ExecutionContext, key: string): boolean {
    return Boolean(
      this.reflector.getAllAndOverride<boolean>(key, [ctx.getHandler(), ctx.getClass()]),
    );
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== "http") return true;
    if (this.flag(ctx, NO_TENANT)) return true;
    const req = ctx.switchToHttp().getRequest<Request>();

    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!bearer && !SAFE_METHODS.has(req.method)) checkCsrf(req);

    const isPublic = this.flag(ctx, PUBLIC);
    const optional = this.flag(ctx, OPTIONAL_AUTH);
    if (isPublic) return true;

    const tenant = req.tenant;
    if (!tenant) throw unauthorized();
    const token = bearer ?? cookie(req, AUTH_COOKIES.access);
    if (!token) {
      if (optional) return true;
      throw unauthorized();
    }

    let principal;
    try {
      principal = await this.db.runInTenant(tenant.id, () =>
        this.auth.authenticate(token, tenant.id),
      );
    } catch (err) {
      if (optional) return true;
      throw err;
    }

    const allowPending = optional || this.flag(ctx, ALLOW_PENDING);
    if (!allowPending) {
      if (!principal.mfaVerified) throw unauthorized("auth.mfa.stepUpRequired");
      if (principal.mustChangePassword) throw forbidden("auth.password.changeRequired");
    }
    req.principal = principal;
    return true;
  }
}

export function checkCsrf(req: Request): void {
  const header = req.headers[CSRF_HEADER];
  const sent = Array.isArray(header) ? header[0] : header;
  const expected = cookie(req, AUTH_COOKIES.csrf);
  if (!sent || !expected || !safeEqual(sent, expected)) throw forbidden("auth.csrf");
}
