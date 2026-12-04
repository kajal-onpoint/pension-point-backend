import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AUTH_CONFIG, loadAuthConfig } from "./auth.config";
import { AuthController } from "./auth.controller";
import { AuthGuard } from "./auth.guard";
import { AuthRepository } from "./auth.repository";
import { AuthService } from "./auth.service";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";

/**
 * Staff authentication (story 0.4). AppModule imports it after TenancyModule so the global
 * AuthGuard runs after TenantGuard has resolved req.tenant.
 */
@Module({
  controllers: [AuthController, UsersController],
  providers: [
    AuthRepository,
    AuthService,
    UsersService,
    { provide: AUTH_CONFIG, useFactory: () => loadAuthConfig() },
    AuthGuard,
    // useExisting so tests can swap the guard with overrideProvider(AuthGuard).
    { provide: APP_GUARD, useExisting: AuthGuard },
  ],
  exports: [AuthService, UsersService],
})
export class AuthModule {}
