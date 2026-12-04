import { Global, Module } from "@nestjs/common";
import { CLOCK, systemClock } from "../auth/ports";
import { AccessController } from "./access.controller";
import { AccessRepository } from "./access.repository";
import { AccessService } from "./access.service";
import { PermissionGuard } from "./permission.guard";

/**
 * Access (story 0.5): roles, postings, delegations, scope checks. Global so any module can use
 * @RequirePermissions() and AccessService.assertOn() without importing it.
 */
@Global()
@Module({
  controllers: [AccessController],
  providers: [
    AccessRepository,
    AccessService,
    PermissionGuard,
    { provide: CLOCK, useValue: systemClock },
  ],
  exports: [AccessService, PermissionGuard, CLOCK],
})
export class AccessModule {}
