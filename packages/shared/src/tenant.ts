import { z } from "zod";

/** Tenant code, e.g. TMC or KMC. Also used as the subdomain (lower-cased). */
export const tenantCodeSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/, "Tenant code must be 2-10 upper-case letters or digits");

/** Subdomain label for a tenant host such as tmc.pensionpoint.in. */
export function subdomainFromHost(host: string): string | null {
  const hostname = host.split(":")[0]?.toLowerCase() ?? "";
  const parts = hostname.split(".");
  if (parts.length < 2) return null;
  const label = parts[0] ?? "";
  return /^[a-z][a-z0-9-]{0,62}$/.test(label) ? label : null;
}
