import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import {
  PAY_COMMISSION_CODE_RE,
  approvalDecisionSchema,
  approvalRejectSchema,
  payCheckSchema,
  payFitSchema,
  payInForceQuerySchema,
  tenantPayCommissionUpsertSchema,
} from "@pp/shared";
import type { Request } from "express";
import { z } from "zod";
import { RequireAnyPermission, RequirePermissions } from "../access/permission.guard";
import { principalOf } from "../auth/ports";
import { badRequest } from "../auth/errors";
import { parse } from "../auth/validate";
import { PayCommissionService } from "./pay-commission.service";

const upsertWithVersion = tenantPayCommissionUpsertSchema.extend({
  version: z.number().int().positive().optional(),
});

function code(c: string): string {
  if (!PAY_COMMISSION_CODE_RE.test(c)) throw badRequest("pay.notFound");
  return c;
}

/**
 * Pay-commission master. Reads are open to rules viewers and to case clerks (the case intake picks
 * the structure and checks the pay against it); rules.edit is the maker and rules.activate the
 * checker for commissions the tenant records itself. The tenant comes from the request only.
 */
@Controller("pay-commissions")
export class PayCommissionController {
  constructor(@Inject(PayCommissionService) private readonly pay: PayCommissionService) {}

  private by(req: Request): string {
    return principalOf(req).userId;
  }

  @RequireAnyPermission("rules.view", "case.create", "case.view.scope", "case.view.all")
  @Get()
  list() {
    return this.pay.list();
  }

  @RequireAnyPermission("rules.view", "case.create", "case.view.scope", "case.view.all")
  @Get("in-force")
  inForce(@Query() q: unknown) {
    return this.pay.inForce(parse(payInForceQuerySchema, q).date);
  }

  @RequireAnyPermission("rules.view", "case.create", "case.view.scope", "case.view.all")
  @Get("concordance-matrix")
  concordanceMatrix() {
    return this.pay.concordanceMatrix();
  }

  @RequireAnyPermission("rules.view", "case.create", "case.view.scope", "case.view.all")
  @Get(":code/levels")
  levels(@Param("code") c: string) {
    return this.pay.levels(code(c));
  }

  @RequireAnyPermission("rules.view", "case.create", "case.view.scope", "case.view.all")
  @Post(":code/check")
  @HttpCode(200)
  check(@Param("code") c: string, @Body() body: unknown) {
    return this.pay.check(code(c), parse(payCheckSchema, body));
  }

  @RequireAnyPermission("rules.view", "case.create", "case.view.scope", "case.view.all")
  @Post("fit")
  @HttpCode(200)
  fit(@Body() body: unknown) {
    return this.pay.fit(parse(payFitSchema, body));
  }

  @RequirePermissions("rules.view")
  @Get("records/:id/levels")
  recordLevels(@Param("id", ParseUUIDPipe) id: string) {
    return this.pay.recordLevels(id);
  }

  // ---- commissions recorded by the tenant ----

  @RequirePermissions("rules.edit")
  @Post("records")
  async create(@Req() req: Request, @Body() body: unknown) {
    return {
      id: await this.pay.create(this.by(req), parse(tenantPayCommissionUpsertSchema, body)),
    };
  }

  @RequirePermissions("rules.edit")
  @Put("records/:id")
  @HttpCode(204)
  async update(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { version, ...p } = parse(upsertWithVersion, body);
    await this.pay.update(this.by(req), id, p, version);
  }

  @RequirePermissions("rules.edit")
  @Post("records/:id/new-version")
  async newVersion(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return {
      id: await this.pay.create(this.by(req), parse(tenantPayCommissionUpsertSchema, body), id),
    };
  }

  @RequirePermissions("rules.edit")
  @Post("records/:id/submit")
  @HttpCode(204)
  async submit(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(approvalDecisionSchema, body);
    await this.pay.transition(this.by(req), id, "submit", b.version, b.reason);
  }

  @RequirePermissions("rules.edit")
  @Post("records/:id/withdraw")
  @HttpCode(204)
  async withdraw(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalRejectSchema, body);
    await this.pay.transition(this.by(req), id, "withdraw", b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("records/:id/approve")
  @HttpCode(204)
  async approve(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalDecisionSchema, body);
    await this.pay.transition(this.by(req), id, "approve", b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("records/:id/reject")
  @HttpCode(204)
  async reject(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(approvalRejectSchema, body);
    await this.pay.transition(this.by(req), id, "reject", b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("records/:id/return")
  @HttpCode(204)
  async sendBack(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalRejectSchema, body);
    await this.pay.transition(this.by(req), id, "return", b.version, b.reason);
  }
}
