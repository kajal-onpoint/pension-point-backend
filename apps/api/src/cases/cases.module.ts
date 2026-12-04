import { Module } from "@nestjs/common";
import { RollModule } from "../roll/roll.module";
import { CaseDetailsRepository } from "./case-details.repository";
import { CaseIntakeService } from "./case-intake.service";
import { CasesController, IntakeConfigController } from "./cases.controller";
import { CasesRepository } from "./cases.repository";
import { CasesService } from "./cases.service";

/** Pension cases (docs/07 §2 `cases` + `calc`, demo slice). Uses the global WorkflowRuntime. */
@Module({
  imports: [RollModule],
  controllers: [CasesController, IntakeConfigController],
  providers: [CasesRepository, CasesService, CaseDetailsRepository, CaseIntakeService],
  exports: [CasesService],
})
export class CasesModule {}
