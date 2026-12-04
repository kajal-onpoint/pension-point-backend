import { Module } from "@nestjs/common";
import { WorkflowModule } from "../workflow/workflow.module";
import { GrController } from "./gr.controller";
import { GrRepository } from "./gr.repository";
import { GrService } from "./gr.service";
import { PayCommissionController } from "./pay-commission.controller";
import { PayCommissionRepository } from "./pay-commission.repository";
import { PayCommissionService } from "./pay-commission.service";

/**
 * Rules: GR register, per-tenant GR adoption, tenant-recorded GRs (story 1.7) and the
 * pay-commission master. RuleSetService
 * (the engine's revision loader) is provided by WorkflowModule and reused here.
 */
@Module({
  imports: [WorkflowModule],
  controllers: [GrController, PayCommissionController],
  providers: [GrRepository, GrService, PayCommissionRepository, PayCommissionService],
  exports: [GrService, PayCommissionService],
})
export class RulesModule {}
