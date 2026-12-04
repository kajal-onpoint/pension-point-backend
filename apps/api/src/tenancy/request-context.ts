import { AsyncLocalStorage } from "node:async_hooks";
import type { PoolClient } from "pg";
import type { TenantStatus } from "@pp/shared";

/** What the tenant resolver returns. Public, non-PII fields only. */
export interface ResolvedTenant {
  id: string;
  code: string;
  status: TenantStatus;
  nameEn: string;
  nameMr: string;
  defaultLang: "en" | "mr";
  branding: Record<string, unknown>;
}

/**
 * The authenticated actor. Set on the Express request as `req.principal` by the auth guard
 * (stories 0.4/0.5). Absent on unauthenticated routes.
 */
export interface RequestPrincipal {
  userId: string;
  tenantId: string;
  sessionId?: string;
  postingIds?: string[];
  permissions: string[];
  onBehalfOfPostingId?: string;
  actorType?: "USER" | "PENSIONER" | "PLATFORM_USER";
}

/** Request facts the audit writer needs. Never contains PII beyond IP and user agent. */
export interface RequestMeta {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
  principal?: RequestPrincipal | undefined;
}

export interface TenantStore {
  tenantId: string;
  client: PoolClient;
  meta: RequestMeta;
}

/** Holds the current tenant transaction for the duration of a request or job. */
export const tenantStorage = new AsyncLocalStorage<TenantStore>();

/** Augments Express so `req.tenant` and `req.principal` are typed everywhere. */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tenant?: ResolvedTenant;
      principal?: RequestPrincipal;
    }
  }
}
