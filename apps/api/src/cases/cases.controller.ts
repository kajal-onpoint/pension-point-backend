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
  caseDiscardSchema,
  caseInputSchema,
  caseUpdateSchema,
  intakeAdminSaveSchema,
  workflowActionSchema,
} from "@pp/shared";
import type { Request } from "express";
import { RequireAnyPermission, RequirePermissions } from "../access/permission.guard";
import { principalOf } from "../auth/ports";
import { parse } from "../auth/validate";
import { CaseIntakeService } from "./case-intake.service";
import { CasesService } from "./cases.service";

/** Pension cases: create, edit, calculate, and act on the workflow (stories 1.10-1.12, demo slice). */
@Controller("cases")
export class CasesController {
  constructor(@Inject(CasesService) private readonly svc: CasesService) {}

  @RequireAnyPermission("case.view.scope", "case.view.all", "case.action.stage")
  @Get()
  list(@Req() req: Request, @Query("view") view?: string) {
    return this.svc.list(principalOf(req), view === "all" ? "all" : "queue");
  }

  @RequirePermissions("case.discard")
  @Get("discardable")
  listDiscardable(@Req() req: Request) {
    return this.svc.listDiscardable(principalOf(req));
  }

  @RequirePermissions("case.discard")
  @Post(":id/discard")
  @HttpCode(204)
  async discard(
    @Req() req: Request,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.svc.discard(principalOf(req), id, parse(caseDiscardSchema, body));
  }

  @RequireAnyPermission("case.create", "case.edit.own")
  @Get("form-options")
  formOptions(@Req() req: Request) {
    return this.svc.formOptions(principalOf(req));
  }

  @RequirePermissions("case.create")
  @Post()
  create(@Req() req: Request, @Body() body: unknown) {
    return this.svc.create(principalOf(req), parse(caseInputSchema, body));
  }

  /** Live what-if for the intake form: engine + readiness, nothing stored. */
  @RequireAnyPermission("case.create", "case.edit.own")
  @Post("preview")
  @HttpCode(200)
  preview(@Req() req: Request, @Body() body: unknown, @Query("caseId") caseId?: string) {
    const id = caseId && /^[0-9a-f-]{36}$/i.test(caseId) ? caseId : null;
    return this.svc.preview(principalOf(req), parse(caseInputSchema, body), id);
  }

  @RequireAnyPermission("case.view.scope", "case.view.all", "case.action.stage")
  @Get(":id")
  get(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.svc.get(principalOf(req), id);
  }

  @RequirePermissions("case.edit.own")
  @Put(":id")
  update(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(caseUpdateSchema, body);
    return this.svc.update(principalOf(req), id, b.data, b.version);
  }

  @RequirePermissions("calc.run")
  @Post(":id/calculate")
  @HttpCode(200)
  calculate(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return this.svc.calculate(principalOf(req), id);
  }

  @RequireAnyPermission("case.action.stage", "case.reject", "case.reassign")
  @Post(":id/actions")
  @HttpCode(200)
  act(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.svc.act(principalOf(req), id, parse(workflowActionSchema, body));
  }
}

/** Settings > Case intake: which fields are shown/mandatory and the document matrix (D-19). */
@Controller("intake-config")
export class IntakeConfigController {
  constructor(@Inject(CaseIntakeService) private readonly svc: CaseIntakeService) {}

  @RequirePermissions("config.view")
  @Get()
  view() {
    return this.svc.adminView();
  }

  @RequirePermissions("config.checklist.edit")
  @Put()
  save(@Req() req: Request, @Body() body: unknown) {
    const b = parse(intakeAdminSaveSchema, body);
    return this.svc.adminSave({ ...b, by: principalOf(req).userId });
  }
}
