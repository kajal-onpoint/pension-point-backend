import { Global, Module } from "@nestjs/common";
import { AuditController } from "./audit.controller";
import { AuditQueryService } from "./audit-query.service";
import { AuditService } from "./audit.service";
import { PlatformAuditService } from "./platform-audit.service";

/** Audit (story 0.3): append-only writer for every module, and the auditor's viewer API. */
@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService, PlatformAuditService, AuditQueryService],
  exports: [AuditService, PlatformAuditService],
})
export class AuditModule {}
