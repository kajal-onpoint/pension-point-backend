import { Module } from "@nestjs/common";
import { ConfigController } from "./config.controller";
import { ConfigRepository } from "./config.repository";
import { ConfigService } from "./config.service";

/**
 * Tenant configuration (stories 1.1-1.3): profile, branding, signatories, organisation masters,
 * number series, monthly cycle settings, GR register. Other modules use ConfigService (e.g.
 * issueNumber for case, PPO and bill numbers) instead of touching these tables.
 */
@Module({
  controllers: [ConfigController],
  providers: [ConfigRepository, ConfigService],
  exports: [ConfigService],
})
export class TenantConfigModule {}
