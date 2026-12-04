import { BlockList, isIP } from "node:net";

/** Normalise "::ffff:203.0.113.5" (IPv4 seen through an IPv6 socket) to plain IPv4. */
function plain(ip: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1]! : ip;
}

/**
 * Matches client IPs against an allowlist of addresses and CIDR ranges (IPv4 and IPv6).
 * `null` allows every address. Invalid entries throw at startup rather than failing open.
 */
export function ipAllowlist(entries: string[] | null): (ip: string | undefined) => boolean {
  if (entries === null) return () => true;
  const list = new BlockList();
  for (const e of entries) {
    const [addr = "", bits] = e.split("/");
    const v = isIP(addr);
    if (!v) throw new Error(`PLATFORM_IP_ALLOWLIST: not an IP address: ${e}`);
    const type = v === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) list.addAddress(addr, type);
    else {
      const prefix = Number(bits);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > (v === 4 ? 32 : 128)) {
        throw new Error(`PLATFORM_IP_ALLOWLIST: bad prefix: ${e}`);
      }
      list.addSubnet(addr, prefix, type);
    }
  }
  return (ip) => {
    if (!ip) return false;
    const p = plain(ip);
    const v = isIP(p);
    return v !== 0 && list.check(p, v === 4 ? "ipv4" : "ipv6");
  };
}
