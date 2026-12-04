import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkPay,
  composeTenantPayCommissions,
  fitPay,
  matrixCells,
  parseScale,
  payCommissionOn,
  scalePoints,
  validatePayCommission,
  type BaselinePayCommissionInput,
  type PayCommission,
} from "./index.js";

const pc5: BaselinePayCommissionInput = {
  code: "5PC",
  name: "5th",
  structure_type: "SCALE",
  effective_from: "1996-01-01",
  gr_id: "gr5",
  levels: [{ code: "5500-9000", scale: "5500-175-9000" }],
};
const pc6: BaselinePayCommissionInput = {
  code: "6PC",
  name: "6th",
  structure_type: "PAY_BAND_GP",
  effective_from: "2006-01-01",
  gr_id: "gr6",
  levels: [{ code: "PB-2/4200", band: "PB-2", band_min: 9300, band_max: 34800, grade_pay: 4200 }],
  fitment: { factor: 1.86, round_up_to: 10 },
  concordance_from: "5PC",
  concordance: [{ from_level: "5500-9000", to_level: "PB-2/4200" }],
};
const pc7: BaselinePayCommissionInput = {
  code: "7PC",
  name: "7th",
  structure_type: "PAY_MATRIX",
  effective_from: "2016-01-01",
  gr_id: "gr7",
  levels: [{ code: "S-14", cells: matrixCells(38600, 40, 0.03, 100) }],
  fitment: { factor: 2.57 },
  concordance_from: "6PC",
  concordance: [{ from_level: "PB-2/4200", to_level: "S-14" }],
};

describe("scales", () => {
  it("parses multi-stage scales and lists every stage", () => {
    expect(parseScale("2550-55-2660-60-3200")).toEqual({
      start: 2550,
      stages: [
        { inc: 55, to: 2660 },
        { inc: 60, to: 3200 },
      ],
    });
    const pts = scalePoints("2550-55-2660-60-3200");
    expect(pts[0]).toBe(2550);
    expect(pts).toContain(2660);
    expect(pts).toContain(2720);
    expect(pts[pts.length - 1]).toBe(3200);
  });
  it("rejects malformed scales", () => {
    expect(parseScale("5500-175")).toBeNull();
    expect(parseScale("5500-170-9000")).toBeNull(); // 3500 is not a multiple of 170
    expect(parseScale("abc")).toBeNull();
  });
});

describe("matrix", () => {
  it("raises each cell by the rate and rounds up to the multiple", () => {
    const c = matrixCells(15000, 4, 0.03, 100);
    expect(c).toEqual([15000, 15500, 16000, 16500]);
  });
});

describe("checkPay", () => {
  it("validates per structure", () => {
    expect(checkPay(pc5, "5500-9000", { basic: 5675 })).toBeNull();
    expect(checkPay(pc5, "5500-9000", { basic: 5600 })).toBe("NOT_ON_SCALE");
    expect(checkPay(pc6, "PB-2/4200", { basic: 12000, grade_pay: 4200 })).toBeNull();
    expect(checkPay(pc6, "PB-2/4200", { basic: 40000 })).toBe("OUTSIDE_BAND");
    expect(checkPay(pc6, "PB-2/4200", { basic: 12000, grade_pay: 4400 })).toBe(
      "GRADE_PAY_MISMATCH",
    );
    expect(checkPay(pc7, "S-14", { basic: 38600 })).toBeNull();
    expect(checkPay(pc7, "S-14", { basic: 38700 })).toBe("NOT_A_CELL");
    expect(checkPay(pc7, "S-99", { basic: 38600 })).toBe("UNKNOWN_LEVEL");
  });
  it("reports structural problems", () => {
    const bad: PayCommission = {
      ...pc6,
      levels: [
        { code: "A", band_min: 10, band_max: 5, grade_pay: 1 },
        { code: "A", band_min: 1, band_max: 5 },
      ],
    };
    const errs = validatePayCommission(bad);
    expect(errs.some((e) => e.includes("duplicate"))).toBe(true);
    expect(errs.some((e) => e.includes("grade pay"))).toBe(true);
    expect(validatePayCommission(pc7)).toEqual([]);
  });
});

