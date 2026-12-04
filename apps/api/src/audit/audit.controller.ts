import { BadRequestException, Controller, Get, Inject, Query, UseGuards } from "@nestjs/common";
import { auditEventQuerySchema, type AuditEventPage } from "@pp/shared";
import { AuditQueryService } from "./audit-query.service";
import { AuditViewGuard } from "./audit-view.guard";

@Controller("audit-events")
@UseGuards(AuditViewGuard)
export class AuditController {
  constructor(@Inject(AuditQueryService) private readonly queries: AuditQueryService) {}

  @Get()
  list(@Query() query: Record<string, unknown>): Promise<AuditEventPage> {
    const parsed = auditEventQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "validation.failed",
        message: "errors.validation",
        details: parsed.error.issues.map((i) => ({ path: i.path.join("."), code: i.code })),
      });
    }
    return this.queries.list(parsed.data);
  }
}
