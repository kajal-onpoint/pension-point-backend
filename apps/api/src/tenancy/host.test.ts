import { describe, expect, it } from "vitest";
import { lookupFromHost, normaliseHost, parseBaseDomains } from "./host";

const BASES = ["pensionpoint.in", "localhost"];

describe("lookupFromHost", () => {
  it("reads the tenant code from a label under a base domain", () => {
    expect(lookupFromHost("tmc.pensionpoint.in", BASES)).toEqual({
      kind: "code",
      code: "TMC",
      hostname: "tmc.pensionpoint.in",
    });
    expect(lookupFromHost("KMC.localhost:3000", BASES)).toMatchObject({
      kind: "code",
      code: "KMC",
    });
    expect(lookupFromHost("tmc.pensionpoint.in.", BASES)).toMatchObject({
      kind: "code",
      code: "TMC",
    });
  });

  it("treats reserved labels and bare base domains as no tenant", () => {
    for (const h of [
      "admin.pensionpoint.in",
      "api.pensionpoint.in",
      "www.pensionpoint.in",
      "pensionpoint.in",
      "localhost:4000",
    ]) {
      expect(lookupFromHost(h, BASES), h).toEqual({ kind: "none" });
    }
  });

  it("sends custom and nested hosts to the tenant_domains lookup", () => {
    expect(lookupFromHost("pension.thanecity.gov.in", BASES)).toEqual({
      kind: "hostname",
      hostname: "pension.thanecity.gov.in",
    });
    expect(lookupFromHost("a.tmc.pensionpoint.in", BASES)).toMatchObject({ kind: "hostname" });
  });

  it("rejects junk, IPs and labels that cannot be tenant codes", () => {
    for (const h of [
      undefined,
      "",
      "[::1]:3000",
      "127.0.0.1:4000",
      "evil host",
      "t.pensionpoint.in",
      "1mc.pensionpoint.in",
      "tmc_x.pensionpoint.in",
    ]) {
      expect(lookupFromHost(h, BASES), String(h)).toEqual({ kind: "none" });
    }
  });
});

describe("normaliseHost / parseBaseDomains", () => {
  it("normalises", () => {
    expect(normaliseHost(" TMC.PensionPoint.in:443 ")).toBe("tmc.pensionpoint.in");
    expect(normaliseHost("a/b")).toBeNull();
  });
  it("falls back to defaults", () => {
    expect(parseBaseDomains(undefined)).toEqual(BASES);
    expect(parseBaseDomains(" .Example.org , x.test ")).toEqual(["example.org", "x.test"]);
  });
});
