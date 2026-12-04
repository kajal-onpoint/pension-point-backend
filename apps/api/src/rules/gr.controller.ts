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
  adoptionProposeSchema,
  approvalDecisionSchema,
  approvalRejectSchema,
  rulesInForceQuerySchema,
  tenantGrUpsertSchema,
} from "@pp/shared";
import type { Request } from "express";
import { z } from "zod";
import { RequirePermissions } from "../access/permission.guard";
import { principalOf } from "../auth/ports";
import { parse } from "../auth/validate";
import { GrService } from "./gr.service";

const impactQuery = z
  .object({
    effectiveFrom: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();

/**
 * GR configuration (story 1.7). rules.view reads; rules.edit is the maker (record a GR, propose an
 * adoption); rules.activate is the checker (approve, reject, return). The tenant comes from the
 * request context only (CLAUDE.md §2.1).
 */
@Controller("rules")
export class GrController {
  constructor(@Inject(GrService) private readonly grs: GrService) {}

  private by(req: Request): string {
    return principalOf(req).userId;
  }

  @RequirePermissions("rules.view")
  @Get("catalogue")
  catalogue() {
    return this.grs.catalogue();
  }

  @RequirePermissions("rules.view")
  @Get("government-resolutions")
  register() {
    return this.grs.register();
  }

  @RequirePermissions("rules.view")
  @Get("in-force")
  inForce(@Query() q: unknown) {
    const p = parse(rulesInForceQuerySchema, q);
    return this.grs.inForce(p.date, p.category);
  }

  @RequirePermissions("rules.view")
  @Get("government-resolutions/:id/impact")
  impact(@Param("id", ParseUUIDPipe) id: string, @Query() q: unknown) {
    return this.grs.adoptionImpact(id, parse(impactQuery, q).effectiveFrom ?? null);
  }

  // ---- adoption of state GRs ----

  @RequirePermissions("rules.edit")
  @Post("adoptions")
  async propose(@Req() req: Request, @Body() body: unknown) {
    return { id: await this.grs.proposeAdoption(this.by(req), parse(adoptionProposeSchema, body)) };
  }

  @RequirePermissions("rules.activate")
  @Post("adoptions/:id/approve")
  @HttpCode(204)
  async approveAdoption(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalDecisionSchema, body);
    await this.grs.decideAdoption(this.by(req), id, true, b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("adoptions/:id/reject")
  @HttpCode(204)
  async rejectAdoption(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalRejectSchema, body);
    await this.grs.decideAdoption(this.by(req), id, false, b.version, b.reason);
  }

  // ---- GRs recorded by the tenant ----

  @RequirePermissions("rules.view")
  @Get("tenant-grs/:id")
  tenantGr(@Param("id", ParseUUIDPipe) id: string) {
    return this.grs.getTenantGr(id);
  }

  @RequirePermissions("rules.edit")
  @Post("tenant-grs")
  async create(@Req() req: Request, @Body() body: unknown) {
    return { id: await this.grs.createTenantGr(this.by(req), parse(tenantGrUpsertSchema, body)) };
  }

  @RequirePermissions("rules.edit")
  @Put("tenant-grs/:id")
  @HttpCode(204)
  async update(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.grs.updateTenantGr(this.by(req), id, parse(tenantGrUpsertSchema, body));
  }

  @RequirePermissions("rules.edit")
  @Post("tenant-grs/:id/amend")
  async amend(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return {
      id: await this.grs.createTenantGr(this.by(req), parse(tenantGrUpsertSchema, body), id),
    };
  }

  @RequirePermissions("rules.edit")
  @Post("tenant-grs/:id/submit")
  @HttpCode(204)
  async submit(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(approvalDecisionSchema, body);
    await this.grs.transitionTenantGr(this.by(req), id, "submit", b.version, b.reason);
  }

  @RequirePermissions("rules.edit")
  @Post("tenant-grs/:id/withdraw")
  @HttpCode(204)
  async withdraw(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalRejectSchema, body);
    await this.grs.transitionTenantGr(this.by(req), id, "withdraw", b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("tenant-grs/:id/approve")
  @HttpCode(204)
  async approve(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalDecisionSchema, body);
    await this.grs.transitionTenantGr(this.by(req), id, "approve", b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("tenant-grs/:id/reject")
  @HttpCode(204)
  async reject(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(approvalRejectSchema, body);
    await this.grs.transitionTenantGr(this.by(req), id, "reject", b.version, b.reason);
  }

  @RequirePermissions("rules.activate")
  @Post("tenant-grs/:id/return")
  @HttpCode(204)
  async sendBack(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(approvalRejectSchema, body);
    await this.grs.transitionTenantGr(this.by(req), id, "return", b.version, b.reason);
  }
}
