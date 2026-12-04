import { describe, expect, it } from "vitest";
import { subdomainFromHost, tenantCodeSchema } from "./index.js";

describe("tenantCodeSchema", () => {
  it("accepts TMC and KMC", () => {
    expect(tenantCodeSchema.parse("TMC")).toBe("TMC");
    expect(tenantCodeSchema.parse("KMC")).toBe("KMC");
  });
  it("rejects lower case and symbols", () => {
    expect(tenantCodeSchema.safeParse("tmc").success).toBe(false);
    expect(tenantCodeSchema.safeParse("T-MC").success).toBe(false);
  });
});

describe("subdomainFromHost", () => {
  it("reads the first label, ignoring port and case", () => {
    expect(subdomainFromHost("TMC.pensionpoint.in")).toBe("tmc");
    expect(subdomainFromHost("kmc.localhost:3000")).toBe("kmc");
  });
  it("returns null for a bare host", () => {
    expect(subdomainFromHost("localhost:3000")).toBeNull();
  });
});
