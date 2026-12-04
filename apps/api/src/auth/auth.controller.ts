import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import {
  AUTH_COOKIES,
  inviteAcceptSchema,
  loginRequestSchema,
  mfaEnrolConfirmSchema,
  mfaVerifyRequestSchema,
  passwordChangeRequestSchema,
  type LoginResponse,
  type MeResponse,
  type MfaEnrolmentDone,
  type MfaEnrolmentStart,
} from "@pp/shared";
import type { Request, Response } from "express";
import { AccessService } from "../access/access.service";
import { AUTH_CONFIG, type AuthConfig } from "./auth.config";
import { AuthService, type LoginResult, type RequestMeta } from "./auth.service";
import { clearAuthCookies, cookie, issueCsrf, setMfaTicket, setSessionCookies } from "./cookies";
import { AllowPending, OptionalAuth, Public } from "./decorators";
import { unauthorized } from "./errors";
import { parse } from "./validate";
import { CLOCK, principalOf, type Clock, type Principal } from "./ports";

function metaOf(req: Request): RequestMeta {
  return { ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null };
}

@Controller("auth")
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Issues the CSRF cookie the web app echoes on every write (including login). */
  @Public()
  @Get("csrf")
  csrf(@Res({ passthrough: true }) res: Response): { token: string } {
    return { token: issueCsrf(res, this.config) };
  }

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse | { code: string; message: string }> {
    const { username, password } = parse(loginRequestSchema, body);
    return this.respond(res, await this.auth.login(username, password, metaOf(req)));
  }

  @Public()
  @Post("mfa/verify")
  @HttpCode(200)
  async verifyMfa(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse | { code: string; message: string }> {
    const ticket = cookie(req, AUTH_COOKIES.mfaTicket);
    if (!ticket) throw unauthorized("auth.mfa.ticketInvalid");
    const input = parse(mfaVerifyRequestSchema, body);
    return this.respond(res, await this.auth.verifyMfa(ticket, input, metaOf(req)));
  }

  /** Invite link: set a password, then continue like a login (usually MFA enrolment). */
  @Public()
  @Post("invites/accept")
  @HttpCode(200)
  async acceptInvite(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse | { code: string; message: string }> {
    const { token, password } = parse(inviteAcceptSchema, body);
    return this.respond(res, await this.auth.acceptInvite(token, password, metaOf(req)));
  }

  @OptionalAuth()
  @Post("mfa/enrol/start")
  @HttpCode(200)
  startEnrolment(@Req() req: Request): Promise<MfaEnrolmentStart> {
    return this.auth.startEnrolment(this.enrolee(req), req.tenant?.code ?? "");
  }

  @OptionalAuth()
  @Post("mfa/enrol/confirm")
  @HttpCode(200)
  async confirmEnrolment(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MfaEnrolmentDone> {
    const { code } = parse(mfaEnrolConfirmSchema, body);
    const r = await this.auth.confirmEnrolment(this.enrolee(req), code, metaOf(req));
    if (r.session) setSessionCookies(res, r.session, this.config, this.clock.now());
    return { status: r.status, recoveryCodes: r.recoveryCodes };
  }

  @Public()
  @Post("refresh")
  @HttpCode(204)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void | { code: string; message: string }> {
    const token = cookie(req, AUTH_COOKIES.refresh);
    if (!token) throw unauthorized("auth.sessionExpired");
    const r = await this.auth.refresh(token);
    if (r.ok) {
      setSessionCookies(res, r.session, this.config, this.clock.now());
      return;
    }
    // A body instead of an exception, so a revocation commits. On a benign race keep the
    // cookies: the parallel request already set fresh ones.
    if (r.code !== "auth.refreshRace") clearAuthCookies(res, this.config);
    res.status(401);
    return { code: r.code, message: `errors.${r.code}` };
  }

  @AllowPending()
  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(principalOf(req));
    clearAuthCookies(res, this.config);
  }

  @AllowPending()
  @Get("me")
  async me(@Req() req: Request): Promise<MeResponse> {
    const p = principalOf(req);
    const [user, session] = await Promise.all([
      this.auth.profile(p.userId),
      this.auth.sessionInfo(p.sessionId),
    ]);
    return {
      user,
      tenant: { id: req.tenant!.id, code: req.tenant!.code },
      postings: await this.access.postingSummaries(p.userId),
      permissions: p.permissions,
      session: {
        idleExpiresAt: session.idleExpiresAt.toISOString(),
        absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
        pending: p.mustChangePassword ? "PASSWORD_CHANGE" : p.mfaVerified ? null : "MFA_STEP_UP",
      },
    };
  }

  @AllowPending()
  @Post("password")
  @HttpCode(204)
  async changePassword(@Req() req: Request, @Body() body: unknown): Promise<void> {
    const { currentPassword, newPassword } = parse(passwordChangeRequestSchema, body);
    await this.auth.changePassword(principalOf(req), currentPassword, newPassword);
  }

  private enrolee(req: Request): { ticket?: string; principal?: Principal } {
    const p = req.principal as Principal | undefined;
    if (p?.access) return { principal: p };
    const ticket = cookie(req, AUTH_COOKIES.mfaTicket);
    if (ticket) return { ticket };
    throw unauthorized("auth.mfa.ticketInvalid");
  }

  private respond(
    res: Response,
    r: LoginResult,
  ): LoginResponse | { code: string; message: string } {
    if (!r.ok) {
      // A body instead of an exception: the failed-attempt counter and audit row must commit.
      res.status(401);
      return { code: r.code, message: `errors.${r.code}` };
    }
    if (r.session) setSessionCookies(res, r.session, this.config, this.clock.now());
    if (r.mfaTicket) setMfaTicket(res, r.mfaTicket, this.config);
    return { status: r.status };
  }
}
