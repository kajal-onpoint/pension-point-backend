import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import {
  AUTH_COOKIES,
  loginRequestSchema,
  mfaEnrolConfirmSchema,
  totpCodeSchema,
  type LoginResponse,
  type MfaEnrolmentStart,
  type PlatformMeResponse,
} from "@pp/shared";
import type { CookieOptions, Request, Response } from "express";
import { z } from "zod";
import { AUTH_CONFIG, type AuthConfig } from "../auth/auth.config";
import { cookie, issueCsrf } from "../auth/cookies";
import { unauthorized } from "../auth/errors";
import { parse } from "../auth/validate";
import { NoTenant } from "../tenancy/no-tenant.decorator";
import { metaOf } from "./platform-auth.guard";
import { PlatformAuthService, type PlatformLoginResult } from "./platform-auth.service";

const PATH = "/api/v1/platform";
const verifySchema = z.object({ code: totpCodeSchema }).strict();

type Failure = { code: string; message: string };

/** onPoint staff sign-in. MFA is mandatory; there is no recovery-code path (ops resets MFA). */
@NoTenant()
@Controller("platform/auth")
export class PlatformAuthController {
  constructor(
    @Inject(PlatformAuthService) private readonly platform: PlatformAuthService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  @Get("csrf")
  csrf(@Res({ passthrough: true }) res: Response): { token: string } {
    return { token: issueCsrf(res, this.config) };
  }

  @Post("login")
  @HttpCode(200)
  async login(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse | Failure> {
    const { username, password } = parse(loginRequestSchema, body);
    return this.respond(res, await this.platform.login(username, password, metaOf(req)));
  }

  @Post("mfa/enrol/start")
  @HttpCode(200)
  startEnrolment(@Req() req: Request): Promise<MfaEnrolmentStart> {
    return this.platform.startEnrolment(this.ticket(req));
  }

  @Post("mfa/enrol/confirm")
  @HttpCode(200)
  async confirmEnrolment(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse | Failure> {
    const { code } = parse(mfaEnrolConfirmSchema, body);
    const r = await this.platform.confirmEnrolment(this.ticket(req), code, metaOf(req));
    return this.respond(res, r);
  }

  @Post("mfa/verify")
  @HttpCode(200)
  async verifyMfa(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse | Failure> {
    const { code } = parse(verifySchema, body);
    return this.respond(res, await this.platform.verifyMfa(this.ticket(req), code, metaOf(req)));
  }

  @Get("me")
  async me(@Req() req: Request): Promise<PlatformMeResponse> {
    const s = await this.current(req);
    return this.platform.me(s.session);
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const s = await this.current(req);
    await this.platform.logout(s.token, s.session, metaOf(req));
    res.clearCookie(AUTH_COOKIES.platformSession, { ...this.base(), path: PATH });
  }

  private async current(req: Request) {
    const token = cookie(req, AUTH_COOKIES.platformSession);
    const session = token ? await this.platform.session(token) : null;
    if (!token || !session) throw unauthorized();
    return { token, session };
  }

  private ticket(req: Request): string {
    const t = cookie(req, AUTH_COOKIES.platformTicket);
    if (!t) throw unauthorized("auth.mfa.ticketInvalid");
    return t;
  }

  private base(): CookieOptions {
    return { httpOnly: true, secure: this.config.cookieSecure, sameSite: "strict" };
  }

  private respond(res: Response, r: PlatformLoginResult): LoginResponse | Failure {
    if (!r.ok) {
      res.status(401);
      return { code: r.code, message: `errors.${r.code}` };
    }
    if (r.ticket) {
      res.cookie(AUTH_COOKIES.platformTicket, r.ticket, {
        ...this.base(),
        path: `${PATH}/auth`,
        maxAge: this.config.mfaTicketTtlSeconds * 1000,
      });
    }
    if (r.sessionToken) {
      res.cookie(AUTH_COOKIES.platformSession, r.sessionToken, {
        ...this.base(),
        path: PATH,
        maxAge: r.maxAgeMs ?? 0,
      });
      res.clearCookie(AUTH_COOKIES.platformTicket, { ...this.base(), path: `${PATH}/auth` });
    }
    return { status: r.status };
  }
}
