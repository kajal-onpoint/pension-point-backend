import { Global, Inject, Module, type OnModuleDestroy } from "@nestjs/common";
import pg from "pg";

/** Injection token for the shared pg Pool. Always the runtime role (app_user), never the owner. */
export const PG_POOL = Symbol("PG_POOL");

/** Local default matches infra/postgres/init/01-roles.sql. Hosted envs set APP_DATABASE_URL. */
const LOCAL_URL = "postgres://app_user:app_user_dev@localhost:5432/pension_point";

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: () =>
        new pg.Pool({
          connectionString: process.env.APP_DATABASE_URL ?? LOCAL_URL,
          max: Number(process.env.APP_DB_POOL_MAX ?? 10),
        }),
    },
  ],
  exports: [PG_POOL],
})
export class DbModule implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
