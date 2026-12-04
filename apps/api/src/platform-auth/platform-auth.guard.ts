import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { AUTH_COOKIES } from "@pp/shared";
import type { Request } from "express";
import { AUTH_CONFIG, type AuthConfig } from "../auth/auth.config";
import { checkCsrf } from "../auth/auth.guard";
import { cookie } from "../auth/cookies";
import { forbidden } from "../auth/errors";
import { ipAllowlist } from "./ip-allowlist";
import { PlatformAuthService } from "./platform-auth.service";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PLATFORM_PREFIX = "/api/v1/platform/";

/**
 * Global guard for every /platform route (they are @NoTenant, so the staff AuthGuard skips
 * them). In order: the IP allowlist, CSRF on writes, then the platform session cookie. A valid
 * session becomes req.principal with actorType PLATFORM_USER and the user's platform
 * permissions; route guards such as PlatformAdminGuard decide what that principal may do.
 */
@Injectable()
export class PlatformAuthGuard implements CanActivate {
  private readonly allowed: (ip: string | undefined) => boolean;

  constructor(
    @Inject(PlatformAuthService) private readonly platform: PlatformAuthService,
    @Inject(AUTH_CONFIG) config: AuthConfig,
  ) {
    this.allowed = ipAllowlist(config.platformIpAllowlist);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== "http") return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.originalUrl.startsWith(PLATFORM_PREFIX)) return true;

    if (!this.allowed(req.ip)) {
      await this.platform.denied("IP_NOT_ALLOWED", metaOf(req), req.path);
      throw forbidden("platform.ipNotAllowed");
    }
    if (!SAFE_METHODS.has(req.method)) checkCsrf(req);

    const token = cookie(req, AUTH_COOKIES.platformSession);
    const s = token ? await this.platform.session(token) : null;
    if (s) {
      req.principal = {
        userId: s.userId,
        tenantId: "",
        sessionId: s.sessionId,
        permissions: s.permissions,
        actorType: "PLATFORM_USER",
      };
    }
    return true;
  }
}

export function metaOf(req: Request) {
  return { ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null };
}
