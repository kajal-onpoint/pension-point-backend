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
  Req,
} from "@nestjs/common";
import {
  brandingUpdateSchema,
  cycleSettingsUpdateSchema,
  departmentUpdateSchema,
  departmentUpsertSchema,
  designationUpdateSchema,
  designationUpsertSchema,
  numberSeriesDecisionSchema,
  numberSeriesProposeSchema,
  numberSeriesRejectSchema,
  officeUpdateSchema,
  officeUpsertSchema,
  profileUpdateSchema,
  signatoryCreateSchema,
  signatoryEndSchema,
} from "@pp/shared";
import type { Request } from "express";
import { RequirePermissions } from "../access/permission.guard";
import { principalOf } from "../auth/ports";
import { parse } from "../auth/validate";
import { ConfigService } from "./config.service";

/**
 * Tenant admin configuration (stories 1.1-1.3, PP-2-1/2-2/2-10/2-12). Reads need config.view;
 * each write needs its own config.* permission. The tenant always comes from the request
 * context, never from the body (CLAUDE.md §2.1).
 */
@Controller("config")
export class ConfigController {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  private by(req: Request): string {
    return principalOf(req).userId;
  }

  // ---- profile and branding ----

  @RequirePermissions("config.view")
  @Get("profile")
  profile(@Req() req: Request) {
    return this.config.profile(req.tenant!);
  }

  @RequirePermissions("config.profile.edit")
  @Put("profile")
  @HttpCode(204)
  async updateProfile(@Req() req: Request, @Body() body: unknown) {
    await this.config.updateProfile(this.by(req), parse(profileUpdateSchema, body));
  }

  @RequirePermissions("config.profile.edit")
  @Put("branding")
  async updateBranding(@Req() req: Request, @Body() body: unknown) {
    const b = parse(brandingUpdateSchema, body);
    return {
      version: await this.config.updateBranding(this.by(req), b.colours, b.version, b.reason),
    };
  }

  // ---- signatories ----

  @RequirePermissions("config.view")
  @Get("signatories")
  signatories() {
    return this.config.listSignatories();
  }

  @RequirePermissions("config.profile.edit")
  @Post("signatories")
  async createSignatory(@Req() req: Request, @Body() body: unknown) {
    return {
      id: await this.config.createSignatory(this.by(req), parse(signatoryCreateSchema, body)),
    };
  }

  @RequirePermissions("config.profile.edit")
  @Post("signatories/:id/end")
  @HttpCode(204)
  async endSignatory(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(signatoryEndSchema, body);
    await this.config.endSignatory(this.by(req), id, b.toDate, b.reason);
  }

  // ---- departments ----

  @RequirePermissions("config.view")
  @Get("departments")
  departments() {
    return this.config.listMasters("departments");
  }

  @RequirePermissions("config.org.edit")
  @Post("departments")
  async createDepartment(@Req() req: Request, @Body() body: unknown) {
    const b = parse(departmentUpsertSchema, body);
    return { id: await this.config.createMaster(this.by(req), "departments", b) };
  }

  @RequirePermissions("config.org.edit")
  @Put("departments/:id")
  @HttpCode(204)
  async updateDepartment(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.config.updateMaster(
      this.by(req),
      "departments",
      id,
      parse(departmentUpdateSchema, body),
    );
  }

  // ---- offices (wards / prabhag samitis / zones) ----

  @RequirePermissions("config.view")
  @Get("offices")
  offices() {
    return this.config.listMasters("offices");
  }

  @RequirePermissions("config.org.edit")
  @Post("offices")
  async createOffice(@Req() req: Request, @Body() body: unknown) {
    const b = parse(officeUpsertSchema, body);
    return { id: await this.config.createMaster(this.by(req), "offices", b) };
  }

  @RequirePermissions("config.org.edit")
  @Put("offices/:id")
  @HttpCode(204)
  async updateOffice(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.config.updateMaster(this.by(req), "offices", id, parse(officeUpdateSchema, body));
  }

  // ---- designations ----

  @RequirePermissions("config.view")
  @Get("designations")
  designations() {
    return this.config.listDesignations();
  }

  @RequirePermissions("config.org.edit")
  @Post("designations")
  async createDesignation(@Req() req: Request, @Body() body: unknown) {
    return {
      id: await this.config.createDesignation(this.by(req), parse(designationUpsertSchema, body)),
    };
  }

  @RequirePermissions("config.org.edit")
  @Put("designations/:id")
  @HttpCode(204)
  async updateDesignation(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.config.updateDesignation(this.by(req), id, parse(designationUpdateSchema, body));
  }

  // ---- number series (maker-checker) ----

  @RequirePermissions("config.view")
  @Get("number-series")
  numberSeries() {
    return this.config.listNumberSeries();
  }

  @RequirePermissions("config.number_series.edit")
  @Post("number-series/:id/propose")
  @HttpCode(204)
  async propose(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.config.proposeNumberSeries(this.by(req), id, parse(numberSeriesProposeSchema, body));
  }

  @RequirePermissions("config.number_series.publish")
  @Post("number-series/:id/approve")
  @HttpCode(204)
  async approve(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(numberSeriesDecisionSchema, body);
    await this.config.decideNumberSeries(this.by(req), id, true, b.version, b.reason);
  }

  @RequirePermissions("config.number_series.publish")
  @Post("number-series/:id/reject")
  @HttpCode(204)
  async reject(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(numberSeriesRejectSchema, body);
    await this.config.decideNumberSeries(this.by(req), id, false, b.version, b.reason);
  }

  // ---- monthly cycle ----

  @RequirePermissions("config.view")
  @Get("cycle-settings")
  cycle() {
    return this.config.cycle();
  }

  @RequirePermissions("config.cycle.edit")
  @Put("cycle-settings")
  @HttpCode(204)
  async updateCycle(@Req() req: Request, @Body() body: unknown) {
    await this.config.updateCycle(this.by(req), parse(cycleSettingsUpdateSchema, body));
  }

  // ---- GR register (read-only; story 1.7 adds adoption) ----

  @RequirePermissions("rules.view")
  @Get("government-resolutions")
  grs() {
    return this.config.governmentResolutions();
  }
}
