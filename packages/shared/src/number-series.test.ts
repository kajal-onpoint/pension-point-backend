import { describe, expect, it } from "vitest";
import { financialYear, formatNumber, resetPeriodKey, validatePattern } from "./number-series.js";

const ctx = { tenantCode: "TMC", date: "2026-08-14", fyStartMonth: 4, seq: 46 };

describe("number series", () => {
  it("renders the TMC sample patterns from docs/03", () => {
    expect(formatNumber("TMC/PEN/{FY}/{SEQ:5}", ctx)).toBe("TMC/PEN/2026-27/00046");
    expect(formatNumber("TMC/PPO/{YYYY}/{SEQ:4}", { ...ctx, seq: 1185 })).toBe("TMC/PPO/2026/1185");
    expect(formatNumber("TMC/PB/{FY}/{MM}/{BILLTYPE}{SEQ:2}", { ...ctx, seq: 1 })).toBe(
      "TMC/PB/2026-27/08/R01",
    );
    expect(
      formatNumber("{TENANT}/PB/{FY}/{MM}/{BILLTYPE}{SEQ:2}", { ...ctx, seq: 1, billType: "S" }),
    ).toBe("TMC/PB/2026-27/08/S01");
  });

  it("computes the financial year around the start month", () => {
    expect(financialYear("2027-03-31", 4)).toBe("2026-27");
    expect(financialYear("2027-04-01", 4)).toBe("2027-28");
    expect(financialYear("2099-12-31", 4)).toBe("2099-00");
    expect(financialYear("2026-06-01", 1)).toBe("2026");
  });

  it("derives the reset period", () => {
    expect(resetPeriodKey("NEVER", "2026-08-14", 4)).toBe("");
    expect(resetPeriodKey("YEARLY", "2026-08-14", 4)).toBe("2026");
    expect(resetPeriodKey("FINANCIAL_YEAR", "2027-02-01", 4)).toBe("2026-27");
    expect(resetPeriodKey("MONTHLY", "2026-08-14", 4)).toBe("2026-08");
  });

  it("blocks patterns that could produce a duplicate", () => {
    const codes = (p: string, r: Parameters<typeof validatePattern>[1]) =>
      validatePattern(p, r).map((i) => i.code);
    expect(codes("TMC/PEN/{FY}/{SEQ:5}", "FINANCIAL_YEAR")).toEqual([]);
    expect(codes("TMC/PB/{FY}/{MM}/{BILLTYPE}{SEQ:2}", "MONTHLY")).toEqual([]);
    expect(codes("TMC/PPO/{YYYY}", "NEVER")).toContain("config.numberSeries.missingSeq");
    expect(codes("TMC/{SEQ:4}", "YEARLY")).toContain("config.numberSeries.resetNeedsYear");
    expect(codes("TMC/{YYYY}/{SEQ:4}", "FINANCIAL_YEAR")).toContain(
      "config.numberSeries.resetNeedsFy",
    );
    expect(codes("TMC/{YYYY}/{SEQ:4}", "MONTHLY")).toContain("config.numberSeries.resetNeedsMonth");
    expect(codes("TMC/{FOO}/{SEQ}", "NEVER")).toContain("config.numberSeries.unknownToken");
    expect(codes("TMC/{SEQ:0}", "NEVER")).toContain("config.numberSeries.badSeqWidth");
    expect(codes("TMC/{YYYY:2}/{SEQ}", "NEVER")).toContain("config.numberSeries.badSeqWidth");
    expect(codes("TMC/<x>/{SEQ}", "NEVER")).toContain("config.numberSeries.badCharacters");
    expect(codes("  ", "NEVER")).toEqual(["config.numberSeries.empty"]);
  });
});
