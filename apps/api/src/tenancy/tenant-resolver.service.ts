import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";
import { tenantCodeSchema, type TenantStatus } from "@pp/shared";
import { PG_POOL } from "../db/db.module";
import { lookupFromHost, parseBaseDomains } from "./host";
import type { ResolvedTenant } from "./request-context";

interface Row {
  id: string;
  code: string;
  status: TenantStatus;
  name_en: string;
  name_mr: string;
  default_lang: "en" | "mr";
  branding: Record<string, unknown> | null;
}

const CACHE_TTL_MS = 60_000;

/**
 * Resolves the tenant for a request from its Host header, with an X-Tenant-Code header fallback
 * for the mobile app and API hosts that are not tenant subdomains. Uses the SECURITY DEFINER
 * functions resolve_tenant / resolve_tenant_code because no tenant context exists yet.
 */
@Injectable()
export class TenantResolver {
  private readonly baseDomains = parseBaseDomains(process.env.TENANT_BASE_DOMAINS);
  private readonly cache = new Map<string, { at: number; tenant: ResolvedTenant | null }>();

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async resolve(
    host: string | undefined,
    headerCode: string | undefined,
  ): Promise<ResolvedTenant | null> {
    const lookup = lookupFromHost(host, this.baseDomains);
    let fromHost: ResolvedTenant | null = null;
    if (lookup.kind === "code") fromHost = await this.byCode(lookup.code);
    else if (lookup.kind === "hostname") fromHost = await this.byHostname(lookup.hostname);

    if (headerCode === undefined || headerCode === "") return fromHost;
    const parsed = tenantCodeSchema.safeParse(headerCode.trim().toUpperCase());
    if (!parsed.success) {
      throw new BadRequestException({
        code: "tenant.header_invalid",
        message: "errors.tenant.header_invalid",
      });
    }
    if (fromHost) {
      // A tenant host always wins; a conflicting header is a client bug or a probe.
      if (fromHost.code !== parsed.data) {
        throw new BadRequestException({
          code: "tenant.mismatch",
          message: "errors.tenant.mismatch",
        });
      }
      return fromHost;
    }
    return this.byCode(parsed.data);
  }

  /** Drops cached lookups, e.g. after a platform admin changes a tenant or domain. */
  invalidate(): void {
    this.cache.clear();
  }

  private byCode(code: string): Promise<ResolvedTenant | null> {
    return this.cached(`c:${code}`, "SELECT * FROM resolve_tenant_code($1)", code);
  }

  private byHostname(hostname: string): Promise<ResolvedTenant | null> {
    return this.cached(`h:${hostname}`, "SELECT * FROM resolve_tenant($1)", hostname);
  }

  private async cached(key: string, sql: string, arg: string): Promise<ResolvedTenant | null> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.tenant;
    const { rows } = await this.pool.query<Row>(sql, [arg]);
    const r = rows[0];
    const tenant: ResolvedTenant | null = r
      ? {
          id: r.id,
          code: r.code,
          status: r.status,
          nameEn: r.name_en,
          nameMr: r.name_mr,
          defaultLang: r.default_lang,
          branding: r.branding ?? {},
        }
      : null;
    this.cache.set(key, { at: Date.now(), tenant });
    return tenant;
  }
}
