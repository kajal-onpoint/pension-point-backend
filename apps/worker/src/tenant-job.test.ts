import { describe, expect, it } from "vitest";
import { withTenant } from "./tenant-job.js";

const handler = withTenant(async (d: { tenantId?: string; n: number }) => d.n * 2);

describe("withTenant (docs/13 §3.3 job context test)", () => {
  it("fails fast without tenantId", async () => {
    await expect(handler({ n: 1 })).rejects.toThrow("JOB_TENANT_MISSING");
  });
  it("rejects a malformed tenantId", async () => {
    await expect(handler({ tenantId: "TMC", n: 1 })).rejects.toThrow("JOB_TENANT_MISSING");
  });
  it("runs with a valid tenantId", async () => {
    await expect(handler({ tenantId: "0193a4b2-7c00-7000-8000-000000000001", n: 2 })).resolves.toBe(
      4,
    );
  });
});
