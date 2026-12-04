/**
 * Pure host parsing for tenant resolution (PP-0-1). No I/O, so it is unit-tested directly.
 *
 *   tmc.pensionpoint.in      -> { kind: "code", code: "TMC" }  (label under a base domain)
 *   pension.thanecity.gov.in -> { kind: "hostname", hostname }  (custom domain, tenant_domains)
 *   admin.pensionpoint.in    -> { kind: "none" }                (reserved label: platform)
 */
export type HostLookup =
  | { kind: "code"; code: string; hostname: string }
  | { kind: "hostname"; hostname: string }
  | { kind: "none" };

/** Labels under a base domain that never name a tenant. */
export const RESERVED_LABELS = new Set(["admin", "api", "www", "app", "static", "verify"]);

export const DEFAULT_BASE_DOMAINS = ["pensionpoint.in", "localhost"];

export function parseBaseDomains(value: string | undefined): string[] {
  const list = (value ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^\.+/, ""))
    .filter(Boolean);
  return list.length ? list : DEFAULT_BASE_DOMAINS;
}

/** Strips port and trailing dot, lower-cases. Returns null for anything that is not a hostname. */
export function normaliseHost(host: string | undefined): string | null {
  if (!host) return null;
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) return null; // IPv6 literal
  h = h.replace(/:\d+$/, "").replace(/\.$/, "");
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(h) ? h : null;
}

export function lookupFromHost(host: string | undefined, baseDomains: string[]): HostLookup {
  const hostname = normaliseHost(host);
  if (!hostname) return { kind: "none" };
  for (const base of baseDomains) {
    if (hostname === base) return { kind: "none" };
    if (hostname.endsWith(`.${base}`)) {
      const label = hostname.slice(0, -base.length - 1);
      if (label.includes(".")) return { kind: "hostname", hostname };
      if (RESERVED_LABELS.has(label) || !/^[a-z][a-z0-9]{1,9}$/.test(label)) {
        return { kind: "none" };
      }
      return { kind: "code", code: label.toUpperCase(), hostname };
    }
  }
  // IP addresses and platform-generated hosts (e.g. *.up.railway.app) are not tenant hosts by
  // themselves, but may still be mapped in tenant_domains.
  if (/^\d+(\.\d+){3}$/.test(hostname)) return { kind: "none" };
  return { kind: "hostname", hostname };
}
