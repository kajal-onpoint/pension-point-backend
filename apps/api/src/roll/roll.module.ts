import { Module } from "@nestjs/common";
import { RollController } from "./roll.controller";
import { RollRepository } from "./roll.repository";
import { RollService } from "./roll.service";

/** Monthly roll + bill (docs/07 §2 `roll` and `bills`, demo slice). */
@Module({
  controllers: [RollController],
  providers: [RollRepository, RollService],
  exports: [RollService],
})
export class RollModule {}
