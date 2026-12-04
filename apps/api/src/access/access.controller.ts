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
  PERMISSION_CATALOGUE,
  delegationCreateSchema,
  postingCreateSchema,
  postingEndSchema,
  revokeSchema,
  roleCreateSchema,
  rolePermissionsUpdateSchema,
} from "@pp/shared";
import type { Request } from "express";
import { principalOf } from "../auth/ports";
import { parse } from "../auth/validate";
import { AccessService } from "./access.service";
import { RequireAnyPermission, RequirePermissions } from "./permission.guard";

@Controller()
export class AccessController {
  constructor(@Inject(AccessService) private readonly access: AccessService) {}

  /** The fixed catalogue roles are built from (labels are i18n keys `permissions.<code>`). */
  @RequireAnyPermission("roles.manage", "users.view")
  @Get("permissions")
  catalogue() {
    return PERMISSION_CATALOGUE;
  }

  @RequireAnyPermission("roles.manage", "users.view")
  @Get("roles")
  roles() {
    return this.access.listRoles();
  }

  @RequirePermissions("roles.manage")
  @Post("roles")
  createRole(@Req() req: Request, @Body() body: unknown) {
    return this.access.createRole(principalOf(req).userId, parse(roleCreateSchema, body));
  }

  @RequirePermissions("roles.manage")
  @Put("roles/:id/permissions")
  setRolePermissions(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(rolePermissionsUpdateSchema, body);
    return this.access.setRolePermissions(
      principalOf(req).userId,
      id,
      b.permissions,
      b.version,
      b.reason,
    );
  }

  @RequirePermissions("users.manage")
  @Post("postings")
  async createPosting(@Req() req: Request, @Body() body: unknown) {
    const b = parse(postingCreateSchema, body);
    return { id: await this.access.createPosting(principalOf(req).userId, b) };
  }

  @RequirePermissions("users.manage")
  @Post("postings/:id/end")
  @HttpCode(204)
  async endPosting(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(postingEndSchema, body);
    await this.access.endPosting(principalOf(req).userId, id, b.toDate, b.reason);
  }

  @RequirePermissions("delegation.manage")
  @Get("delegations")
  delegations() {
    return this.access.listDelegations();
  }

  /** An admin with delegation.manage, or the holder of the posting being delegated. */
  @Post("delegations")
  async createDelegation(@Req() req: Request, @Body() body: unknown) {
    const b = parse(delegationCreateSchema, body);
    return { id: await this.access.createDelegation(principalOf(req), b) };
  }

  @Post("delegations/:id/revoke")
  @HttpCode(204)
  async revokeDelegation(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(revokeSchema, body);
    await this.access.revokeDelegation(principalOf(req), id, b.reason);
  }
}
