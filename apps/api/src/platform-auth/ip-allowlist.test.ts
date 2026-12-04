import { describe, expect, it } from "vitest";
import { ipAllowlist } from "./ip-allowlist";

describe("ipAllowlist", () => {
  it("allows everything when unset", () => {
    expect(ipAllowlist(null)("198.51.100.7")).toBe(true);
  });

  it("matches single addresses and CIDR ranges, IPv4 and IPv6", () => {
    const allowed = ipAllowlist(["203.0.113.0/24", "198.51.100.7", "2001:db8::/32"]);
    expect(allowed("203.0.113.200")).toBe(true);
    expect(allowed("::ffff:203.0.113.9")).toBe(true);
    expect(allowed("198.51.100.7")).toBe(true);
    expect(allowed("198.51.100.8")).toBe(false);
    expect(allowed("2001:db8:1::5")).toBe(true);
    expect(allowed("2001:db9::1")).toBe(false);
    expect(allowed(undefined)).toBe(false);
    expect(allowed("not-an-ip")).toBe(false);
  });

  it("refuses bad entries instead of failing open", () => {
    expect(() => ipAllowlist(["example.com"])).toThrow(/not an IP/);
    expect(() => ipAllowlist(["10.0.0.0/33"])).toThrow(/bad prefix/);
  });
});
