import { Global, Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { TenantController } from "./tenant.controller";
import { TenantDb } from "./tenant-db.service";
import { TenantGuard } from "./tenant.guard";
import { TenantResolver } from "./tenant-resolver.service";
import { TenantTxInterceptor } from "./tenant-tx.interceptor";

/**
 * Tenancy (story 0.2). Import before modules that add their own global guards, so the tenant
 * is resolved before authentication runs.
 */
@Global()
@Module({
  controllers: [TenantController],
  providers: [
    TenantResolver,
    TenantDb,
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantTxInterceptor },
  ],
  exports: [TenantResolver, TenantDb],
})
export class TenancyModule {}
