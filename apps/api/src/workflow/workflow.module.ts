import { Global, Module } from "@nestjs/common";
import { TenantConfigModule } from "../config/config.module";
import { DocNumbers } from "../numbering/doc-numbers.service";
import { RuleSetService } from "../rules/rule-set.service";
import { WorkflowDefinitionsController } from "./workflow-definitions.controller";
import { WorkflowDefinitionsService } from "./workflow-definitions.service";
import { WorkflowRepository } from "./workflow.repository";
import { WorkflowRuntime } from "./workflow-runtime.service";

/**
 * Workflow (stories 1.4/1.5): definitions designer API and the runtime the case and roll
 * modules use. Global so owning modules inject WorkflowRuntime without importing it. Also
 * hosts the small rule-set loader those modules share until the rules module (1.7) takes
 * it over. Numbers come from the config module.
 */
@Global()
@Module({
  imports: [TenantConfigModule],
  controllers: [WorkflowDefinitionsController],
  providers: [
    WorkflowRepository,
    WorkflowRuntime,
    WorkflowDefinitionsService,
    RuleSetService,
    DocNumbers,
  ],
  exports: [WorkflowRuntime, RuleSetService, DocNumbers],
})
export class WorkflowModule {}
