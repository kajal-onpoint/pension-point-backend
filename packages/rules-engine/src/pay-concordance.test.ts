import { describe, expect, it } from "vitest";
import type { PayCommission } from "./pay.js";
import { buildCpcConcordanceMatrix } from "./pay-concordance.js";

const mini: PayCommission[] = [
  {
    code: "5PC",
    name: "5",
    structure_type: "SCALE",
    effective_from: "1996-01-01",
    levels: [{ code: "5500-175-9000", scale: "5500-175-9000" }],
  },
  {
    code: "6PC",
    name: "6",
    structure_type: "PAY_BAND_GP",
    effective_from: "2006-01-01",
    concordance_from: "5PC",
    concordance: [{ from_level: "5500-175-9000", to_level: "PB-2/4400" }],
    levels: [
      {
        code: "PB-2/4400",
        band: "PB-2",
        band_min: 9300,
        band_max: 34800,
        grade_pay: 4400,
      },
    ],
  },
  {
    code: "7PC",
    name: "7",
    structure_type: "PAY_MATRIX",
    effective_from: "2016-01-01",
    concordance_from: "6PC",
    concordance: [{ from_level: "PB-2/4400", to_level: "S-15" }],
    levels: [{ code: "S-15", cells: [47600, 47600, 123400] }],
  },
];

describe("buildCpcConcordanceMatrix", () => {
  it("chains 5 to 6 to 7 levels for one row", () => {
    const [row] = buildCpcConcordanceMatrix(mini);
    expect(row?.pc5Scale).toBe("5500-175-9000");
    expect(row?.pc6LevelCode).toBe("PB-2/4400");
    expect(row?.pc6GradePay).toBe(4400);
    expect(row?.pc7Level).toBe("S-15");
    expect(row?.pc7PayRange).toBe("47600\u2013123400");
    expect(row?.levelByCommission["7PC"]).toBe("S-15");
  });
});
