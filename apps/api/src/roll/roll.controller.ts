import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import { rollMonthCreateSchema, treasuryStatusSchema, workflowActionSchema } from "@pp/shared";
import type { Request } from "express";
import { RequirePermissions } from "../access/permission.guard";
import { principalOf } from "../auth/ports";
import { parse } from "../auth/validate";
import { RollService } from "./roll.service";

/** Monthly roll and bill (stories 2.3-2.6, demo slice). */
@Controller("roll-months")
export class RollController {
  constructor(@Inject(RollService) private readonly svc: RollService) {}

  @RequirePermissions("roll.view")
  @Get()
  list() {
    return this.svc.list();
  }

  @RequirePermissions("roll.prepare")
  @Post()
  open(@Req() req: Request, @Body() body: unknown) {
    return this.svc.open(principalOf(req), parse(rollMonthCreateSchema, body).month);
  }

  @RequirePermissions("roll.view")
  @Get(":id")
  get(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.svc.get(principalOf(req), id);
  }

  @RequirePermissions("roll.prepare")
  @Post(":id/regenerate")
  @HttpCode(200)
  regenerate(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.svc.regenerate(principalOf(req), id);
  }

  @RequirePermissions("roll.view")
  @Post(":id/actions")
  @HttpCode(200)
  act(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.act(principalOf(req), id, parse(workflowActionSchema, body));
  }

  @RequirePermissions("treasury.update")
  @Post(":id/treasury-status")
  @HttpCode(200)
  treasury(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(treasuryStatusSchema, body);
    return this.svc.treasury(principalOf(req), id, b.status, b.remarks ?? null, b.version);
  }
}