describe("composeTenantPayCommissions", () => {
  it("applies adoption dates and hands over between commissions", () => {
    const out = composeTenantPayCommissions(
      [pc5, pc6, pc7],
      new Map([
        ["gr5", "1996-01-01"],
        ["gr6", "2006-01-01"],
        ["gr7", "2016-07-01"],
      ]),
    );
    const by = new Map(out.map((p) => [p.code, p]));
    expect(by.get("5PC")!.effective_to).toBe("2005-12-31");
    expect(by.get("6PC")!.effective_to).toBe("2016-06-30");
    expect(by.get("7PC")!.effective_from).toBe("2016-07-01");
    expect(by.get("7PC")!.statewide_from).toBe("2016-01-01");
    const live = out.filter((p) => p.state === "IN_FORCE");
    expect(payCommissionOn(live, "2016-03-01")!.code).toBe("6PC");
    expect(payCommissionOn(live, "2020-03-01")!.code).toBe("7PC");
    expect(payCommissionOn(live, "1990-03-01")).toBeUndefined();
  });
  it("leaves an unadopted commission out and lets the tenant replace one", () => {
    const own: PayCommission = { ...pc7, levels: [{ code: "S-14", cells: [40000, 41200] }] };
    const out = composeTenantPayCommissions([pc5, pc6, pc7], new Map([["gr5", "1996-01-01"]]), [
      own,
    ]);
    expect(out.find((p) => p.code === "6PC")!.state).toBe("NOT_ADOPTED");
    const seven = out.find((p) => p.code === "7PC")!;
    expect(seven.source).toBe("TENANT");
    expect(out.find((p) => p.code === "5PC")!.effective_to).toBe("2015-12-31");
  });
});

describe("fitPay", () => {
  it("fixes 6th PC pay into the 7th PC matrix", () => {
    const r = fitPay({ level: "PB-2/4200", basic: 12000, grade_pay: 4200 }, pc7);
    if (typeof r === "string") throw new Error(r);
    // (12000 + 4200) × 2.57 = 41634 → first S-14 cell not below it
    expect(r.level).toBe("S-14");
    expect(r.basic).toBe(42300); // cells 38600, 39800, 41000, 42300
    expect(r.capped).toBe(false);
    expect(r.steps[1]!.value).toBe(41634);
  });
  it("fixes 5th PC pay into a 6th PC band, rounded up to 10", () => {
    const r = fitPay({ level: "5500-9000", basic: 6025 }, pc6);
    if (typeof r === "string") throw new Error(r);
    // 6025 × 1.86 = 11206.5 → 11207 → 11210
    expect(r.basic).toBe(11210);
    expect(r.grade_pay).toBe(4200);
  });
  it("names what is missing", () => {
    expect(fitPay({ level: "X", basic: 1 }, pc7)).toBe("NO_CONCORDANCE");
    expect(fitPay({ level: "X", basic: 1 }, pc5)).toBe("NO_FITMENT");
  });
});

describe("seeded pay master", () => {
  const file = JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        "..",
        "..",
        "..",
        "seed",
        "pay",
        "maharashtra-pay-commissions.v0.json",
      ),
      "utf8",
    ),
  ) as { pay_commissions: (PayCommission & { name_en: string })[] };
  const list = file.pay_commissions.map((p) => ({ ...p, name: p.name_en }));
  const by = new Map(list.map((p) => [p.code, p]));

  it("every commission is structurally valid", () => {
    for (const p of list) expect(validatePayCommission(p), p.code).toEqual([]);
  });

  it("every concordance row points at real levels on both sides", () => {
    for (const p of list) {
      if (!p.concordance_from) continue;
      const prev = by.get(p.concordance_from)!;
      for (const c of p.concordance ?? []) {
        expect(
          prev.levels.some((l) => l.code === c.from_level),
          c.from_level,
        ).toBe(true);
        expect(
          p.levels.some((l) => l.code === c.to_level),
          c.to_level,
        ).toBe(true);
      }
    }
  });

  it("fixes a 5th PC pay through the 6th into the 7th", () => {
    const six = fitPay({ level: "5500-175-9000", basic: 6200 }, by.get("6PC")!);
    if (typeof six === "string") throw new Error(six);
    expect(six.level).toBe("PB-2/4200");
    const seven = fitPay(
      { level: six.level, basic: six.basic, grade_pay: six.grade_pay },
      by.get("7PC")!,
    );
    if (typeof seven === "string") throw new Error(seven);
    expect(seven.level).toBe("S-13");
    expect(checkPay(by.get("7PC")!, seven.level, { basic: seven.basic })).toBeNull();
  });
});
