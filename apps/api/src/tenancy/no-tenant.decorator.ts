import { SetMetadata } from "@nestjs/common";

export const NO_TENANT = "pp:no-tenant";

/**
 * Marks a controller or route that runs without tenant context (health, platform module).
 * Such handlers get no tenant transaction, and TenantDb throws if they try to use it.
 */
export const NoTenant = (): MethodDecorator & ClassDecorator => SetMetadata(NO_TENANT, true);
