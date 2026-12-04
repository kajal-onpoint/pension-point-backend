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
  workflowDraftCreateSchema,
  workflowDraftUpdateSchema,
  workflowPublishSchema,
  workflowSimulateSchema,
} from "@pp/shared";
import type { WorkflowDefinition } from "@pp/workflow-engine";
import type { Request } from "express";
import { RequireAnyPermission, RequirePermissions } from "../access/permission.guard";
import { principalOf } from "../auth/ports";
import { parse } from "../auth/validate";
import { WorkflowDefinitionsService } from "./workflow-definitions.service";

/** Workflow designer API (story 1.5). Maker = config.workflow.edit, checker = config.workflow.publish. */
@Controller("workflow-definitions")
export class WorkflowDefinitionsController {
  constructor(
    @Inject(WorkflowDefinitionsService) private readonly svc: WorkflowDefinitionsService,
  ) {}

  @RequireAnyPermission("config.view", "config.workflow.edit", "config.workflow.publish")
  @Get()
  list() {
    return this.svc.list();
  }

  @RequireAnyPermission("config.view", "config.workflow.edit", "config.workflow.publish")
  @Get("meta")
  meta() {
    return this.svc.meta();
  }

  @RequireAnyPermission("config.view", "config.workflow.edit", "config.workflow.publish")
  @Get(":id")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @RequirePermissions("config.workflow.edit")
  @Post("drafts")
  createDraft(@Req() req: Request, @Body() body: unknown) {
    const b = parse(workflowDraftCreateSchema, body);
    return this.svc.createDraft(principalOf(req).userId, b.processType, b.fromId);
  }

  @RequirePermissions("config.workflow.edit")
  @Put(":id")
  update(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(workflowDraftUpdateSchema, body);
    return this.svc.updateDraft(
      principalOf(req).userId,
      id,
      b.definition as WorkflowDefinition,
      b.version,
    );
  }

  @RequirePermissions("config.workflow.publish")
  @Post(":id/publish")
  publish(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.publish(principalOf(req).userId, id, parse(workflowPublishSchema, body).reason);
  }

  @RequirePermissions("config.workflow.edit")
  @Post(":id/discard")
  @HttpCode(204)
  async discard(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    await this.svc.discard(principalOf(req).userId, id);
  }

  @RequireAnyPermission("config.view", "config.workflow.edit", "config.workflow.publish")
  @Post("simulate")
  @HttpCode(200)
  simulate(@Body() body: unknown) {
    const b = parse(workflowSimulateSchema, body);
    return this.svc.simulate(b.definition as WorkflowDefinition, b.departmentId, b.context);
  }
}
