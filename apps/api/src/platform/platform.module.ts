import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { PlatformTenantsController } from "./platform-tenants.controller";
import { PlatformTenantsService } from "./platform-tenants.service";

/** Platform module (docs/07 §2): onPoint super-admin, cross-tenant, audited. */
@Module({
  imports: [AuthModule],
  controllers: [PlatformTenantsController],
  providers: [PlatformTenantsService],
})
export class PlatformModule {}
