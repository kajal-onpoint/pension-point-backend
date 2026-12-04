/**
 * Every job carries tenantId and fails fast without it (docs/07 §7, docs/13 §3.3).
 * Story 0.2 extends this to open a tenant transaction before any DB access.
 */
export interface TenantJobData {
  tenantId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireTenant<T>(data: T): T & TenantJobData {
  const tenantId = (data as Partial<TenantJobData> | null | undefined)?.tenantId;
  if (typeof tenantId !== "string" || !UUID.test(tenantId)) {
    throw new Error("JOB_TENANT_MISSING: every job must carry a valid tenantId");
  }
  return data as T & TenantJobData;
}

export function withTenant<T, R>(handler: (data: T & TenantJobData) => Promise<R>) {
  return async (data: T): Promise<R> => handler(requireTenant(data));
}
