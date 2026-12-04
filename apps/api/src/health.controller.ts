import { Controller, Get } from "@nestjs/common";
import { LANGUAGES } from "@pp/shared";
import { NoTenant } from "./tenancy/no-tenant.decorator";

@NoTenant()
@Controller("health")
export class HealthController {
  @Get()
  check(): { status: "ok"; languages: readonly string[] } {
    return { status: "ok", languages: LANGUAGES };
  }
}
