import { describe, expect, it } from "vitest";
import {
  addWorkingDays,
  checkCondition,
  conditionHolds,
  dueDayDate,
  evaluate,
  slaStatus,
  start,
  type InstanceState,
} from "./index.js";

describe("JSONLogic subset", () => {
  const data = { case: { category: "INVALID", qs: "24.5" }, calc: { gratuity: "1600000" } };
  it("evaluates the allowlisted operators", () => {
    expect(conditionHolds(null, data)).toBe(true);
    expect(conditionHolds({ "==": [{ var: "case.category" }, "INVALID"] }, data)).toBe(true);
    expect(conditionHolds({ "!=": [{ var: "case.category" }, "INVALID"] }, data)).toBe(false);
    expect(conditionHolds({ ">=": [{ var: "case.qs" }, 24.5] }, data)).toBe(true);
    expect(conditionHolds({ "<": [{ var: "calc.gratuity" }, 100] }, data)).toBe(false);
    expect(conditionHolds({ "<=": [{ var: "calc.missing" }, 100] }, data)).toBe(false);
    expect(conditionHolds({ and: [true, { "!": [false] }] }, data)).toBe(true);
    expect(conditionHolds({ or: [false, 0] }, data)).toBe(false);
    expect(conditionHolds({ in: ["VAL", { var: "case.category" }] }, data)).toBe(true);
    expect(conditionHolds({ in: ["X", 5] }, data)).toBe(false);
    expect(evaluate({ if: [false, "a", true, "b", "c"] }, data)).toBe("b");
    expect(evaluate({ if: [false, "a", "c"] }, data)).toBe("c");
    expect(evaluate({ if: [false, "a"] }, data)).toBeNull();
    expect(evaluate({ var: ["case.none", "dflt"] }, data)).toBe("dflt");
    expect(evaluate([1, { var: "case.category" }], data)).toEqual([1, "INVALID"]);
  });

  it("refuses operators outside the allowlist and roots outside the context", () => {
    expect(checkCondition({ eval: "x" })).toHaveLength(1);
    expect(checkCondition({ var: "process.env" })).toHaveLength(1);
    expect(checkCondition({ var: "" })).toHaveLength(1);
    expect(checkCondition({ a: 1, b: 2 })).toHaveLength(1);
    expect(checkCondition([{ "==": [1, 1] }])).toEqual([]);
    expect(checkCondition(5)).toEqual([]);
    expect(() => evaluate({ eval: "x" }, {})).toThrow("WF_CONDITION_OPERATOR");
    expect(() => evaluate({ a: 1, b: 2 }, {})).toThrow("WF_CONDITION_INVALID");
  });
});

describe("SLA", () => {
  it("counts working days with a calendar and calendar days without", () => {
    expect(addWorkingDays("2026-12-04", 3)).toBe("2026-12-07");
    // Fri 4 Dec + 3 working days, Sundays off, 7 Dec a holiday → Sat 5, Tue 8, Wed 9
    expect(addWorkingDays("2026-12-04", 3, { holidays: ["2026-12-07"] })).toBe("2026-12-09");
    expect(addWorkingDays("2026-12-04", 2, { holidays: [], weeklyOff: [0, 6] })).toBe("2026-12-08");
  });

  it("clamps dueDay to the month length", () => {
    expect(dueDayDate("2027-02", 30)).toBe("2027-02-28");
    expect(dueDayDate("2026-12", 15)).toBe("2026-12-15");
  });

  it("reports on track, due soon, overdue and paused", () => {
    const s: InstanceState = {
      ...start(
        {
          processType: "X",
          stages: [
            {
              key: "A",
              name: { en: "A" },
              assignee: { type: "SYSTEM" },
              actions: ["STATUS_UPDATE"],
              slaDays: 10,
            },
          ],
        },
        { at: "2026-12-01T05:00:00Z", subject: {} },
      ),
    };
    expect(s.slaDueAt).toBe("2026-12-11");
    expect(slaStatus(s, "2026-12-02T05:00:00Z")).toBe("ON_TRACK");
    expect(slaStatus(s, "2026-12-10T05:00:00Z")).toBe("DUE_SOON");
    expect(slaStatus(s, "2026-12-12T05:00:00Z")).toBe("OVERDUE");
    expect(slaStatus({ ...s, status: "ON_HOLD" }, "2026-12-12T05:00:00Z")).toBe("PAUSED");
    expect(slaStatus({ ...s, slaDueAt: null }, "2026-12-12T05:00:00Z")).toBe("NONE");
  });
});
