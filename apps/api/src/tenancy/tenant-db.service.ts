import { Inject, Injectable, InternalServerErrorException } from "@nestjs/common";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool, QueryResultRow } from "pg";
import { PG_POOL } from "../db/db.module";
import { tenantStorage, type RequestMeta, type TenantStore } from "./request-context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RunOptions {
  meta?: RequestMeta;
  /** Open a separate transaction even if one is active (e.g. an audit row that must survive a rollback). */
  detached?: boolean;
}

/**
 * The only way application code reaches tenant data (CLAUDE.md §2.1, ADR-002).
 *
 * Every unit of work runs in a transaction that has done `set_config('app.tenant_id', id, true)`
 * (the parameterised form of SET LOCAL), so RLS applies and the setting dies with the
 * transaction. HTTP requests get this from TenantTxInterceptor; jobs and tests call runInTenant.
 * Calling query/drizzle outside such a transaction throws: there is no "no tenant" fallback.
 */
@Injectable()
export class TenantDb {
  private readonly drizzleCache = new WeakMap<TenantStore, NodePgDatabase>();

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async runInTenant<T>(tenantId: string, fn: () => Promise<T>, opts: RunOptions = {}): Promise<T> {
    if (!UUID.test(tenantId)) throw new Error("runInTenant: tenantId must be a UUID");
    const current = tenantStorage.getStore();
    if (current && !opts.detached) {
      if (current.tenantId !== tenantId) {
        throw new Error("runInTenant: already inside a different tenant's transaction");
      }
      return fn();
    }
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const store: TenantStore = { tenantId, client, meta: opts.meta ?? current?.meta ?? {} };
      const result = await tenantStorage.run(store, fn);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true;
      }
      throw err;
    } finally {
      client.release(broken);
    }
  }

  /** True when called inside a tenant transaction. */
  get active(): boolean {
    return tenantStorage.getStore() !== undefined;
  }

  get tenantId(): string {
    return this.store().tenantId;
  }

  get meta(): RequestMeta {
    return this.store().meta;
  }

  /**
   * Raw SQL on the current tenant transaction. Repositories still filter by tenant_id
   * explicitly (ADR-002: RLS is the safety net, not the only guard).
   */
  async query<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<R[]> {
    const { rows } = await this.store().client.query<R>(sql, params);
    return rows;
  }

  /** Drizzle bound to the current tenant transaction. */
  get drizzle(): NodePgDatabase {
    const store = this.store();
    let db = this.drizzleCache.get(store);
    if (!db) {
      db = drizzle(store.client);
      this.drizzleCache.set(store, db);
    }
    return db;
  }

  private store(): TenantStore {
    const store = tenantStorage.getStore();
    if (!store) {
      // A programming error, never a client error: fail loudly without leaking detail.
      throw new InternalServerErrorException({
        code: "tenant.no_context",
        message: "errors.internal",
      });
    }
    return store;
  }
}
