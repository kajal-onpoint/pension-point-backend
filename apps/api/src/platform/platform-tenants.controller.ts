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
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { NoTenant } from "../tenancy/no-tenant.decorator";
import type { RequestMeta } from "../tenancy/request-context";
import { PlatformAdminGuard } from "./platform-admin.guard";
import { PlatformTenantsService } from "./platform-tenants.service";

const metaOf = (req: Request): RequestMeta => ({
  ip: req.ip,
  userAgent: req.headers["user-agent"],
  principal: req.principal,
});

/** onPoint super-admin: tenants (PP-1-1, PP-1-2). Runs outside any tenant context. */
@NoTenant()
@UseGuards(PlatformAdminGuard)
@Controller("platform/tenants")
export class PlatformTenantsController {
  constructor(@Inject(PlatformTenantsService) private readonly tenants: PlatformTenantsService) {}

  @Get()
  list() {
    return this.tenants.list();
  }

  @Get(":id")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenants.get(id);
  }

  @Post()
  create(@Body() body: unknown, @Req() req: Request) {
    return this.tenants.create(body, req.principal!.userId, metaOf(req));
  }

  @Post(":id/status")
  @HttpCode(200)
  setStatus(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    return this.tenants.setStatus(id, body, req.principal!.userId, metaOf(req));
  }

  @Put(":id/branding")
  updateBranding(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    return this.tenants.updateBranding(id, body, req.principal!.userId, metaOf(req));
  }

  @Post(":id/admin-invites")
  inviteAdmin(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    return this.tenants.inviteAdmin(id, body, metaOf(req));
  }
}
