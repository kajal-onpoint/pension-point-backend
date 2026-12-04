import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AUTH_CONFIG, loadAuthConfig } from "../auth/auth.config";
import { PlatformAuthController } from "./platform-auth.controller";
import { PlatformAuthGuard } from "./platform-auth.guard";
import { PlatformAuthService } from "./platform-auth.service";

/**
 * Platform (onPoint staff) sign-in with mandatory MFA and an IP allowlist (docs/08 §2).
 * AppModule imports it after AuthModule so its global guard runs after the staff guard.
 */
@Module({
  controllers: [PlatformAuthController],
  providers: [
    PlatformAuthService,
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    PlatformAuthGuard,
    { provide: APP_GUARD, useExisting: PlatformAuthGuard },
  ],
  exports: [PlatformAuthService],
})
export class PlatformAuthModule {}
